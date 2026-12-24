import { confirmedSkillsSchema } from "@/lib/generation/qstash";
import { ensureResume } from "@/lib/ai/ensure-resume";
import { AIError } from "@/lib/ai/router";
import { writeRateLimiter } from "@/lib/rate-limit";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { auth } from "@/auth";
import { AutomationStatus } from "@/constants/enums";
import { prisma } from "@/lib/prisma";
import { dispatchGenerationJob } from "@/lib/generation/dispatch-generation";
import { stripHtml } from "@/lib/utils";

export const maxDuration = 60;
const generateRequestSchema = z.object({
  initialGeneration: z.boolean().optional(),
  confirmedSkills: confirmedSkillsSchema,
  jdText: z.string().optional(),
  forceGenerate: z.boolean().optional(),
  baseResumeJson: z.unknown().optional(),
});

/* Queues resume generation and returns before the AI worker starts. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (!(await writeRateLimiter.limit(session.user.id)).success)
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  const { id } = await params;
  const application = await prisma.application.findFirst({
    where: { id, seekerId: session.user.id },
    select: { id: true, automationStatus: true, job: { select: { description: true } } },
  });
  if (!application) return NextResponse.json({ error: "Application not found" }, { status: 404 });

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const parsed = generateRequestSchema.safeParse(body);
  if (!parsed.success)
    return NextResponse.json(
      { error: "Enter up to 20 skills of at most 80 characters each." },
      { status: 422 },
    );
  if (
    parsed.data.initialGeneration &&
    application.automationStatus === AutomationStatus.READY &&
    !parsed.data.forceGenerate &&
    request.nextUrl.searchParams.get("forceGenerate") !== "true"
  ) {
    return NextResponse.json({ status: AutomationStatus.READY });
  }
  const jdText = parsed.data.jdText?.trim() || stripHtml(application.job.description ?? "").trim();
  const forceGenerate =
    request.nextUrl.searchParams.get("forceGenerate") === "true" || (parsed.data.forceGenerate ?? false);
  if (!jdText) {
    await prisma.application.update({
      where: { id },
      data: { automationStatus: AutomationStatus.FAILED, failureReason: "No job description available" },
    });
    return NextResponse.json(
      { error: "validation_error", message: "No job description available to generate from." },
      { status: 422 },
    );
  }

  const wordCount = jdText.split(/\s+/).length;
  if (wordCount < 5 && !forceGenerate) {
    return NextResponse.json({ error: "jd_too_short", wordCount }, { status: 422 });
  }

  if (application.automationStatus === AutomationStatus.GENERATING) {
    return NextResponse.json({ status: AutomationStatus.GENERATING }, { status: 202 });
  }

  try {
    await ensureResume(session.user.id);
  } catch (error) {
    const message = error instanceof AIError ? error.message : "Could not prepare your resume. Please retry.";
    return NextResponse.json(
      { error: message, message },
      { status: error instanceof AIError && error.status !== 401 ? error.status : 422 },
    );
  }
  const runId = randomUUID();
  const started = await prisma.application.updateMany({
    where: { id, seekerId: session.user.id, automationStatus: application.automationStatus },
    data: {
      automationStatus: AutomationStatus.GENERATING,
      failureReason: null,
      automationRunId: runId,
      generationStartedAt: new Date(),
    },
  });

  if (!started.count) return NextResponse.json({ status: AutomationStatus.GENERATING }, { status: 202 });
  try {
    const dispatched = await dispatchGenerationJob(
      {
        applicationId: id,
        userId: session.user.id,
        runId,
        jdText,
        forceGenerate,
        confirmedSkills: parsed.data.confirmedSkills,
        baseResumeJson: parsed.data.baseResumeJson,
      },
      request.url,
    );

    if (dispatched.queued) {
      return NextResponse.json({ status: AutomationStatus.GENERATING, runId }, { status: 202 });
    }

    // Non-production: generation already completed inline — report the real
    // terminal status instead of a GENERATING 202 the client would poll away.
    const finished = await prisma.application.findUnique({
      where: { id },
      select: { automationStatus: true, failureReason: true },
    });
    return NextResponse.json({
      status: finished?.automationStatus ?? AutomationStatus.GENERATING,
      failureReason: finished?.failureReason ?? null,
      runId,
    });
  } catch (error) {
    console.error("[generate] Failed to enqueue job:", error);
    await prisma.application.updateMany({
      where: { id, automationRunId: runId },
      data: { automationStatus: AutomationStatus.FAILED, failureReason: "Could not start resume generation" },
    });
    return NextResponse.json(
      { error: "queue_error", message: "Could not start resume generation" },
      { status: 503 },
    );
  }
}
