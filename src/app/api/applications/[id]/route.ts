import { dataFetchRateLimiter, writeRateLimiter } from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { computeResumeMatch, type JobSkillInput } from "@/lib/resume-match";
import { diffSummary, diffBullets } from "@/lib/resume-diff";
import type { ResumeDocument, ResumeMatchMeta } from "@/lib/validations/resume.schema";
import { AutomationStatus, PipelineStage } from "@/constants/enums";
import { stripHtml } from "@/lib/utils";
import { resolveAutomationStatus } from "@/lib/generation/automation-status";
import { z } from "zod";

/*
 * GET /api/applications/:id
 * Returns full application detail including job info, active resume version,
 * all resume versions, deterministic matchMeta, and automationStatus.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!(await dataFetchRateLimiter.limit(`application:${session.user.id}`)).success) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;

  const application = await prisma.application.findFirst({
    where: { id, seekerId: session.user.id },
    select: {
      id: true,
      status: true,
      matchScore: true,
      generationCount: true,
      activeVersionId: true,
      automationStatus: true,
      failureReason: true,
      automationRunId: true,
      generationStartedAt: true,
      createdAt: true,
      updatedAt: true,
      job: {
        select: {
          id: true,
          title: true,
          companyName: true,
          externalApplyUrl: true,
          description: true,
          skills: {
            select: {
              skill: { select: { name: true } },
            },
          },
        },
      },
      resumeVersions: {
        orderBy: { version: "desc" },
        select: {
          id: true,
          version: true,
          sourceType: true,
          resumeJson: true,
          styleConfig: true,
          createdAt: true,
        },
      },
    },
  });

  if (!application) {
    return NextResponse.json({ error: "Application not found" }, { status: 404 });
  }

  const { automationStatus, failureReason } = await resolveAutomationStatus(
    application,
    id,
    session.user.id,
  );

  const activeVersion = application.resumeVersions.find(
    (v) => v.id === application.activeVersionId,
  );

  const masterResume = await prisma.masterResume.findUnique({
    where: { userId: session.user.id },
    select: { resumeJson: true },
  });

  // Profile social links — merged into returned versions below so the editor,
  // preview, and download always reflect the user's current profile links.
  const seekerProfile = await prisma.seekerProfile.findUnique({
    where: { userId: session.user.id },
    select: { linkedinUrl: true, githubUrl: true, websiteUrl: true },
  });

  const masterSkillNames = extractSkillNames(masterResume?.resumeJson);

  const jobSkills: JobSkillInput[] =
    application.job.skills?.map((js) => ({ name: js.skill.name })) ?? [];

  const matchMeta: ResumeMatchMeta | null = activeVersion
    ? computeResumeMatch(
        activeVersion.resumeJson as ResumeDocument,
        jobSkills,
        masterSkillNames,
      )
    : null;

  const masterDoc = masterResume?.resumeJson as ResumeDocument | undefined;
  const activeDoc = activeVersion?.resumeJson as ResumeDocument | undefined;
  const contentDiff = activeDoc && masterDoc
    ? {
        summary: diffSummary(masterDoc.summary, activeDoc.summary),
        bullets: diffBullets(
          masterDoc.experience.flatMap((e) =>
            e.bullets.map((b) => ({ id: b.id, text: b.text })),
          ),
          activeDoc.experience.flatMap((e) => e.bullets),
        ),
      }
    : null;

  return NextResponse.json({
    id: application.id,
    status: application.status,
    matchScore: application.matchScore,
    generationCount: application.generationCount,
    automationStatus,
    failureReason,
    generationStartedAt: application.generationStartedAt?.toISOString() ?? null,
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
    job: {
      ...application.job,
      skills: application.job.skills?.map((js) => js.skill.name) ?? [],
      description: application.job.description
        ? stripHtml(application.job.description)
        : null,
    },
    matchMeta,
    contentDiff,
    activeVersion: activeVersion
      ? {
          id: activeVersion.id,
          version: activeVersion.version,
          sourceType: activeVersion.sourceType,
          resumeJson: enrichWithProfileLinks(activeVersion.resumeJson, seekerProfile),
          styleConfig: activeVersion.styleConfig ?? null,
          createdAt: activeVersion.createdAt.toISOString(),
        }
      : null,
    versions: application.resumeVersions.map((v) => ({
      id: v.id,
      version: v.version,
      sourceType: v.sourceType,
      resumeJson: enrichWithProfileLinks(v.resumeJson, seekerProfile),
      createdAt: v.createdAt.toISOString(),
    })),
  });
}

/*
 * PATCH /api/applications/:id
 * Supports:
 *   { action: "mark_applied" }           — sets automationStatus to SUBMITTED, pipelineStage to APPLIED
 *   { action: "update_pipeline_stage", pipelineStage } — sets only pipelineStage
 *   { action: "revert_to_not_applied" }  — clears automationStatus, sets pipelineStage to NOT_APPLIED
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!(await writeRateLimiter.limit(`application:${session.user.id}`)).success) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const { id } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const parsed = z.discriminatedUnion("action", [
    z.object({ action: z.literal("mark_applied") }),
    z.object({
      action: z.literal("update_pipeline_stage"),
      pipelineStage: z.enum([
        PipelineStage.APPLIED,
        PipelineStage.INTERVIEWING,
        PipelineStage.OFFER,
        PipelineStage.REJECTED,
      ]),
    }),
    z.object({ action: z.literal("revert_to_not_applied") }),
  ]).safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const application = await prisma.application.findFirst({
    where: { id, seekerId: session.user.id },
    select: { id: true },
  });

  if (!application) {
    return NextResponse.json({ error: "Application not found" }, { status: 404 });
  }

  switch (parsed.data.action) {
    case "mark_applied":
      await prisma.application.update({
        where: { id },
        data: {
          automationStatus: AutomationStatus.SUBMITTED,
          pipelineStage: PipelineStage.APPLIED,
        },
      });
      break;
    case "update_pipeline_stage":
      await prisma.application.update({
        where: { id },
        data: { pipelineStage: parsed.data.pipelineStage },
      });
      break;
    case "revert_to_not_applied":
      await prisma.application.update({
        where: { id },
        data: {
          automationStatus: null,
          pipelineStage: PipelineStage.NOT_APPLIED,
        },
      });
      break;
  }

  return NextResponse.json({ success: true });
}

function extractSkillNames(resumeJson: unknown): string[] {
  const categories = (resumeJson as { skills?: { categories?: { items: string[] }[] } })
    ?.skills?.categories ?? [];
  return categories.flatMap((c) => c.items ?? []);
}

/* Fills null social fields in a version's personalInfo from the seeker profile. */
function enrichWithProfileLinks(
  resumeJson: unknown,
  profile: { linkedinUrl: string | null; githubUrl: string | null; websiteUrl: string | null } | null,
): unknown {
  if (!profile) return resumeJson;
  const doc = resumeJson as ResumeDocument | null;
  if (!doc?.personalInfo) return resumeJson;
  return {
    ...doc,
    personalInfo: {
      ...doc.personalInfo,
      linkedin: doc.personalInfo.linkedin || profile.linkedinUrl || null,
      github: doc.personalInfo.github || profile.githubUrl || null,
      websiteUrl: doc.personalInfo.websiteUrl || profile.websiteUrl || null,
    },
  };
}
