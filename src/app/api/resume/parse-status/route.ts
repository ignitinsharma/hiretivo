import { resumeInfo } from "@/lib/resume-file";
import { dataFetchRateLimiter, getRateLimitIp } from "@/lib/rate-limit";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { ResumeParseStatus, UserRole } from "@/constants/enums";
import { prisma } from "@/lib/prisma";

/*
 * GET /api/resume/parse-status
 * Returns whether the user's resume has been parsed.
 * Used by the dashboard to show parsing state.
 */
export async function GET(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (session.user.role !== UserRole.SEEKER) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (!(await dataFetchRateLimiter.limit(getRateLimitIp(req))).success)
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    const [profile, masterResume] = await Promise.all([
      prisma.seekerProfile.findUnique({
        where: { userId: session.user.id },
        select: { resumeKey: true },
      }),
      prisma.masterResume.findUnique({
        where: { userId: session.user.id },
        select: { id: true },
      }),
    ]);

    const file = profile?.resumeKey ? resumeInfo(profile.resumeKey) : null;
    return NextResponse.json({
      file,
      status: masterResume
        ? ResumeParseStatus.PARSED
        : file
          ? ResumeParseStatus.UNPARSED
          : ResumeParseStatus.NO_RESUME,
    });
  } catch {
    return NextResponse.json({ error: "Unable to check resume status." }, { status: 503 });
  }
}
