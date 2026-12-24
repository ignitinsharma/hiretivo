import { runAI, AIError } from "@/lib/ai/router";
import { extractPdfText } from "@/lib/ai/pdf-text-extract";
import { ResumeDocumentSchema, type ResumeDocument } from "@/lib/validations/resume.schema";
import { mergeExtractedSkills } from "@/lib/ai/skill-merge";

export type ParseResult =
  | { status: "ok"; data: ResumeDocument }
  | { status: "truncated" }
  | { status: "error"; reason: "ai_unreachable" | "empty_response" | "malformed" };

export function isResumeSuspiciouslyThin(resume: ResumeDocument): string[] {
  const warnings: string[] = [];
  if (resume.experience.length === 0) warnings.push("No experience entries parsed");
  if (resume.skills.categories.length === 0 || resume.skills.categories.every((c) => c.items.length === 0)) {
    warnings.push("No skills parsed");
  } else {
    const totalSkills = resume.skills.categories.reduce((sum, c) => sum + c.items.length, 0);
    if (totalSkills < 3) warnings.push("Very few skills parsed");
  }
  resume.experience.forEach((exp, i) => {
    if (!exp.bullets || exp.bullets.length === 0) {
      warnings.push(`Experience entry ${i} (${exp.company}) has no bullets`);
    }
  });
  return warnings;
}

export const USER_ID_PLACEHOLDER = "__profile_placeholder__";

const MAX_OUTPUT_TOKENS = 8192;

export const SYSTEM_PROMPT = `You are a resume parser. You extract structured JSON from PDF resumes. Follow the JSON template below exactly — fill in the values, keep the structure.

Rules:
- Extract ALL text verbatim — do not summarize or rewrite bullet points
- Preserve original wording of summaries and descriptions
- Capture dates exactly as shown (MMM YYYY format)
- Assign priority 1 to every bullet
- Generate a unique id (cuid-like string) for each array entry
- Group skills into categories (e.g. "Languages", "Frameworks & Libraries", "Tools", "Cloud & DevOps")
- Extract EVERY skill, tool, framework, library, technology, platform, and product mentioned anywhere in the document — including inside experience bullets, project descriptions, certifications, and the summary. Be exhaustive: when in doubt, include it. Never omit a keyword because it seems minor or appears once.
- Keep each extracted skill name exactly as written in the document (e.g. "React", "AWS Lambda", "CI/CD", "Node.js")
- For empty sections, use [] — never omit array fields
- For missing optional single-value fields, use null — never omit them

Return ONLY the JSON object — no markdown, no code fences, no explanation.

JSON template:
{
  "personalInfo": {
    "name": "Full name",
    "email": "email@example.com",
    "phone": "+1 234 567 890",
    "location": "City, State" or null,
    "linkedin": "https://linkedin.com/in/username" or null,
    "github": "https://github.com/username" or null,
    "websiteUrl": "https://example.com" or null,
    "twitter": null
  },
  "summary": "Full professional summary text from the resume or empty string",
  "experience": [
    {
      "id": "unique_id_1",
      "company": "Company Name",
      "title": "Job Title",
      "location": "City, State" or null,
      "startDate": "Jan 2020",
      "endDate": "Mar 2023" or null,
      "current": false,
      "bullets": [
        { "id": "bullet_1", "text": "Full bullet point text", "priority": 1 }
      ]
    }
  ],
  "projects": [
    {
      "id": "proj_1",
      "name": "Project Name",
      "link": "https://..." or null,
      "bullets": [
        { "id": "proj_bullet_1", "text": "Description of work", "priority": 1 }
      ]
    }
  ],
  "education": [
    {
      "id": "edu_1",
      "institution": "University Name",
      "degree": "Bachelor of Science in Computer Science",
      "startDate": "Aug 2016",
      "endDate": "May 2020"
    }
  ],
  "skills": {
    "categories": [
      { "name": "Languages", "items": ["TypeScript", "Python"] }
    ]
  },
  "certifications": [
    {
      "id": "cert_1",
      "name": "Certification Name",
      "issuer": "Issuing Organization" or null,
      "date": "Jun 2022" or null
    }
  ],
  "languages": [
    {
      "id": "lang_1",
      "name": "Language Name",
      "proficiency": "Native" or null
    }
  ]
}`;

