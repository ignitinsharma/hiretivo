import { uploadRateLimiter } from "@/lib/rate-limit";
import { AIError } from "@/lib/ai/router";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { UserRole } from "@/constants/enums";
import { ensureResume } from "@/lib/ai/ensure-resume";
export const maxDuration = 60;

/* Parse the current upload once. */
export async function POST(_req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (session.user.role !== UserRole.SEEKER) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    if (!(await uploadRateLimiter.limit(session.user.id)).success)
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    await ensureResume(session.user.id);
    return NextResponse.json({ data: { parsed: true } });
  } catch (error) {
    if (error instanceof AIError)
      return NextResponse.json(
        { error: error.message },
        { status: error.status === 401 ? 422 : error.status },
      );

    return NextResponse.json(
      { error: "An unexpected error occurred while parsing your resume. Please try again." },
      { status: 500 },
    );
  }
}
