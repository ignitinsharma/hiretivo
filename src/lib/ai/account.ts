import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { providers, providerIds, type Provider } from "@/lib/ai/providers";
import { encrypt, decrypt, invalidate } from "@/lib/ai/credentials";
import { AIError, complete } from "@/lib/ai/router";

const provider = z.custom<Provider>((v) => providerIds.includes(v as Provider));
const target = z.object({ provider }).strict();
const model = target.extend({ model: z.string().min(1).max(100) });
const connect = model.extend({
  apiKey: z
    .string()
    .trim()
    .min(10)
    .max(512)
    .regex(/^[!-~]+$/),
});
const preference = z.object({ personalOnly: z.boolean(), fallbackConsent: z.boolean() }).strict();
const patch = z.union([preference, model, target]);
const reply = (error: string, status: number) => Response.json({ error }, { status });

/* The account ID comes exclusively from the authenticated handler. */
export async function accountRequest(req: Request, userId: string, test = false) {
  const read = req.method === "GET";
  try {
    if (read) {
      const [connections, prefs] = await Promise.all([
        prisma.userAIProvider.findMany({
          where: { userId },
          select: { provider: true, model: true, verifiedAt: true },
        }),
        prisma.userAIPreference.findUnique({
          where: { userId },
          select: { activeProvider: true, personalOnly: true, fallbackConsent: true },
        }),
      ]);
      return Response.json({ connections, prefs }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (!req.headers.get("content-type")?.startsWith("application/json")) return reply("Expected JSON", 415);
    const schema = test || req.method === "DELETE" ? target : req.method === "POST" ? connect : patch;
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return reply("Check your key and settings.", 400);
    const data: { provider: Provider; model?: string; apiKey?: string } | z.infer<typeof preference> =
      parsed.data;
    if ("personalOnly" in data) {
      await prisma.userAIPreference.upsert({ where: { userId }, create: { userId, ...data }, update: data });
    } else {
      const provider = data.provider;
      const where = { userId_provider: { userId, provider } };
      if (req.method === "DELETE") {
        await prisma.$transaction([
          prisma.userAIProvider.deleteMany({ where: { userId, provider } }),
          prisma.userAIPreference.updateMany({
            where: { userId, activeProvider: provider },
            data: { activeProvider: null, fallbackConsent: false },
          }),
        ]);
      } else {
        const saved = await prisma.userAIProvider.findUnique({ where });
        if (!saved && !data.apiKey) return reply("Connect this provider first.", 404);
        if (req.method === "PATCH" && !data.model) {
          if (!saved?.verifiedAt) return reply("Reconnect this provider first.", 400);
          await prisma.userAIPreference.upsert({
            where: { userId },
            create: { userId, activeProvider: provider },
            update: { activeProvider: provider, fallbackConsent: false },
          });
        } else {
          const selected = data.model ? data.model : saved!.model;
          if (!providers[provider].models.includes(selected)) return reply("Unsupported model", 400);
          const key = data.apiKey ?? decrypt(saved!);
          try {
            await complete(
              { provider, key, model: selected },
              { system: "Return JSON only.", user: 'Return {"ok":true}', max_tokens: 256, temperature: 0 },
              10000,
            );
          } catch (error) {
            if (error instanceof AIError && error.status === 401 && saved && !data.apiKey)
              await invalidate(saved);
            throw error;
          }
          const fields = {
            model: selected,
            verifiedAt: new Date(),
            encryptedKey: encrypt(userId, provider, key),
          };
          if (data.apiKey) {
            await prisma.$transaction([
              prisma.userAIProvider.upsert({
                where,
                create: { userId, provider, ...fields },
                update: fields,
              }),
              prisma.userAIPreference.upsert({
                where: { userId },
                create: { userId, activeProvider: provider },
                update: {},
              }),
              prisma.userAIPreference.updateMany({
                where: { userId, activeProvider: null },
                data: { activeProvider: provider },
              }),
            ]);
          } else {
            const changed = await prisma.userAIProvider.updateMany({
              where: { userId, provider, updatedAt: saved!.updatedAt },
              data: fields,
            });
            if (!changed.count) return reply("Connection changed. Refresh and retry.", 409);
          }
        }
      }
    }
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof AIError) return reply(error.message, error.status === 401 ? 400 : error.status);
    return reply("Unable to save AI settings. Please try again.", 503);
  }
}
