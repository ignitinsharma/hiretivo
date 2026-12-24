import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const promptSrc = readFileSync("src/lib/ai-prompts.ts", "utf8");
import { attemptMs, runAI } from "../router";

describe("resume-tailor truncation handling", () => {
  it("allows enough output tokens for a full tailored resume", () => {
    assert.match(promptSrc, /max_tokens: 8192/);
  });
  it("retries once with the larger budget when output truncates", async (t) => {
    const limits: number[] = [];
    t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
      limits.push(JSON.parse(String(init.body)).max_tokens);
      return Response.json({
        choices: [{ finish_reason: limits.length === 1 ? "length" : "stop", message: { content: "{}" } }],
      });
    });
    await runAI(
      "generation",
      { system: "json", user: "", temperature: 0, max_tokens: 8192, fallback: { max_tokens: 16384 } },
      (raw) => JSON.parse(raw),
    );
    assert.deepEqual(limits, [8192, 16384]);
    assert.ok(attemptMs.generation * 2 < 60000);
    assert.ok(attemptMs.jd * 2 <= 20000);
  });
});
