import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { accountRequest } from "../account";
import { decrypt, encrypt, policy } from "../credentials";
import { runAI } from "../router";
import { checkGenerationQuota, consumeGenerationQuota, QuotaType } from "../generation-quota";
import { prisma } from "../../prisma";

process.env.AI_ENCRYPTION_KEY_V1 = randomBytes(32).toString("base64");
process.env.AI_KEY_VERSION = "v1";
const apiKey = "synthetic-key-for-testing";
const provider = "groq";
const model = "openai/gpt-oss-20b";
test("keys bind owner, provider and version across rotation", () => {
  const encryptedKey = encrypt("alice", provider, apiKey);
  const row = { encryptedKey, userId: "alice", provider };
  assert.ok(!encryptedKey.includes(apiKey));
  assert.throws(() => decrypt({ ...row, userId: "bob" }));
  assert.throws(() => decrypt({ ...row, provider: "google" }));
  process.env.AI_ENCRYPTION_KEY_V2 = randomBytes(32).toString("base64");
  process.env.AI_KEY_VERSION = "v2";
  assert.equal(decrypt(row), apiKey);
  assert.equal(decrypt({ ...row, encryptedKey: encrypt("alice", provider, apiKey) }), apiKey);
});

test(
  "account persistence, routing, queue and monthly quotas",
  { skip: !process.env.AI_TEST_DATABASE_URL },
  async (t) => {
    const url = new URL(process.env.AI_TEST_DATABASE_URL!);
    assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
    assert.equal(process.env.NEXT_PUBLIC_AI_PROVIDERS, "true");
    process.env.DATABASE_URL = url.href;
    process.env.OPENROUTER_API_KEY = "synthetic-platform-key";
    const userId = randomUUID(),
      other = randomUUID();
    await prisma.user.createMany({ data: [{ id: userId }, { id: other }] });
    t.after(async () => {
      await prisma.user.deleteMany({ where: { id: { in: [userId, other] } } });
      await prisma.$disconnect();
    });
    const request = (method: string, body?: object, owner = userId, test = false) =>
      accountRequest(
        new Request("https://example.org", {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        owner,
        test,
      );
    let status = 200,
      platformStatus = 402;
    const calls: string[] = [];
    let content = '{"ok":true}';
    t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
      const personal = url.includes("groq.com");
      calls.push(personal ? "personal" : "platform");
      const code = personal ? status : platformStatus;
      if (personal && (init.headers as Record<string, string>).Authorization !== "Bearer " + apiKey)
        return new Response(null, { status: 401 });
      return Response.json({ choices: [{ message: { content } }] }, { status: code });
    });
    assert.equal((await request("POST", { provider, model, apiKey })).status, 200);
    const before = await (await request("GET")).text();
    assert.ok(!before.includes(apiKey) && !before.includes("encryptedKey"));
    assert.equal((await (await request("GET", undefined, other)).json()).connections.length, 0);
    assert.equal((await request("POST", { provider }, other, true)).status, 404);
    assert.equal((await request("POST", { provider, model, apiKey: "invalid-replacement" })).status, 400);
    assert.equal(await (await request("GET")).text(), before);
    assert.equal(calls.length, 2);
    assert.equal((await request("PATCH", { provider, model: "openai/gpt-oss-120b" })).status, 200);
    const generate = (exhausted = false) =>
      runAI(
        "generation",
        { system: "json", user: "test", temperature: 0, max_tokens: 20 },
        (raw) => JSON.parse(raw),
        userId,
        exhausted,
      );
    await assert.rejects(generate(), /Connect/);
    assert.equal(calls.at(-1), "platform");
    await request("PATCH", { personalOnly: false, fallbackConsent: true });
    assert.equal((await generate()).personal, true);
    assert.deepEqual(calls.slice(-2), ["platform", "personal"]);
    platformStatus = 200;
    assert.equal((await generate()).personal, false);
    const q = await checkGenerationQuota(userId);
    await prisma.generationQuota.create({
      data: { userId, month: q.periodKey, type: q.type, count: q.limit - 1 },
    });
    const results = await Promise.allSettled(
      [1, 2].map(() => prisma.$transaction((tx) => consumeGenerationQuota(tx, q, false))),
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await checkGenerationQuota(userId)).allowed, true);
    assert.equal((await checkGenerationQuota(userId, QuotaType.COVER_LETTER)).used, 0);
    const personal = await generate(true);
    assert.equal(personal.personal, true);
    await prisma.$transaction((tx) => consumeGenerationQuota(tx, q, personal.personal));
    assert.equal((await checkGenerationQuota(userId)).used, q.limit);
    await request("PATCH", { personalOnly: true, fallbackConsent: false });
    assert.equal((await generate()).personal, true);
    process.env.AI_PERSONAL_ROUTING = "false";
    await assert.rejects(generate(), /Connect/);
    process.env.AI_PERSONAL_ROUTING = "true";
    for (status of [429, 503, 402]) {
      const count: number = calls.length;
      await assert.rejects(generate());
      assert.deepEqual(calls.slice(count), status === 402 ? ["personal"] : ["personal", "personal"]);
      assert.ok((await policy(userId)).active);
    }
    status = 200;
    const resume = {
      profileId: userId,
      personalInfo: {
        name: "Example",
        email: "test@example.org",
        phone: "",
        location: null,
        linkedin: null,
        github: null,
        websiteUrl: null,
        twitter: null,
      },
      summary: "Programmer",
      experience: [],
      projects: [],
      education: [],
      skills: { categories: [] },
      certifications: [],
      languages: [],
    };
    content = JSON.stringify({ resume });
    const job = await prisma.job.create({
      data: {
        title: "Engineer",
        description: "Build software, test and maintain the application with the team.",
        jobType: "FULL_TIME",
        applyType: "EXTERNAL",
      },
    });
    t.after(async () => {
      await prisma.job.delete({ where: { id: job.id } });
      await prisma.$disconnect();
    });
    await prisma.masterResume.create({ data: { userId, resumeJson: resume } });
    const runId = randomUUID();
    const app = await prisma.application.create({
      data: {
        jobId: job.id,
        seekerId: userId,
        automationRunId: runId,
        automationStatus: "GENERATING",
        matchScore: 0,
      },
    });
    const { generationRunLimiter, resumeGenFreeLimiter } = await import("../../rate-limit");
    let claimed = false;
    t.mock.method(generationRunLimiter, "limit", async () => {
      const success = !claimed;
      claimed = true;
      return { success };
    });
    t.mock.method(resumeGenFreeLimiter, "limit", async () => ({ success: true }));
    const { runApplicationGeneration } = await import("../../generation/run-application-generation");
    const run = () =>
      runApplicationGeneration({
        userId,
        applicationId: app.id,
        runId,
        jdText: job.description,
        confirmedSkills: ["C++", "React.js"],
        forceGenerate: false,
      });
    const beforeQueue = calls.length;
    await Promise.all([run(), run()]);
    assert.equal(calls.length, beforeQueue + 1);
    await run();
    const finished = await prisma.application.findUniqueOrThrow({ where: { id: app.id } });
    const version = await prisma.resumeVersion.findFirstOrThrow({ where: { applicationId: app.id } });
    assert.deepEqual(
      (version.resumeJson as { skills: { categories: { items: string[] }[] } }).skills.categories.flatMap(
        (c) => c.items,
      ),
      ["C++", "React"],
    );
    assert.deepEqual((await prisma.masterResume.findUniqueOrThrow({ where: { userId } })).resumeJson, resume);
    assert.equal(finished.automationStatus, "READY", finished.failureReason ?? calls.join(" "));
    assert.equal(await prisma.resumeVersion.count({ where: { applicationId: app.id } }), 1);
    assert.equal((await checkGenerationQuota(userId)).used, q.limit);
    status = 401;
    await assert.rejects(generate(), /Reconnect/);
    assert.equal((await policy(userId)).active, null);
    status = 200;
    assert.equal((await request("POST", { provider }, userId, true)).status, 200);
    assert.equal((await request("DELETE", { provider })).status, 200);
    const n = calls.length;
    await assert.rejects(generate());
    assert.equal(calls.length, n);
    assert.equal(await prisma.userAIProvider.count({ where: { userId } }), 0);
  },
);
