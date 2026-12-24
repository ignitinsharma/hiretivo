import { runAI, AIError } from "@/lib/ai/router";
import { checkGenerationQuota, consumeGenerationQuota } from "@/lib/ai/generation-quota";
import { resumeGenFreeLimiter, resumeGenPaidLimiter } from "@/lib/rate-limit";
import { buildTailorResumeMessages, TAILOR_RESUME_CONFIG } from "@/lib/ai-prompts";
import { ResumeDocumentSchema } from "@/lib/validations/resume.schema";
import { computeResumeMatch, resumeMentions } from "@/lib/resume-match";
import { mergeJdSkills } from "@/lib/ai/skill-merge";
import { prisma } from "@/lib/prisma";
import { PlanTier } from "@prisma/client";
import type { ResumeDocument, ResumeMatchMeta } from "@/lib/validations/resume.schema";

export interface TailorResumeInput {
  userId: string;
  runId: string;
  applicationId: string;
  masterResumeJson: ResumeDocument;
  jdText: string;
  confirmedSkills?: string[];
  jobSkills?: string[];
  jobTitle?: string;
}

export type TailorResumeResult =
  | { status: "success"; resumeVersion: ResumeVersionResponse }
  | { status: "quota_exceeded"; used: number; limit: number; resetsAt: string }
  | { status: "rate_limited"; retryAfterSeconds: number }
  | { status: "ai_error"; reason: "timeout" | "malformed_response" | "unreadable_jd" }
  | { status: "validation_error"; details: string };

export interface ResumeVersionResponse {
  id: string;
  version: number;
  resumeJson: ResumeDocument;
  matchMeta: ResumeMatchMeta;
}

interface AiTailorResponse {
  resume: ResumeDocument;
}

function parseAiResponse(raw: string): AiTailorResponse | null {
  try {
    const cleaned = raw
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "");
    const parsed = JSON.parse(cleaned);

    if (!parsed.resume) {
      if (typeof parsed.summary === "string" || Array.isArray(parsed.experience)) {
        console.warn("[resume-tailor] AI returned flat resume — applying fallback");
        return { resume: parsed as ResumeDocument };
      }

      return null;
    }

    return { resume: parsed.resume };
  } catch {
    return null;
  }
}

/*
 * tailorResume
 * The single most important AI call in the product.
 * Takes MasterResume.resumeJson + JD text → produces tailored resume.
 *
 * Ordering:
 * 1. Check generation quota (monthly) — block if exceeded
 * 2. Check hourly rate limit — block if exceeded (free: 5/hr, paid: 15/hr)
 * 3. Call Gemini 2.5 Flash via OpenRouter with retry
 * 4. Validate response against Phase 0 schema
 * 5. On success: consume quota, save as new ResumeVersion, return result
 */
export async function tailorResume(input: TailorResumeInput): Promise<TailorResumeResult> {
  const { userId, applicationId, masterResumeJson, jdText, jobSkills, jobTitle } = input;

  // 1. Quota check — before any AI call
  const quota = await checkGenerationQuota(userId);
  if (!quota.allowed) {
    return { status: "quota_exceeded", used: quota.used, limit: quota.limit, resetsAt: quota.resetsAt };
  }

  // 2. Rate limit check — before any AI call
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { plan: true },
  });

  const isPaid = user?.plan && user.plan !== PlanTier.FREE;
  const limiter = isPaid ? resumeGenPaidLimiter : resumeGenFreeLimiter;
  const { success: rateOk, reset: rateReset } = await limiter.limit(userId);

  if (!rateOk) {
    const retryAfterSeconds = Math.ceil((rateReset - Date.now()) / 1000);
    return { status: "rate_limited", retryAfterSeconds };
  }

  // 3. JD quality check — bail early on unreadable input
  if (!jdText || jdText.trim().length < 50) {
    return { status: "ai_error", reason: "unreadable_jd" };
  }

  // 4. Call AI with retry
  const confirmed = input.confirmedSkills ?? [];
  const source = mergeJdSkills(masterResumeJson, confirmed);
  const supported = resumeMentions(source);
  const { system, user: userMessage } = buildTailorResumeMessages({
    resumeJson: JSON.stringify(source),
    jdText,
    jobSkills,
    jobTitle,
  });

  const { result, personal } = await runAI(
    "generation",
    {
      system,
      user: userMessage,
      temperature: TAILOR_RESUME_CONFIG.temperature,
      max_tokens: TAILOR_RESUME_CONFIG.max_tokens,
      fallback: { max_tokens: 16384 },
    },
    (raw) => {
      const parsed = parseAiResponse(raw);
      if (!parsed?.resume.skills?.categories)
        throw new AIError("Incomplete resume returned. Retry generation or switch AI models.", 422);
      const draft = parsed.resume;
      const skills = {
        categories: draft.skills.categories
          .map((c) => ({ ...c, items: c.items.filter(supported) }))
          .filter((c) => c.items.length),
      };
      const mergedResume = mergeJdSkills(
        mergeJdSkills({ ...draft, skills }, confirmed),
        (jobSkills ?? []).filter(supported),
      );
      const matchMeta = computeResumeMatch(
        mergedResume,
        (jobSkills ?? []).map((name) => ({ name })),
        (masterResumeJson.skills?.categories ?? []).flatMap((c) => c.items ?? []),
      );

      const tailored: ResumeDocument = {
        ...mergedResume,
        profileId: masterResumeJson.profileId,
        resumeVersionId: null,
        applicationId,
        sourceType: "ai-generated",
        generatedAt: new Date().toISOString(),
        matchMeta,
        missingSkills: matchMeta.missingKeywords,
        personalInfo: masterResumeJson.personalInfo,
      };

      const validation = ResumeDocumentSchema.safeParse(tailored);
      if (!validation.success) {
        console.warn(
          "[tailor] Invalid fields",
          validation.error.issues.map((i) => i.path.join(".")),
        );
        throw new AIError("Incomplete resume returned. Retry generation or switch AI models.", 422);
      }
      return { validation, matchMeta };
    },
    userId,
    quota.exhausted,
  );
  const { validation, matchMeta } = result;
  const resumeVersion = await prisma.$transaction(async (tx) => {
    const claimed = await tx.application.updateMany({
      where: {
        id: applicationId,
        seekerId: userId,
        automationRunId: input.runId,
        automationStatus: "GENERATING",
      },
      data: { automationStatus: "READY", failureReason: null },
    });
    if (!claimed.count) throw new AIError("Generation already completed.", 409);
    await consumeGenerationQuota(tx, quota, personal);
    // 7. Save as new ResumeVersion — never writes to MasterResume
    const existingVersions = await tx.resumeVersion.count({
      where: { applicationId },
    });

    const resumeVersion = await tx.resumeVersion.create({
      data: {
        applicationId,
        version: existingVersions + 1,
        resumeJson: validation.data,
        sourceType: "ai-generated",
      },
    });

    // 8. Update application: bump generationCount, set activeVersionId
    await tx.application.update({
      where: { id: applicationId },
      data: {
        generationCount: { increment: 1 },
        activeVersionId: resumeVersion.id,
      },
    });

    return resumeVersion;
  });
  return {
    status: "success",
    resumeVersion: {
      id: resumeVersion.id,
      version: resumeVersion.version,
      resumeJson: validation.data,
      matchMeta,
    },
  };
}
