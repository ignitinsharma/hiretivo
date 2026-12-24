import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { parseResumeWithVision } from "../resume-parser";
import { lite, flash, oss } from "../../openrouter";

for (const scanned of [true, false]) {
  test("resume fallback, scanned=" + scanned, async (t) => {
    const doc = await PDFDocument.create();
    const page = doc.addPage();
    if (!scanned)
      for (let i = 0; i < 8; i++)
        page.drawText("Maintained web services in JavaScript", { x: 30, y: 730 - i * 25 });
    const resume = {
      personalInfo: {
        name: "Example",
        email: "",
        phone: "",
        location: null,
        linkedin: null,
        github: null,
        websiteUrl: null,
        twitter: null,
      },
      summary: "",
      experience: [],
      projects: [],
      education: [],
      skills: { categories: [] },
      certifications: [],
      languages: [],
    };
    const calls: { model: string; file: boolean; low: boolean }[] = [];
    t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({
        model: body.model,
        file: Array.isArray(body.messages[1].content),
        low: body.reasoning?.effort === "low",
      });
      return Response.json({
        choices: [
          { message: { content: scanned && calls.length === 1 ? "invalid" : JSON.stringify(resume) } },
        ],
      });
    });
    const parsed = await parseResumeWithVision(Buffer.from(await doc.save()), "");
    assert.equal(parsed.status, "ok");
    assert.deepEqual(calls, [
      { model: scanned ? lite : oss, file: scanned, low: !scanned },
      { model: scanned ? flash : lite, file: true, low: false },
    ]);
  });
}