function condenseInstructions(): string {
  return `\n\nPRIORITIZATION (very long resume — condense to fit within output limits):
- Keep all roles from the last 10 years in full detail (every bullet, exact wording)
- For experience older than 10 years: keep company, title, dates only — drop ALL bullets
- Maximum 5 bullet points per experience entry
- Maximum 3 projects — pick the most relevant/recent ones
- Maximum 5 certifications — most recent/relevant only
- Do NOT omit any required fields — use [] for empty arrays, null for missing singles`;
}

const USER_PROMPT = `Parse this resume into the JSON template shown above. Extract every section you can find, preserving original wording.`;

function braceSlice(raw: string): string {
  let s = raw.trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first !== -1 && last > first) s = s.slice(first, last + 1);
  return s;
}

function parseAndValidate(raw: string): ParseResult {
  try {
    const parsed = JSON.parse(braceSlice(raw));

    // ponytail: matchMeta/missingSkills are computed server-side (resume-tailor.ts:150, resume-match.ts)
    // The parser never needs to produce them — they contradict the schema (matchScore: number vs null)
    delete parsed.matchMeta;
    delete parsed.missingSkills;

    const doc = {
      ...parsed,
      summary: parsed.summary ?? "",
      personalInfo: parsed.personalInfo && {
        location: null,
        linkedin: null,
        github: null,
        websiteUrl: null,
        twitter: null,
        ...parsed.personalInfo,
        email: parsed.personalInfo.email ?? "",
        phone: parsed.personalInfo.phone ?? "",
      },
      education: parsed.education?.map((entry: ResumeDocument["education"][number]) => ({
        ...entry,
        startDate: entry.startDate ?? "",
        endDate: entry.endDate ?? "",
      })),
      profileId: USER_ID_PLACEHOLDER,
      resumeVersionId: null,
      applicationId: null,
      sourceType: "uploaded" as const,
      generatedAt: new Date().toISOString(),
    };

    const result = ResumeDocumentSchema.safeParse(doc);
    if (!result.success) {
      return { status: "error", reason: "malformed" };
    }
    return { status: "ok", data: mergeExtractedSkills(result.data as ResumeDocument) };
  } catch {
    return { status: "error", reason: "malformed" };
  }
}

/* Prefer locally extracted text. Send files only for scans or a thin text extraction. */
export async function parseResumeWithVision(
  pdfBuffer: Buffer,
  userId: string,
  mime: string | null = "application/pdf",
): Promise<ParseResult> {
  const pdf = mime === "application/pdf";
  let text: string;
  try {
    if (pdf) text = await extractPdfText(pdfBuffer);
    else if (mime === "application/msword") {
      const WordExtractor = require("word-extractor") as new () => {
        extract: (file: Buffer) => Promise<{ getBody: () => string }>;
      };
      text = (await new WordExtractor().extract(pdfBuffer)).getBody();
    } else if (mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document") {
      text = (await (await import("mammoth")).extractRawText({ buffer: pdfBuffer })).value;
    } else throw new Error();
  } catch {
    throw new AIError("Could not read this document. Upload a PDF or an unprotected Word file.", 422);
  }
  text = text.trim().slice(0, 40000);
  if (!pdf && !text) throw new AIError("No text found in this Word document. Try a PDF.", 422);
  const hasText = !pdf || text.length >= 150;
  const { result } = await runAI(
    hasText ? "text" : "pdf",
    {
      system: SYSTEM_PROMPT,
      user: hasText ? USER_PROMPT + "\nRESUME TEXT:\n" + text : USER_PROMPT,
      pdf: hasText ? undefined : pdfBuffer,
      temperature: 0.1,
      max_tokens: MAX_OUTPUT_TOKENS,
      fallback: pdf
        ? { system: SYSTEM_PROMPT + condenseInstructions(), pdf: pdfBuffer, user: USER_PROMPT }
        : { system: SYSTEM_PROMPT + condenseInstructions() },
    },
    (raw, retryAvailable) => {
      const parsed = parseAndValidate(raw);
      if (parsed.status !== "ok")
        throw new AIError(
          "The AI returned an incomplete resume. Retry or choose another model in AI Providers.",
          422,
        );
      if (hasText && retryAvailable && parsed.data.skills.categories.flatMap((c) => c.items).length < 3)
        throw new AIError();
      return parsed;
    },
    userId,
  );
  return result;
}
