import "server-only";

import { createHash } from "node:crypto";
import type { ExecutiveAgentConfig } from "@/modules/executive-agent/config";
import {
  fromOpenAiMessage,
  openAiChatTools,
  toOpenAiMessages,
  type ConversationContent,
} from "@/modules/executive-agent/openai-format";
import { GeminiError as AgentModelError } from "./gemini";

const API = "https://api.openai.com/v1";

function mapStatus(status: number, body: string): AgentModelError {
  const lower = body.toLowerCase();
  if (status === 429) return new AgentModelError("quota", body.slice(0, 240));
  if (status === 401 || status === 403) return new AgentModelError("auth", body.slice(0, 240));
  if (status === 404 || lower.includes("model_not_found") || lower.includes("does not exist")) {
    return new AgentModelError("bad_request", `model_unavailable ${body.slice(0, 220)}`);
  }
  if (status === 400) return new AgentModelError("bad_request", body.slice(0, 300));
  return new AgentModelError("unavailable", `${status} ${body.slice(0, 200)}`);
}

/** OpenAI's quota errors that will not clear by retrying (no credit on the account). */
function isHardQuota(error: AgentModelError): boolean {
  return error.code === "quota" && /insufficient_quota|billing/i.test(error.message);
}

/**
 * One Chat Completions call with the agent's tools. Takes and returns the provider-neutral
 * conversation shape. Falls back to the next model when one is overloaded, rate limited
 * or not available to this key.
 */
export async function openaiGenerate(
  config: ExecutiveAgentConfig,
  input: {
    systemInstruction: string;
    contents: ConversationContent[];
    withTools?: boolean;
    maxOutputTokens?: number;
  },
): Promise<ConversationContent> {
  if (!config.enabled) throw new AgentModelError("not_configured");
  const base: Record<string, unknown> = {
    messages: toOpenAiMessages(input.systemInstruction, input.contents),
    // Reasoning models spend part of this on thinking, so leave room.
    max_completion_tokens: Math.max(4000, input.maxOutputTokens ?? 0),
  };
  if (input.withTools) {
    base.tools = openAiChatTools();
    base.tool_choice = "auto";
  }

  const models = [...new Set([config.textModel, ...config.fallbackModels])];
  let lastError: AgentModelError | null = null;
  for (let i = 0; i < models.length; i += 1) {
    if (i > 0) await new Promise((r) => setTimeout(r, 300));
    try {
      return await completeOnce(config.apiKey, { ...base, model: models[i] });
    } catch (error) {
      if (!(error instanceof AgentModelError)) throw error;
      lastError = error;
      if (isHardQuota(error)) throw error;
      const retryable = error.code === "quota" || error.code === "unavailable";
      const skippable = error.code === "bad_request" && error.message.includes("model_unavailable");
      if (!retryable && !skippable) throw error;
    }
  }
  throw lastError ?? new AgentModelError("unavailable");
}

async function completeOnce(apiKey: string, body: Record<string, unknown>): Promise<ConversationContent> {
  let res: Response;
  try {
    res = await fetch(`${API}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    throw new AgentModelError("unavailable", error instanceof Error ? error.message : String(error));
  }
  const text = await res.text();
  if (!res.ok) throw mapStatus(res.status, text);
  let json: { choices?: Array<{ message?: Parameters<typeof fromOpenAiMessage>[0] }> };
  try {
    json = JSON.parse(text);
  } catch {
    throw new AgentModelError("unavailable", "invalid_json");
  }
  const message = json.choices?.[0]?.message;
  if (!message) return { role: "model", parts: [{ text: "" }] };
  return fromOpenAiMessage(message);
}

export function hashId(value: string): string {
  return createHash("sha256").update(`master-touch:${value}`).digest("hex").slice(0, 32);
}

/**
 * Short-lived client secret for a browser Realtime (WebRTC) session. The whole session
 * (model, voice, persona, tools, transcription) is fixed here on the server.
 */
export async function createRealtimeSecret(
  config: ExecutiveAgentConfig,
  session: { instructions: string; tools: unknown[] },
  userKey: string,
): Promise<{ token: string; expiresAt: string | null }> {
  if (!config.enabled) throw new AgentModelError("not_configured");
  const body = {
    expires_after: { anchor: "created_at", seconds: 600 },
    session: {
      type: "realtime",
      model: config.liveModel,
      instructions: session.instructions,
      tools: session.tools,
      tool_choice: "auto",
      audio: {
        input: {
          transcription: { model: "gpt-4o-mini-transcribe", language: "ar" },
          turn_detection: { type: "semantic_vad" },
        },
        output: { voice: config.liveVoice ?? "marin" },
      },
    },
  };
  let res: Response;
  try {
    res = await fetch(`${API}/realtime/client_secrets`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
        "OpenAI-Safety-Identifier": hashId(userKey),
      },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw new AgentModelError("unavailable", error instanceof Error ? error.message : String(error));
  }
  const text = await res.text();
  if (!res.ok) throw mapStatus(res.status, text);
  const json = JSON.parse(text) as { value?: string; expires_at?: number; client_secret?: { value?: string } };
  const token = json.value ?? json.client_secret?.value;
  if (!token) throw new AgentModelError("unavailable", "no_client_secret");
  return { token, expiresAt: json.expires_at ? new Date(json.expires_at * 1000).toISOString() : null };
}
