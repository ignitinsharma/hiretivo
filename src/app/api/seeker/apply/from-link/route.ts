import { AIError } from "@/lib/ai/router";
import { applyRateLimiter } from "@/lib/rate-limit";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

export const maxDuration = 60;

import {
  ApplyFromLinkSchema,
  ApplyFromTextSchema,
  JobPreviewSchema,
  type JobPreview,
} from "@/lib/validations/apply-from-link.schema";
import { parseJobFromUrl, parseJobFromText, isSupportedAtsDomain, isAshbyUrl } from "@/lib/ai/jd-parser";
import {
  extractCandidateSkillsFromJD,
  reconcileAndInsertSkills,
  type SkillCandidate,
} from "@/lib/ai/skill-catalog-extractor";
import { slugifySkillName } from "@/lib/skills/canonicalize";
import { SkillLevel } from "@/constants/enums";
import { JobStatus } from "@/constants/enums";

function tryPreviewData(raw: unknown): JobPreview | null {
  if (!raw) return null;
  const parsed = JobPreviewSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

async function enrichAndLinkJobSkills(jobId: string, candidates: SkillCandidate[]): Promise<void> {
  if (candidates.length === 0) return;
  await reconcileAndInsertSkills(candidates);
  const allSkills = await prisma.skill.findMany({
    select: { id: true, name: true, aliases: true },
  });
  const requested = new Set(candidates.map((c) => slugifySkillName(c.name)));
  const skillIds = allSkills
    .filter((skill) => [skill.name, ...skill.aliases].some((name) => requested.has(slugifySkillName(name))))
    .map((skill) => skill.id);
  if (skillIds.length > 0) {
    await prisma.jobSkill.createMany({
      data: skillIds.map((skillId) => ({
        jobId,
        skillId,
        level: SkillLevel.INTERMEDIATE,
      })),
      skipDuplicates: true,
    });
  }
}

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    if (!(await applyRateLimiter.limit(session.user.id)).success)
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object")
      return NextResponse.json({ error: "Invalid input" }, { status: 400 });

    if (body.pastedText) {
      const parsed = ApplyFromTextSchema.safeParse({
        title: body.title,
        company: body.company,
        description: body.pastedText,
        previewOnly: body.previewOnly,
      });
      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid input", details: parsed.error.flatten() },
          { status: 400 },
        );
      }

      let jobData = tryPreviewData(body.previewData) as JobPreview | null;
      if (!jobData) {
        jobData = await parseJobFromText(parsed.data.description, session.user.id);
      }
      if (!jobData) {
        return NextResponse.json(
          {
            error:
              "Could not parse job description. Please ensure it includes the job title, company, and responsibilities.",
          },
          { status: 422 },
        );
      }

      if (jobData.description.trim().length < 50) {
        return NextResponse.json(
          { error: "This job description is too short to use. Paste the full job description." },
          { status: 422 },
        );
      }

      const preview: JobPreview = {
        title: jobData.title,
        company: jobData.company,
        description: jobData.description,
        skills: jobData.skills,
      };

      if (parsed.data.previewOnly) {
        return NextResponse.json({ preview });
      }

      const prior = await prisma.application.findFirst({
        where: {
          seekerId: session.user.id,
          job: {
            externalApplyUrl: null,
            description: preview.description,
            title: preview.title,
            companyName: preview.company,
          },
        },
        select: { id: true, jobId: true },
      });
      if (prior) return NextResponse.json({ preview, applicationId: prior.id, jobId: prior.jobId });
      const candidates = jobData.skills.length
        ? jobData.skills.map((name) => ({ name, category: "tool" as const }))
        : await extractCandidateSkillsFromJD(jobData.description, session.user.id);
      const job = await prisma.job.create({
        data: {
          title: jobData.title,
          description: jobData.description,
          jobType: "FULL_TIME",
          applyType: "EXTERNAL",
          status: JobStatus.OPEN,
          companyName: jobData.company,
        },
      });

      await enrichAndLinkJobSkills(job.id, candidates);

      const application = await prisma.application.create({
        data: {
          jobId: job.id,
          seekerId: session.user.id,
          status: "APPLIED",
          matchScore: 0,
        },
      });

      return NextResponse.json({
        preview,
        applicationId: application.id,
        jobId: job.id,
      });
    }

    const parsed = ApplyFromLinkSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Invalid input", details: parsed.error.flatten() }, { status: 400 });
    }

    const { url, previewOnly } = parsed.data;

    const existing = await prisma.application.findFirst({
      where: { seekerId: session.user.id, job: { externalApplyUrl: url } },
      select: {
        id: true,
        jobId: true,
        automationStatus: true,
        job: {
          select: {
            title: true,
            description: true,
            companyName: true,
            skills: { select: { skill: { select: { name: true } } } },
          },
        },
      },
    });

    if (existing) {
      if (!previewOnly || existing.automationStatus === "FAILED" || !existing.automationStatus) {
        const job = existing.job;
        return NextResponse.json({
          applicationId: existing.id,
          jobId: existing.jobId,
          preview: {
            title: job.title,
            description: job.description,
            company: job.companyName,
            skills: job.skills.map((s) => s.skill.name),
          },
        });
      }
      return NextResponse.json(
        { error: "You have already applied to this job from this link." },
        { status: 409 },
      );
    }

    let jobData = tryPreviewData(body.previewData) as JobPreview | null;
    if (!jobData) {
      jobData = await parseJobFromUrl(url, session.user.id);
    }
    if (!jobData) {
      const unsupportedAts = !isSupportedAtsDomain(url);
      return NextResponse.json(
        {
          error: unsupportedAts
            ? "We can't auto-fetch from this site yet. Paste the job description and we'll do the rest."
            : isAshbyUrl(url)
              ? "This posting is no longer active or isn't publicly listed. Use the current job link or paste the description instead."
              : "Could not parse job from this URL. Try pasting the job description instead.",
          unsupportedAts,
        },
        { status: 422 },
      );
    }

    if (jobData.description.trim().length < 50) {
      return NextResponse.json(
        { error: "This job description is too short to use. Paste the full job description instead." },
        { status: 422 },
      );
    }

    const preview: JobPreview = {
      title: jobData.title,
      company: jobData.company,
      description: jobData.description,
      skills: jobData.skills,
    };

    if (previewOnly) {
      return NextResponse.json({ preview });
    }

    const candidates = jobData.skills.length
      ? jobData.skills.map((name) => ({ name, category: "tool" as const }))
      : await extractCandidateSkillsFromJD(jobData.description, session.user.id);
    const job = await prisma.job.create({
      data: {
        title: jobData.title,
        description: jobData.description,
        jobType: "FULL_TIME",
        applyType: "EXTERNAL",
        status: JobStatus.OPEN,
        externalApplyUrl: url,
        companyName: jobData.company,
      },
    });

    await enrichAndLinkJobSkills(job.id, candidates);

    const application = await prisma.application.create({
      data: {
        jobId: job.id,
        seekerId: session.user.id,
        status: "APPLIED",
        matchScore: 0,
      },
    });

    return NextResponse.json({
      preview,
      applicationId: application.id,
      jobId: job.id,
    });
  } catch (error) {
    if (error instanceof AIError)
      return NextResponse.json(
        { error: error.message, message: error.message },
        { status: error.status === 401 ? 422 : error.status },
      );
    throw error;
  }
}
