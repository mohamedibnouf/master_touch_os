import "server-only";

import type { ExecutiveAgentConfig } from "@/modules/executive-agent/config";

const API = "https://generativelanguage.googleapis.com";

export type GeminiPart = {
  text?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  /** Gemini 3 returns thought signatures that must be sent back unchanged. */
  thoughtSignature?: string;
  thought?: boolean;
};

export type GeminiContent = { role: "user" | "model"; parts: GeminiPart[] };

export class GeminiError extends Error {
  constructor(
    public code: "not_configured" | "quota" | "auth" | "bad_request" | "unavailable",
    detail?: string,
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

function mapStatus(status: number, body: string): GeminiError {
  if (status === 429) return new GeminiError("quota", body.slice(0, 200));
  if (status === 401 || status === 403) return new GeminiError("auth", body.slice(0, 200));
  if (status === 400 || status === 404) return new GeminiError("bad_request", body.slice(0, 300));
  return new GeminiError("unavailable", `${status} ${body.slice(0, 200)}`);
}

/** One generateContent call. Returns the model's content (all parts kept as returned). */
export async function geminiGenerate(
  config: ExecutiveAgentConfig,
  input: {
    systemInstruction: string;
    contents: GeminiContent[];
    tools?: unknown[];
    temperature?: number;
    maxOutputTokens?: number;
  },
): Promise<GeminiContent> {
  if (!config.enabled) throw new GeminiError("not_configured");
  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: input.systemInstruction }] },
    contents: input.contents,
    generationConfig: {
      temperature: input.temperature ?? 0.4,
      maxOutputTokens: input.maxOutputTokens ?? 2048,
    },
  };
  if (input.tools) body.tools = input.tools;

  // Overloaded (503) or rate-limited (429): wait briefly, retry, then fall back to lighter
  // models. Any other error is final.
  const models = [config.textModel, config.textModel, ...config.fallbackModels.filter((m) => m !== config.textModel)];
  let lastError: GeminiError | null = null;
  for (let i = 0; i < models.length; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, i === 1 ? 1500 : 500));
    try {
      return await generateOnce(config.apiKey, models[i], body);
    } catch (error) {
      if (!(error instanceof GeminiError)) throw error;
      lastError = error;
      const retryable = error.code === "quota" || (error.code === "unavailable" && /^unavailable: 5\d\d/.test(error.message));
      // A fallback model that does not exist for this key (404) is skipped too.
      const skippable = i >= 2 && error.code === "bad_request";
      if (!retryable && !skippable) throw error;
    }
  }
  throw lastError ?? new GeminiError("unavailable");
}

async function generateOnce(apiKey: string, model: string, body: Record<string, unknown>): Promise<GeminiContent> {
  const url = `${API}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    throw new GeminiError("unavailable", error instanceof Error ? error.message : String(error));
  }
  const text = await res.text();
  if (!res.ok) throw mapStatus(res.status, text);
  let json: { candidates?: Array<{ content?: GeminiContent; finishReason?: string }> };
  try {
    json = JSON.parse(text);
  } catch {
    throw new GeminiError("unavailable", "invalid_json");
  }
  const content = json.candidates?.[0]?.content;
  if (!content?.parts?.length) {
    return { role: "model", parts: [{ text: "" }] };
  }
  return { role: "model", parts: content.parts };
}

/**
 * Single-use Live API token for the browser (30 min, must start within 2 min), locked to
 * the configured model. The API key itself never reaches the browser.
 */
export async function createLiveToken(config: ExecutiveAgentConfig): Promise<{ token: string; expiresAt: string }> {
  if (!config.enabled) throw new GeminiError("not_configured");
  const now = Date.now();
  const expireTime = new Date(now + 30 * 60_000).toISOString();
  const newSessionExpireTime = new Date(now + 2 * 60_000).toISOString();
  const payload = JSON.stringify({
    uses: 1,
    expireTime,
    newSessionExpireTime,
    liveConnectConstraints: { model: `models/${config.liveModel}` },
  });

  let lastError: GeminiError | null = null;
  // v1beta per current docs; v1alpha kept as a fallback for older deployments.
  for (const version of ["v1beta", "v1alpha"]) {
    let res: Response;
    try {
      res = await fetch(`${API}/${version}/auth_tokens`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": config.apiKey },
        body: payload,
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      lastError = new GeminiError("unavailable", error instanceof Error ? error.message : String(error));
      continue;
    }
    const text = await res.text();
    if (res.ok) {
      const json = JSON.parse(text) as { name?: string };
      if (json.name) return { token: json.name, expiresAt: expireTime };
      lastError = new GeminiError("unavailable", "no_token");
      continue;
    }
    lastError = mapStatus(res.status, text);
    if (res.status !== 404) break;
  }
  throw lastError ?? new GeminiError("unavailable");
}

export function modelText(content: GeminiContent): string {
  return content.parts
    .filter((p) => typeof p.text === "string" && !p.thought)
    .map((p) => p.text)
    .join("")
    .trim();
}
