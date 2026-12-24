import { parseJobFromText } from "../../src/lib/ai/jd-parser";
import { parse } from "dotenv";
import { readFileSync } from "node:fs";

const cases = [
  ["Backend Engineer", "build reliable billing services", "Go", "PostgreSQL"],
  ["Office Manager", "coordinate office moves and supplier contracts", "Excel", "scheduling"],
  ["Data Scientist", "forecast demand and measure model drift", "Python", "SQL"],
  ["Customer Support Specialist", "resolve escalations across email and chat", "Zendesk", "troubleshooting"],
  ["UX Researcher", "conduct usability studies with customers", "Figma", "interviewing"],
  ["Account Executive", "manage enterprise renewals and close deals", "Salesforce", "negotiation"],
  ["Site Reliability Engineer", "maintain production clusters", "Kubernetes", "Terraform"],
  ["Payroll Analyst", "audit deductions and weekly reports", "Workday", "Excel"],
  ["Frontend Developer", "deliver accessible dashboards", "React", "TypeScript"],
  ["Copywriter", "write campaign copy for retail clients", "SEO", "editing"],
  ["Security Analyst", "review incident reports and assess controls", "Splunk", "Linux"],
  ["Warehouse Supervisor", "organize outbound shipments", "inventory management", "SAP"],
  ["Mobile Engineer", "maintain our iOS app", "Swift", "UIKit"],
  ["Recruiter", "source candidates and conduct screenings", "Greenhouse", "sourcing"],
  ["QA Lead", "design automated regression suites", "Playwright", "JavaScript"],
  ["Graphic Designer", "create packaging and print collateral", "Illustrator", "Photoshop"],
  ["Finance Manager", "lead the month-end close", "QuickBooks", "budgeting"],
  ["Database Administrator", "manage backups and replication", "MySQL", "Bash"],
  ["Teacher", "prepare lessons and evaluate student progress", "lesson planning", "Google Classroom"],
  ["Mechanical Engineer", "prototype industrial equipment", "SolidWorks", "CAD"],
  ["Community Coordinator", "organize volunteer events", "Canva", "event planning"],
  ["Analytics Engineer", "maintain our reporting warehouse", "dbt", "Snowflake"],
  ["Content Strategist", "plan editorial calendars", "WordPress", "SEO"],
  ["Product Manager", "prioritize roadmap requests", "Jira", "analytics"],
  ["Network Engineer", "manage campus networks", "Cisco", "BGP"],
  ["Logistics Planner", "schedule deliveries and analyze routes", "Excel", "routing"],
  ["Cloud Architect", "design fault tolerant services", "AWS", "Docker"],
  ["Legal Assistant", "prepare case files and briefs", "Westlaw", "research"],
  ["Video Editor", "produce training videos", "Premiere Pro", "After Effects"],
  ["Operations Associate", "document procedures and coordinate projects", "Asana", "Notion"],
];

/* Synthetic postings contain no customer information. Redirect stdout to JSONL for manual review. */
async function benchmark() {
  if (process.env.BENCH_ENV)
    process.env.OPENROUTER_API_KEY = parse(readFileSync(process.env.BENCH_ENV)).OPENROUTER_API_KEY;
  if (!process.env.OPENROUTER_API_KEY) throw new Error("Set OPENROUTER_API_KEY");
  const times: number[] = [];
  let passed = 0,
    fallbacks = 0,
    tokens = 0,
    cost = 0;
  const fetchProvider = globalThis.fetch;
  for (const [i, [title, a, b, c]] of cases.entries()) {
    const company = ["Redwood Labs", "Marble Works", "Oak Studio", "River Group", "Cedar Partners"][i % 5];
    const start = [
      company + " is hiring a " + title + ".",
      title + " | " + company + " | Hybrid",
      "Join " + company + " as our next " + title + ".",
    ][i % 3];
    const extra = [
      "",
      "You will report to the department head. This position is open to applicants with three years of relevant experience. Flexible hours are available.",
      [
        "In your first month",
        "During onboarding",
        "In quarterly reviews",
        "Before each launch",
        "At the annual retreat",
        "For every new client",
        "At the end of each sprint",
        "During team planning",
      ]
        .map(
          (event, j) =>
            event +
            ", work with the team to review " +
            [
              "goals",
              "documentation",
              "feedback",
              "quality standards",
              "progress",
              "delivery dates",
              "lessons learned",
              "priorities",
            ][j] +
            ". Record decisions in a shared document and agree on next steps with your manager.",
        )
        .join("\n"),
    ][(i + Math.floor(i / 3)) % 3];
    const input = start + "\nYou will " + a + ". " + extra + "\nRequired skills: " + b + " and " + c + ".";
    let attempts = 0;
    globalThis.fetch = async (url, options) => {
      attempts++;
      const response = await fetchProvider(url, options);
      const data = await response
        .clone()
        .json()
        .catch(() => null);
      tokens += data?.usage?.total_tokens ?? 0;
      cost += data?.usage?.cost ?? 0;
      return response;
    };
    const then = Date.now();
    const output = await parseJobFromText(input).catch(() => null);
    const ms = Date.now() - then;
    times.push(ms);
    if (attempts > 1) fallbacks++;
    const valid =
      output?.title === title &&
      output.company === company &&
      output.description.includes(a) &&
      [b, c].every((skill) => output.skills.some((s) => s.toLowerCase() === skill.toLowerCase()));
    if (valid) passed++;
    console.log(JSON.stringify({ input, output, valid, ms, attempts }));
    if (i === 0 && !output) throw new Error("First probe failed. Check provider availability.");
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ passed, fallbacks, tokens, cost, median: (times[14] + times[15]) / 2 }));
  if (passed < 29) process.exitCode = 1;
}
void benchmark();
