export const oss = "openai/gpt-oss-20b";
export const lite = "google/gemini-3.1-flash-lite";
export const llama = "meta-llama/llama-3.1-8b-instruct";
export const flash = "google/gemini-3.5-flash";

/* Ignore stale deployment overrides for the retired model. */
function configured(value: string | undefined, fallback: string) {
  return value?.trim() && !/gemini-2\.5-flash/i.test(value) ? value.trim() : fallback;
}

/* Resolve platform models per operation, including direct Google deployments. */
export function models() {
  const google = process.env.AI_PROVIDER === "gemini";
  const pair = (primary: string, fallback: string) =>
    google
      ? [
          primary.includes("/") && !primary.startsWith("google/") ? lite : primary,
          fallback.includes("/") && !fallback.startsWith("google/") ? flash : fallback,
        ].map((m) => m.replace(/^google\//, ""))
      : [primary, fallback];
  return {
    jd: pair(configured(process.env.JD_PARSE_MODEL, llama), configured(process.env.JD_FALLBACK_MODEL, oss)),
    text: pair(configured(process.env.AI_LITE_MODEL, oss), configured(process.env.TEXT_FALLBACK_MODEL, lite)),
    pdf: pair(
      configured(process.env.RESUME_PARSE_MODEL, lite),
      configured(process.env.PDF_FALLBACK_MODEL, flash),
    ),
    generation: pair(
      configured(process.env.RESUME_MODEL, "openai/gpt-5.6-luna"),
      configured(process.env.GENERATION_FALLBACK_MODEL, oss),
    ),
  };
}
