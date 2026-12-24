import { Client } from "@upstash/qstash";
import { z } from "zod";

export interface GenerationJobMessage {
  applicationId: string;
  userId: string;
  runId: string;
  jdText: string;
  forceGenerate: boolean;
  confirmedSkills?: string[];
  baseResumeJson?: unknown;
}

export const confirmedSkillsSchema = z.array(z.string().trim().min(1).max(80)).max(20).optional();
const generationJobSchema = z.object({
  applicationId: z.string().min(1),
  userId: z.string().min(1),
  runId: z.string().uuid(),
  jdText: z.string(),
  forceGenerate: z.boolean(),
  confirmedSkills: confirmedSkillsSchema,
  baseResumeJson: z.unknown().optional(),
});

export function parseGenerationJob(value: unknown): GenerationJobMessage {
  return generationJobSchema.parse(value);
}

function getClient(): Client {
  const token = process.env.QSTASH_TOKEN;
  if (!token) throw new Error("QSTASH_TOKEN is not configured");
  const baseUrl = process.env.QSTASH_URL;
  return baseUrl ? new Client({ token, baseUrl }) : new Client({ token });
}

function getWorkerUrl(workerUrl: string): string {
  if (!workerUrl.startsWith("https://")) {
    throw new Error("Worker URL must be an HTTPS URL");
  }
  return workerUrl;
}

/* Publishes one idempotent resume-generation job to QStash.
 * workerUrl is the enqueuing deployment's own worker origin, so the job is
 * always delivered to the deployment that enqueued it. */
export async function publishGenerationJob(message: GenerationJobMessage, workerUrl: string): Promise<void> {
  await getClient().publishJSON({
    url: getWorkerUrl(workerUrl),
    body: message,
    retries: 2,
    deduplicationId: `application-generation-${message.runId}`,
  });
}
