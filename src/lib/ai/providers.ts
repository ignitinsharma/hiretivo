import { z } from "zod";
import { flash, lite, llama, oss } from "@/lib/openrouter";
export const providers = {
  groq: { name: "Groq", link: "https://console.groq.com/keys", models: [oss, "openai/gpt-oss-120b"] },
  google: {
    name: "Google AI Studio",
    link: "https://aistudio.google.com/apikey",
    models: [lite.slice(7), flash.slice(7)],
  },
  openrouter: {
    name: "OpenRouter",
    link: "https://openrouter.ai/settings/keys",
    models: [oss, llama, lite, flash],
  },
};
export type Provider = keyof typeof providers;
export const providerIds = Object.keys(providers) as Provider[];
export const enabled = process.env.NEXT_PUBLIC_AI_PROVIDERS === "true";

export const providerKeySchema = z
  .string()
  .trim()
  .min(10)
  .max(512)
  .regex(/^[!-~]+$/);
