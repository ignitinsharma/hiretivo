import { attemptMs } from "../router";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const SOURCE = "src/lib/ai/resume-parser.ts";
const src = readFileSync(SOURCE, "utf8");

describe("resume parser request config", () => {
  it("caps max output tokens at 8192 for latency", () => {
    assert.match(src, /const MAX_OUTPUT_TOKENS = 8192;/);
  });
  it("bounds text and PDF requests", () => {
    assert.equal(attemptMs.text, 20000);
    assert.equal(attemptMs.pdf, 20000);
  });
});
