import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { enabled, providerIds } from "./providers";

/* Adapt the hosted secret envelope to a dedicated versioned key ring. */
function secret(version: string) {
  if (!/^v[1-9]\d*$/.test(version)) throw new Error("Unknown AI key version");
  const key = Buffer.from(process.env["AI_ENCRYPTION_KEY_" + version.toUpperCase()] ?? "", "base64");
  if (key.length !== 32) throw new Error("Missing AI encryption key");
  return key;
}

/* Authenticate owner, provider and key version as associated data. */
export function encrypt(userId: string, provider: string, value: string) {
  const version = process.env.AI_KEY_VERSION || "v1";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret(version), iv);
  cipher.setAAD(Buffer.from(JSON.stringify([userId, provider, version])));
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return [version, iv.toString("base64url"), data.toString("base64url")].join(".");
}

/* Decrypt only for a server-side call. */
export function decrypt({
  userId,
  provider,
  encryptedKey,
}: {
  userId: string;
  provider: string;
  encryptedKey: string;
}) {
  const [version, iv, body] = encryptedKey.split(".");
  const data = Buffer.from(body, "base64url");
  const decipher = createDecipheriv("aes-256-gcm", secret(version), Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(JSON.stringify([userId, provider, version])));
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString("utf8");
}

/* Keep personal-only mode fail-closed even during a routing rollback. */
export async function policy(userId?: string, loadKey = true) {
  if (!userId) return { personalOnly: false, active: null };
  // Hiding the settings UI must never change an existing billing preference.
  const pref = await prisma.userAIPreference.findUnique({ where: { userId } }).catch((error) => {
    if (!enabled && error.code === "P2021") return null;
    throw error;
  });
  const personalOnly = !!pref?.personalOnly;
  const provider = providerIds.find((id) => id === pref?.activeProvider);
  if (
    !enabled ||
    !loadKey ||
    !provider ||
    !(personalOnly || pref?.fallbackConsent) ||
    process.env.AI_PERSONAL_ROUTING === "false"
  )
    return { personalOnly, active: null };
  const active = await prisma.userAIProvider.findFirst({
    where: { userId, provider, verifiedAt: { not: null } },
  });
  return { personalOnly, active: active && { ...active, provider } };
}

/* An obsolete failed request must never invalidate a newer replacement. */
export async function invalidate(row: { userId: string; provider: string; updatedAt: Date }) {
  const { userId, provider, updatedAt } = row;
  await prisma.userAIProvider.updateMany({
    where: { userId, provider, updatedAt },
    data: { verifiedAt: null },
  });
}
