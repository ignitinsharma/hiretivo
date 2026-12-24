import { createHash, randomUUID } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { redis } from "@/lib/redis";
import { readResume, documentMime } from "@/lib/resume-file";
import { parseResumeWithVision } from "./resume-parser";
import { AIError } from "./router";

/* Share work across dashboard, settings and generation. Never commit a replaced file. */
export async function ensureResume(userId: string) {
  const where = { userId };
  const ready = async () => !!(await prisma.masterResume.findUnique({ where, select: { id: true } }));
  if (await ready()) return;
  const profile = await prisma.seekerProfile.findUnique({
    where,
    select: { resumeKey: true, linkedinUrl: true, githubUrl: true, websiteUrl: true },
  });
  const key = profile?.resumeKey;
  if (!key) throw new AIError("Upload your resume to get started.", 409);
  const lock = "resume:parse:" + userId + ":" + createHash("sha256").update(key).digest("hex");
  const token = randomUUID();
  if (!(await redis.set(lock, token, { nx: true, ex: 65 }))) {
    for (let i = 0; i < 50; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (await ready()) return;
      if (!(await redis.exists(lock))) break;
    }
    throw new AIError("Resume processing has not completed. Please retry.", 409);
  }
  try {
    if (await ready()) return;
    const bytes = await readResume(key).catch(() => {
      throw new AIError("Could not read your saved file. Retry or replace it in Settings.", 502);
    });
    const result = await parseResumeWithVision(bytes, userId, documentMime(bytes));
    if (result.status !== "ok")
      throw new AIError("Could not parse this resume. Try a shorter text PDF.", 422);
    const doc = result.data;
    doc.profileId = userId;
    doc.personalInfo.linkedin ||= profile.linkedinUrl;
    doc.personalInfo.github ||= profile.githubUrl;
    doc.personalInfo.websiteUrl ||= profile.websiteUrl;
    await prisma.$transaction(async (tx) => {
      const [current] = await tx.$queryRaw<
        { resumeKey: string | null }[]
      >`SELECT "resumeKey" FROM "SeekerProfile" WHERE "userId" = ${userId} FOR UPDATE`;
      if (current?.resumeKey !== key)
        throw new AIError("Your resume changed. Retry with the latest upload.", 409);
      await tx.masterResume.upsert({
        where,
        create: { userId, resumeJson: doc },
        update: { resumeJson: doc },
      });
    });
  } finally {
    await redis
      .eval(
        "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end return 0",
        [lock],
        [token],
      )
      .catch(() => undefined);
  }
}
