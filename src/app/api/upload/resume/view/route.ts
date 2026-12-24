import { NextResponse } from "next/server";

import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { readResume, resumeInfo, documentMime } from "@/lib/resume-file";
import { UserRole } from "@/constants/enums";
import { dataFetchRateLimiter } from "@/lib/rate-limit";

/*
 * GET /api/upload/resume/view
 * Streams the authenticated seeker's original resume.
 * Only PDFs may open inline.
 */
export async function GET(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (session.user.role !== UserRole.SEEKER) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { success } = await dataFetchRateLimiter.limit(session.user.id);
  if (!success) {
    return NextResponse.json({ error: "Too many requests" }, { status: 429 });
  }

  const profile = await prisma.seekerProfile.findUnique({
    where: { userId: session.user.id },
    select: { resumeKey: true },
  });

  if (!profile?.resumeKey) {
    return NextResponse.json({ error: "No resume found" }, { status: 404 });
  }

  try {
    const file = await readResume(profile.resumeKey);
    const info = resumeInfo(profile.resumeKey);
    const type = documentMime(file);
    const inline = type === "application/pdf" && !new URL(request.url).searchParams.has("download");
    return new Response(new Uint8Array(file), {
      headers: {
        "Content-Type": type ?? "application/octet-stream",
        "Content-Disposition":
          (inline ? "inline" : "attachment") +
          "; filename*=UTF-8''" +
          encodeURIComponent(info.name).replace(/'/g, "%27"),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return NextResponse.json({ error: "Could not read the saved file." }, { status: 502 });
  }
}
