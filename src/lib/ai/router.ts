import { policy, decrypt, invalidate } from "./credentials";
import { llama, models } from "@/lib/openrouter";
import type { Provider } from "./providers";

export class AIError extends Error {
  constructor(
    message = "AI is temporarily unavailable. Please try again shortly.",
    readonly status = 503,
  ) {
    super(message);
  }
}

export interface Connection {
  provider: Provider;
  model: string;
  key: string;
}
export const attemptMs = { jd: 8000, text: 20000, pdf: 20000, generation: 25000 };
interface Prompt {
  system: string;
  user: string;
  max_tokens: number;
  temperature: number;
  pdf?: Buffer;
  fallback?: Partial<Prompt>;
}
const endpoints = {
  google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  groq: "https://api.groq.com/openai/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
};

/* Never propagate provider bodies, headers or transport exceptions to callers. */
export async function complete({ provider, model, key }: Connection, prompt: Prompt, timeout: number) {
  const { system, user, pdf, max_tokens, temperature } = prompt;
  const options = { max_tokens, temperature };
  if (pdf && (provider === "groq" || !model.includes("gemini"))) {
    throw new AIError(
      "Scanned PDFs require a Gemini model. Switch models in AI Providers or upload a text PDF.",
      422,
    );
  }
  const native = pdf && provider === "google";
  const url = native
    ? "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(model) +
      ":generateContent"
    : endpoints[provider];
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (native) headers["x-goog-api-key"] = key;
  else headers.Authorization = "Bearer " + key;
  const body = native
    ? {
        systemInstruction: { parts: [{ text: system }] },
        contents: [
          {
            parts: [
              { text: user },
              { inlineData: { mimeType: "application/pdf", data: pdf.toString("base64") } },
            ],
          },
        ],
        generationConfig: {
          maxOutputTokens: options.max_tokens,
          temperature: options.temperature,
          responseMimeType: "application/json",
        },
      }
    : {
        ...options,
        model,
        response_format: { type: "json_object" },
        ...(provider === "openrouter" && model.includes("gemini") && { reasoning: { effort: "minimal" } }),
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: pdf
              ? [
                  { type: "text", text: user },
                  {
                    type: "file",
                    file: {
                      filename: "resume.pdf",
                      file_data: "data:application/pdf;base64," + pdf.toString("base64"),
                    },
                  },
                ]
              : user,
          },
        ],
        ...(model === llama && { provider: { order: ["Groq"] } }),
        ...(model.includes("gpt-oss") &&
          (provider === "groq" ? { reasoning_effort: "low" } : { reasoning: { effort: "low" } })),
      };
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
      cache: "no-store",
      redirect: "error",
    });
    const data = await res.json().catch(() => null);
    const status = res.ok ? data?.error?.code : res.status;
    if (status) {
      if (
        status === 401 ||
        (provider === "google" &&
          (data?.error?.details?.some?.((d: { reason: string }) => d.reason === "API_KEY_INVALID") ||
            /API key (not valid|expired)/i.test(data?.error?.message ?? "")))
      )
        throw new AIError("Invalid or expired key. Reconnect in AI Providers.", 401);
      if (status === 402)
        throw new AIError("Provider credits exhausted. Add funds or switch providers in Settings.", 402);
      if (status === 429)
        throw new AIError("Provider quota or rate limit reached. Retry later or switch providers.", 429);
      if (status === 403 || status === 404 || status === 400)
        throw new AIError("The provider rejected this request. Check model access in AI Providers.", 422);
      throw new AIError("The AI provider is unavailable. Retry later or switch providers.", 503);
    }
    const choice = data?.choices?.[0];
    const candidate = data?.candidates?.[0];
    const content = native
      ? candidate?.content?.parts?.find((p: { text: string }) => p.text)?.text
      : choice?.message?.content;
    if (
      typeof content !== "string" ||
      !content.trim() ||
      choice?.finish_reason === "length" ||
      candidate?.finishReason === "MAX_TOKENS"
    )
      throw new AIError("The provider returned an empty or truncated response. Retry or switch models.", 422);
    return { content: String(content), usage: data.usage };
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      throw new AIError("The AI provider timed out. Retry or choose a faster model.", 504);
    throw error instanceof AIError
      ? error
      : new AIError("Could not reach the AI provider. Please retry.", 502);
  }
}

/* Validate within each attempt. Only a balance failure may switch billing source. */
export async function runAI<T>(
  task: keyof ReturnType<typeof models>,
  prompt: Prompt,
  validate: (raw: string, retryAvailable: boolean) => T,
  userId?: string,
  exhausted = false,
) {
  const google = process.env.AI_PROVIDER === "gemini";
  const platform: Connection = {
    provider: google ? "google" : "openrouter",
    key: (google ? process.env.GEMINI_API_KEY : process.env.OPENROUTER_API_KEY) ?? "",
    model: "",
  };
  const choices = models()[task];
  const timeout = attemptMs[task];
  const deadline = Date.now() + timeout * 2;
  const { personalOnly } = await policy(userId, false);
  const personalCall = async () => {
    const { active } = await policy(userId);
    if (!active)
      throw new AIError("Connect or select an AI provider in Settings and authorize personal usage.", 402);
    const connection = { ...active, key: decrypt(active) };
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await complete(
          connection,
          prompt,
          Math.max(1, Math.min(timeout, deadline - Date.now())),
        );
        return { result: validate(response.content, false), personal: true };
      } catch (error) {
        const failure =
          error instanceof AIError
            ? error
            : new AIError("Incomplete provider response. Retry or change models.", 422);
        if (failure.status === 401) await invalidate(active);
        if (attempt || [401, 402].includes(failure.status) || Date.now() >= deadline) throw failure;
        const current = (await policy(userId)).active;
        if (
          !current ||
          current.provider !== active.provider ||
          current.updatedAt.getTime() !== active.updatedAt.getTime()
        )
          throw failure;
      }
    }
  };
  if (personalOnly || exhausted) return personalCall();
  if (userId && !platform.key)
    throw new AIError(
      "Hiretivo AI is unavailable. Select Always use my own API key in AI Providers to use your provider.",
      503,
    );
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = Date.now();
    try {
      const response = await complete(
        { ...platform, model: choices[attempt] },
        { ...prompt, ...(attempt ? prompt.fallback : {}) },
        timeout,
      );
      const result = validate(response.content, attempt === 0);
      console.info("[ai]", {
        task,
        attempt,
        ms: Date.now() - started,
        tokens: Number(response.usage?.total_tokens ?? 0),
        cost: Number(response.usage?.cost ?? 0),
      });
      return { result, personal: false };
    } catch (error) {
      const status = error instanceof AIError ? error.status : 502;
      console.warn("[ai]", { task, attempt, status, ms: Date.now() - started });
      if (status === 402 && userId) return personalCall();
    }
  }
  throw new AIError();
}
