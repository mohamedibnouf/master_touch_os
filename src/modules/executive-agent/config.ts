/**
 * Executive agent (094) configuration from the server environment.
 * The Gemini API key never leaves the server; the browser only gets short-lived
 * single-use Live API tokens.
 */
export type ExecutiveAgentConfig = {
  enabled: boolean;
  apiKey: string;
  textModel: string;
  /** Tried in order when the main model is overloaded (503) or rate limited (429). */
  fallbackModels: string[];
  liveModel: string;
  liveVoice: string | null;
};

export function getExecutiveAgentConfig(env: Record<string, string | undefined> = process.env): ExecutiveAgentConfig {
  const apiKey = (env.GEMINI_API_KEY ?? "").trim();
  const flag = (env.EXECUTIVE_AGENT_ENABLED ?? "").trim().toLowerCase();
  const off = flag === "false" || flag === "0" || flag === "off";
  return {
    enabled: Boolean(apiKey) && !off,
    apiKey,
    // Fast model first (the free tier's big models are often overloaded); heavier ones as fallback.
    textModel: cleanModel(env.GEMINI_AGENT_MODEL) ?? "gemini-3.5-flash-lite",
    fallbackModels: (env.GEMINI_AGENT_FALLBACK_MODELS ?? "gemini-flash-lite-latest,gemini-flash-latest")
      .split(",")
      .map((m) => cleanModel(m))
      .filter((m): m is string => Boolean(m)),
    liveModel: cleanModel(env.GEMINI_LIVE_MODEL) ?? "gemini-3.8-live",
    liveVoice: cleanModel(env.GEMINI_LIVE_VOICE),
  };
}

function cleanModel(value: string | undefined): string | null {
  const v = (value ?? "").trim().replace(/^models\//, "");
  return /^[a-zA-Z0-9._-]{2,80}$/.test(v) ? v : null;
}
