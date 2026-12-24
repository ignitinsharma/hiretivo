import assert from "node:assert/strict";
import { test } from "node:test";
import { parseJobFromText } from "../jd-parser";
import { llama, oss } from "../../openrouter";
import { AIError, complete } from "../router";

const job = {
  title: "Designer",
  company: "Studio",
  description: "Design web applications for enterprise customers using Figma.",
  skills: ["Figma"],
};
const valid = () => Response.json({ choices: [{ message: { content: JSON.stringify(job) } }] });
for (const failure of [404, 410, 429, 500, 0, 200]) {
  test("one validated JD fallback on " + failure, async (t) => {
    const calls: string[] = [];
    t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push(body.model);
      assert.ok(init.signal as AbortSignal);
      if (calls.length === 2) return valid();
      if (!failure) throw new Error("timeout");
      return Response.json({ choices: [{ message: { content: '{"skills":[42]}' } }] }, { status: failure });
    });
    assert.deepEqual(await parseJobFromText(job.description), job);
    assert.deepEqual(calls, [llama, oss]);
  });
}
test("infrastructure is distinct from invalid input", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.equal(await parseJobFromText("bad"), null);
  await assert.rejects(parseJobFromText(job.description), AIError);
});
test("reject incompatible PDF before sending", async () => {
  await assert.rejects(
    complete(
      { provider: "groq", model: oss, key: "fake" },
      { system: "", user: "", temperature: 0, max_tokens: 10, pdf: Buffer.alloc(1) },
      100,
    ),
    /Scanned PDFs/,
  );
});

test("a complete JSON-LD job takes precedence over a long page", async (t) => {
  const { parseJobFromUrl } = await import("../jd-parser");
  const posting = {
    "@type": "JobPosting",
    title: job.title,
    hiringOrganization: { name: job.company },
    description: job.description.repeat(8),
  };
  const mock = t.mock.method(
    globalThis,
    "fetch",
    async () =>
      new Response(
        '<script type="application/ld+json">' +
          JSON.stringify(posting) +
          "</script>" +
          "page text ".repeat(100),
        { headers: { "Content-Type": "text/html" } },
      ),
  );
  assert.equal((await parseJobFromUrl("https://jobs.lever.co/example/123"))?.company, job.company);
  assert.equal(mock.mock.callCount(), 1);
});
