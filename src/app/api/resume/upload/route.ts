import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/auth";
import { UserRole } from "@/constants/enums";

import { saveResume, documentMime } from "@/lib/resume-file";
import { resumeUploadLimiter } from "@/lib/rate-limit";
import { RESUME_MAX_BYTES, RESUME_MIME_TYPES } from "@/lib/validations/upload.schema";

/*
 * POST /api/resume/upload
 * Uploads a resume PDF to R2 for persistent storage.
 * Parsing happens asynchronously after onboarding — see POST /api/resume/parse.
 */
export async function POST(req: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    if (session.user.role !== UserRole.SEEKER) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const { success } = await resumeUploadLimiter.limit(session.user.id);
    if (!success) {
      return NextResponse.json({ error: "Too many requests" }, { status: 429 });
    }

    const formData = await req.formData();
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Missing file" }, { status: 400 });
    }

    if (!RESUME_MIME_TYPES.includes(file.type as (typeof RESUME_MIME_TYPES)[number])) {
      return NextResponse.json({ error: "Unsupported file type" }, { status: 400 });
    }

    if (file.size > RESUME_MAX_BYTES) {
      return NextResponse.json({ error: "File too large (max 5 MB)" }, { status: 400 });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    if (documentMime(bytes) !== file.type) {
      return NextResponse.json(
        { error: "File content does not match an allowed document type" },
        { status: 400 },
      );
    }

    const info = await saveResume(session.user.id, file, bytes);
    return NextResponse.json({ data: { ...info, key: info.name, url: "/api/upload/resume/view" } });
  } catch {
    return NextResponse.json({ error: "Failed to upload resume. Please try again." }, { status: 500 });
  }
}
