import { randomUUID } from "node:crypto";
import { deleteFile, getSignedFileUrl, uploadFile } from "./r2";
import { prisma } from "./prisma";
import { RESUME_MIME_TYPES } from "./validations/upload.schema";
import { detectMimeFromBytes } from "./validations/file-signature";

/* Public metadata only. Legacy inline uploads have no original filename. */
export function resumeInfo(key: string) {
  const inline = key.startsWith("data:");
  const head = inline ? key.slice(0, key.indexOf(",")) : key;
  const type = inline
    ? head.slice(5).split(";")[0]
    : key.toLowerCase().endsWith(".docx")
      ? RESUME_MIME_TYPES[2]
      : key.toLowerCase().endsWith(".doc")
        ? RESUME_MIME_TYPES[1]
        : RESUME_MIME_TYPES[0];
  const ext = type === RESUME_MIME_TYPES[1] ? "doc" : type === RESUME_MIME_TYPES[2] ? "docx" : "pdf";
  const name = inline ? head.match(/;name=([^;]+)/)?.[1] : key.split("/").pop();
  const size = inline
    ? Buffer.byteLength(key.slice(head.length + 1), "base64")
    : Number(
        key
          .split("/")
          .at(-2)
          ?.match(/^([0-9]+)-/)?.[1] ?? 0,
      );
  let filename = name || "Resume." + ext;
  try {
    filename = decodeURIComponent(filename);
  } catch {
    /* A legacy filename may contain a literal percent sign. */
  }
  return { name: filename, type, size };
}

/* Keep the prior upload and parsed document until the replacement is durable. */
export async function saveResume(userId: string, file: File, bytes: Uint8Array) {
  const encoded = encodeURIComponent(file.name.replace(/[\\/\x00-\x1f]/g, "_"));
  const remote =
    process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY;
  const key = remote
    ? `resumes/${userId}/${file.size}-${randomUUID()}/${encoded}`
    : `data:${file.type};name=${encoded};base64,${Buffer.from(bytes).toString("base64")}`;
  if (remote) await uploadFile(file, key);
  const old = await prisma.$transaction(async (tx) => {
    const prev = await tx.seekerProfile.findUnique({ where: { userId }, select: { resumeKey: true } });
    await tx.seekerProfile.upsert({
      where: { userId },
      create: { userId, resumeKey: key },
      update: { resumeKey: key },
    });
    await tx.masterResume.deleteMany({ where: { userId } });
    return prev?.resumeKey;
  });
  if (old?.startsWith("resumes/" + userId + "/")) await deleteFile(old).catch(() => undefined);
  return resumeInfo(key);
}

/* Resolve only the authenticated user's stored resume. */
export async function readResume(key: string) {
  if (key.startsWith("data:")) return Buffer.from(key.slice(key.indexOf(",") + 1), "base64");
  const url = await getSignedFileUrl(key);
  if (!url.startsWith("https://")) throw new Error("Storage unavailable");
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error("Storage unavailable");
  return Buffer.from(await res.arrayBuffer());
}

/* Word OpenXML files are ZIP containers. */
export function documentMime(bytes: Uint8Array) {
  const type = detectMimeFromBytes(bytes);
  return type === "application/zip" ? RESUME_MIME_TYPES[2] : type;
}
