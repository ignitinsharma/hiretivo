import { runAI, AIError } from "@/lib/ai/router";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { checkGenerationQuota, consumeGenerationQuota, QuotaType } from "@/lib/ai/generation-quota";
import { writeRateLimiter } from "@/lib/rate-limit";
import { ResumeDocumentSchema } from "@/lib/validations/resume.schema";
import type { ResumeDocument } from "@/lib/validations/resume.schema";

export const maxDuration = 60;

const REWRITE_CONFIG = { max_tokens: 8192, temperature: 0.5 } as const;
const MAX_EDITS_PER_GENERATION = 5;

/*
 * POST /api/applications/:id/rewrite
 * Rewrites the active resume version following a user instruction.
 * Creates a new ResumeVersion with sourceType=manual-edit.
 * Capped at 5 edits per generation.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { success: rateOk } = await writeRateLimiter.limit(session.user.id);
    if (!rateOk) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const quota = await checkGenerationQuota(session.user.id, QuotaType.RESUME);
    if (!quota.allowed) {
      return NextResponse.json(
        {
          error: "quota_exceeded",
          message: "Generation limit reached",
          used: quota.used,
          limit: quota.limit,
        },
        { status: 403 },
      );
    }

    const { id } = await params;

    const application = await prisma.application.findFirst({
      where: { id, seekerId: session.user.id },
      select: { id: true, activeVersionId: true },
    });
    if (!application) {
      return NextResponse.json({ error: "Application not found" }, { status: 404 });
    }

    let body: { instruction?: string; resumeJson?: unknown };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    if (!body.instruction?.trim()) {
      return NextResponse.json({ error: "Instruction is required" }, { status: 400 });
    }

    // Fetch current version
    const currentVersion = application.activeVersionId
      ? await prisma.resumeVersion.findUnique({ where: { id: application.activeVersionId } })
      : null;

    const sourceJson = (body.resumeJson ?? currentVersion?.resumeJson) as ResumeDocument | undefined;
    if (!sourceJson) {
      return NextResponse.json({ error: "No resume to rewrite" }, { status: 400 });
    }

    // Count edits on this application
    const editCount = await prisma.resumeVersion.count({
      where: { applicationId: id, sourceType: "manual-edit" },
    });
    if (editCount >= MAX_EDITS_PER_GENERATION) {
      return NextResponse.json(
        { error: "Maximum edits reached (5 per generation). Save as a new version instead." },
        { status: 400 },
      );
    }

    const systemPrompt = `You are a professional resume editor. Rewrite the given resume JSON following the user's instruction exactly.

Rules:
- Return ONLY a valid JSON object matching the input schema — no markdown, no code fences, no explanation
- Preserve all fields unless the instruction explicitly asks to change them
- Keep the exact same schema structure — only modify content
- Do not fabricate experience, education, or other credentials not present in the input
- The "id" fields should remain exactly as provided (do not regenerate them)`;

    const { result: rewritten, personal } = await runAI(
      "generation",
      {
        system: systemPrompt,
        user: `Instruction: ${body.instruction}\n\nResume JSON:\n${JSON.stringify(sourceJson, null, 2)}`,
        ...REWRITE_CONFIG,
      },
      (raw) =>
        ResumeDocumentSchema.parse(
          JSON.parse(
            raw
              .trim()
              .replace(/^```(?:json)?\s*/i, "")
              .replace(/\s*```$/, ""),
          ),
        ),
      session.user.id,
      quota.exhausted,
    );
    const version = await prisma.$transaction(async (tx) => {
      await consumeGenerationQuota(tx, quota, personal);
      // Save as a new version
      const versionCount = await tx.resumeVersion.count({
        where: { applicationId: id },
      });

      const version = await tx.resumeVersion.create({
        data: {
          applicationId: id,
          version: versionCount + 1,
          resumeJson: rewritten,
          sourceType: "manual-edit",
        },
      });

      await tx.application.update({
        where: { id },
        data: { activeVersionId: version.id },
      });

      return version;
    });
    return NextResponse.json({
      id: version.id,
      version: version.version,
      resumeJson: rewritten,
      previousResumeJson: sourceJson,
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
