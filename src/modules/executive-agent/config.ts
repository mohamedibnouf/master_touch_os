/**
 * Executive agent (094) configuration from the server environment.
 * API keys never leave the server; the browser only gets short-lived voice tokens.
 *
 * Provider: OpenAI when OPENAI_API_KEY is set (or AGENT_PROVIDER=openai), otherwise
 * Gemini (GEMINI_API_KEY). AGENT_PROVIDER forces one of them.
 */
export type AgentProvider = "openai" | "gemini";

export type ExecutiveAgentConfig = {
  enabled: boolean;
  provider: AgentProvider;
  apiKey: string;
  textModel: string;
  /** Tried in order when the main model is overloaded, rate limited or not available to the key. */
  fallbackModels: string[];
  liveModel: string;
  liveVoice: string | null;
};

export function getExecutiveAgentConfig(env: Record<string, string | undefined> = process.env): ExecutiveAgentConfig {
  const openaiKey = (env.OPENAI_API_KEY ?? "").trim();
  const geminiKey = (env.GEMINI_API_KEY ?? "").trim();
  const forced = (env.AGENT_PROVIDER ?? "").trim().toLowerCase();
  const provider: AgentProvider =
    forced === "gemini" ? "gemini" : forced === "openai" ? "openai" : openaiKey ? "openai" : "gemini";
  const flag = (env.EXECUTIVE_AGENT_ENABLED ?? "").trim().toLowerCase();
  const off = flag === "false" || flag === "0" || flag === "off";

  if (provider === "openai") {
    return {
      enabled: Boolean(openaiKey) && !off,
      provider,
      apiKey: openaiKey,
      textModel: cleanModel(env.OPENAI_AGENT_MODEL) ?? "gpt-5.4-mini",
      fallbackModels: modelList(env.OPENAI_AGENT_FALLBACK_MODELS ?? "gpt-5-mini,gpt-4.1-mini"),
      liveModel: cleanModel(env.OPENAI_REALTIME_MODEL) ?? "gpt-realtime-2.1-mini",
      liveVoice: cleanModel(env.OPENAI_REALTIME_VOICE) ?? "marin",
    };
  }
  return {
    enabled: Boolean(geminiKey) && !off,
    provider,
    apiKey: geminiKey,
    // Fast model first (the free tier's big models are often overloaded); heavier ones as fallback.
    textModel: cleanModel(env.GEMINI_AGENT_MODEL) ?? "gemini-3.5-flash-lite",
    fallbackModels: modelList(env.GEMINI_AGENT_FALLBACK_MODELS ?? "gemini-flash-lite-latest,gemini-flash-latest"),
    liveModel: cleanModel(env.GEMINI_LIVE_MODEL) ?? "gemini-3.8-live",
    liveVoice: cleanModel(env.GEMINI_LIVE_VOICE),
  };
}

function modelList(value: string): string[] {
  return value
    .split(",")
    .map((m) => cleanModel(m))
    .filter((m): m is string => Boolean(m));
}

function cleanModel(value: string | undefined): string | null {
  const v = (value ?? "").trim().replace(/^models\//, "");
  return /^[a-zA-Z0-9._-]{2,80}$/.test(v) ? v : null;
}
