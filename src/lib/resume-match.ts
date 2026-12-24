import { slugifySkillName, uniqueCanonicalSkillNames } from "@/lib/skills/canonicalize";
export interface JobSkillInput {
  name: string;
}

export interface ResumeMatchResult {
  matchScore: number;
  requiredSkillsMatched: number;
  requiredSkillsTotal: number;
  preferredSkillsMatched: number;
  preferredSkillsTotal: number;
  addedKeywords: string[];
  missingKeywords: string[];
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/* Share exact keyword boundaries with the PDF preview, including C++ and C#. */
export function skillPattern(skills: string[]) {
  const terms = uniqueCanonicalSkillNames(skills)
    .sort((a, b) => b.length - a.length)
    .map((name) => {
      switch (name.toLowerCase()) {
        case "react":
          return "react(?:[. ]?js)?";
        case "node.js":
          return "node[. ]?js";
        case "next.js":
          return "next[. ]?js";
        case "backend":
          return "back[- ]?end";
        case "e-commerce":
          return "e[- ]?commerce";
        default:
          return escapeRegex(name);
      }
    });
  return new RegExp(`(?<![\\p{L}\\p{N}_+#])(${terms.join("|") || "(?!)"})(?![\\p{L}\\p{N}_+#])`, "iu");
}

type Entry = { bullets: (string | { text: string })[] };
interface MatchDocument {
  summary: string;
  experience: Entry[];
  projects?: Entry[];
  certifications?: { name: string }[];
  skills: { categories: { items: string[] }[] };
}

/* Use the same evidence for generation and rescoring edited documents. */
export function resumeMentions(doc: MatchDocument) {
  const text = [
    doc.summary,
    ...[...(doc.experience ?? []), ...(doc.projects ?? [])].flatMap((entry) =>
      (entry.bullets ?? []).map((b) => (typeof b === "string" ? b : b.text)),
    ),
    ...(doc.certifications ?? []).map((c) => c.name),
    ...(doc.skills?.categories ?? []).flatMap((c) => c.items),
  ].join("\n");
  return (skill: string) => skillPattern([skill]).test(text);
}

export function computeResumeMatch(
  tailoredResume: MatchDocument,
  jobSkills: JobSkillInput[],
  masterResumeSkillNames: string[],
): ResumeMatchResult {
  if (jobSkills.length === 0) {
    return {
      matchScore: 0,
      requiredSkillsMatched: 0,
      requiredSkillsTotal: 0,
      preferredSkillsMatched: 0,
      preferredSkillsTotal: 0,
      addedKeywords: [],
      missingKeywords: [],
    };
  }

  const mentions = resumeMentions(tailoredResume);
  jobSkills = uniqueCanonicalSkillNames(jobSkills.map((s) => s.name)).map((name) => ({ name }));
  const masterSkillLower = masterResumeSkillNames.map(slugifySkillName);

  const addedKeywords: string[] = [];
  const missingKeywords: string[] = [];
  let requiredMatched = 0;

  for (const js of jobSkills) {
    const found = mentions(js.name);
    if (found) {
      requiredMatched++;
      if (!masterSkillLower.includes(slugifySkillName(js.name))) {
        addedKeywords.push(js.name);
      }
    } else {
      missingKeywords.push(js.name);
    }
  }

  const totalRequired = jobSkills.length;
  const matchScore = totalRequired === 0 ? 0 : Math.round((requiredMatched / totalRequired) * 100);

  return {
    matchScore,
    requiredSkillsMatched: requiredMatched,
    requiredSkillsTotal: totalRequired,
    preferredSkillsMatched: 0,
    preferredSkillsTotal: 0,
    addedKeywords,
    missingKeywords,
  };
}
