import { test } from "node:test";
import assert from "node:assert/strict";
import { resumeInfo, readResume } from "../../resume-file";
import { computeResumeMatch, resumeMentions, skillPattern } from "../../resume-match";

test("inline uploads expose metadata and preserve the original bytes", async () => {
  const file = Buffer.from("%PDF-1.7/test");
  const key = "data:application/pdf;base64," + file.toString("base64");
  assert.deepEqual(resumeInfo(key), { name: "Resume.pdf", size: file.length, type: "application/pdf" });
  const named = key.replace(";base64", ";name=My%20Resume.pdf;base64");
  assert.equal(resumeInfo(named).name, "My Resume.pdf");
  assert.deepEqual(await readResume(named), file);
  assert.equal(resumeInfo("resumes/user/90-uid/My%20Resume.docx").size, 90);
});

test("match object bullets, aliases, projects and punctuation without inventing skills", () => {
  const doc = {
    summary: "",
    experience: [{ bullets: [{ text: "Built C++ and React.js apps" }] }],
    projects: [{ bullets: ["NodeJS, C#"] }],
    skills: { categories: [] },
  };
  const names = ["C", "C++", "C#", "Node.js", "React", "ReactJS", "Java"];
  assert.deepEqual(names.filter(resumeMentions(doc)), ["C++", "C#", "Node.js", "React", "ReactJS"]);
  const result = computeResumeMatch(
    doc,
    names.map((name) => ({ name })),
    ["React.js"],
  );
  assert.equal(result.requiredSkillsMatched, 4);
  assert.deepEqual(result.missingKeywords, ["C", "Java"]);
  assert.deepEqual(result.addedKeywords, ["C++", "C#", "Node.js"]);
});

test("preview highlights whole skills and aliases", () => {
  const chunks = "JavaScript NodeJS Java C++ C#".split(skillPattern(["Java", "Node.js", "C++", "C"]));
  assert.deepEqual(
    chunks.filter((_, i) => i % 2 === 1),
    ["NodeJS", "Java", "C++"],
  );
});
