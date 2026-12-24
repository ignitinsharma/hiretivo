import { runAI, AIError } from "@/lib/ai/router";
import { buildCoverLetterPrompt } from "@/lib/ai-prompts";
import type { ResumeDocument } from "@/lib/validations/resume.schema";
import type { CoverLetterInput, CoverLetterOutput } from "@/lib/ai-prompts";

export type CoverLetterResult =
  | { status: "success"; content: string; personal: boolean; raw: CoverLetterOutput }
  | { status: "ai_error"; reason: "timeout" | "malformed_response" }
  | { status: "validation_error"; details: string };

/*
 * generateCoverLetter
 * Generates a tailored cover letter from a resume JSON, job description, job title, and company name.
 * JSON parsing runs inside runAI so malformed responses trigger a fresh AI call.
 * @param resumeJson - The parsed ResumeDocument (already validated)
 * @param jdText - Full job description text
 * @param jobTitle - Job title for personalization
 * @param company - Company name for personalization
 * @returns CoverLetterResult — success with content, or typed error
 */
export async function generateCoverLetter(
  resumeJson: ResumeDocument,
  jdText: string,
  jobTitle: string,
  company: string,
  userId: string,
  exhausted: boolean,
): Promise<CoverLetterResult> {
  const input: CoverLetterInput = {
    jobTitle,
    company,
    jdText,
    resumeName: resumeJson.personalInfo.name,
    resumeSummary: resumeJson.summary,
    resumeSkills: resumeJson.skills.categories.flatMap((c) => c.items),
    experience: resumeJson.experience.slice(0, 3).map((exp) => ({
      title: exp.title,
      company: exp.company,
      period: [exp.startDate, exp.endDate ?? (exp.current ? "Present" : null)].filter(Boolean).join(" – "),
      bullets: exp.bullets.slice(0, 3).map((b) => b.text),
    })),
    projects: resumeJson.projects.slice(0, 2).map((proj) => ({
      name: proj.name,
      bullets: proj.bullets.slice(0, 3).map((b) => b.text),
    })),
  };

  const { system, user } = buildCoverLetterPrompt(input);

  const { result: parsed, personal } = await runAI(
    "generation",
    { system, user, max_tokens: 800, temperature: 0.7 },
    (text) => {
      const cleaned = text
        .trim()
        .replace(/^```(?:json)?\s*/i, "")
        .replace(/\s*```$/i, "");

      const obj = JSON.parse(cleaned) as CoverLetterOutput;
      if (
        !Array.isArray(obj.body_paragraphs) ||
        !obj.body_paragraphs.length ||
        ![obj.greeting, ...obj.body_paragraphs, obj.closing, obj.signoff].every(
          (s) => typeof s === "string" && s.trim(),
        )
      )
        throw new AIError();
      return obj;
    },
    userId,
    exhausted,
  );
  const content = [
    parsed.subject ? `Subject: ${parsed.subject}` : null,
    parsed.greeting,
    "",
    ...parsed.body_paragraphs,
    "",
    parsed.closing,
    "",
    parsed.signoff,
  ]
    .filter((line): line is string => line !== null)
    .join("\n");

  return { status: "success", content, personal, raw: parsed };
}
