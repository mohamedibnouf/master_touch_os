"use server";

import "server-only";

import { revalidatePath } from "next/cache";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { getExecutiveAgentConfig } from "@/modules/executive-agent/config";
import { executiveAgentInstruction } from "@/modules/executive-agent/prompt";
import { geminiTools, isActionTool, isClientTool } from "@/modules/executive-agent/tool-defs";
import { openAiRealtimeTools } from "@/modules/executive-agent/openai-format";
import { riyadhTodayYmd } from "@/modules/management/riyadh-date";
import { getAuthContext } from "@/server/context";
import { hasPermission } from "@/server/policies/authorize";
import { buildDailyBrief } from "@/server/executive-agent/brief";
import { createLiveToken, GeminiError, modelText, type GeminiContent, type GeminiPart } from "@/server/executive-agent/gemini";
import { agentGenerate } from "@/server/executive-agent/llm";
import { createRealtimeSecret } from "@/server/executive-agent/openai";
import { executeAgentTool, type AgentToolContext } from "@/server/executive-agent/tools";

export type AgentErrorCode = "forbidden" | "not_configured" | "quota" | "auth" | "bad_request" | "unavailable";

export type AgentChatResult =
  | {
      ok: true;
      contents: GeminiContent[];
      reply: string | null;
      pendingClientCalls: Array<{ id?: string; name: string; args: Record<string, unknown> }>;
      /** Responses of server tools from the same turn; send back together with the client ones. */
      serverResponses: GeminiPart[];
      actions: Array<{ tool: string; ok: boolean }>;
    }
  | { ok: false; error: AgentErrorCode; detail?: string };

async function agentSession(channel: "voice" | "chat") {
  const ctx = await getAuthContext();
  if (!ctx || !hasPermission(ctx, "executive_agent.use")) return null;
  const config = getExecutiveAgentConfig();
  const db = await createServerSupabaseClient();
  const today = riyadhTodayYmd();
  const managerName = ctx.profile.full_name_ar || ctx.profile.full_name_en || "المدير العام";
  const tool: AgentToolContext = {
    db,
    orgId: ctx.organization.id,
    actorProfileId: ctx.userId,
    actorName: managerName,
    today,
    channel,
  };
  const companyName = ctx.organization.name_ar || ctx.organization.name_en || "الشركة";
  return { ctx, config, db, today, managerName, companyName, tool };
}

function errorCode(error: unknown): AgentErrorCode {
  if (error instanceof GeminiError) return error.code;
  return "unavailable";
}

/** Short, key-free reason shown to the general manager (helps set the agent up). */
function errorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, "[key]")
    .replace(/\b(sk|ek)-[0-9A-Za-z_-]{8,}/g, "[key]")
    .slice(0, 240);
}

const MAX_CONTENTS = 60;
const MAX_TOOL_ROUNDS = 6;

function sanitizeContents(input: unknown): GeminiContent[] | null {
  if (!Array.isArray(input)) return null;
  const out: GeminiContent[] = [];
  for (const raw of input.slice(-MAX_CONTENTS)) {
    if (!raw || typeof raw !== "object") return null;
    const role = (raw as { role?: unknown }).role;
    const parts = (raw as { parts?: unknown }).parts;
    if ((role !== "user" && role !== "model") || !Array.isArray(parts)) return null;
    out.push({ role, parts: parts.slice(0, 40) as GeminiPart[] });
  }
  // The model expects the conversation to start with the user.
  while (out.length && out[0].role !== "user") out.shift();
  return out;
}

/**
 * One chat turn. The browser keeps the conversation (including the model's function calls
 * and thought signatures) and sends it back each turn. Server tools run here; Drive tools
 * are returned as `pendingClientCalls` for the browser to run with the manager's own
 * Google sign-in, after which it calls again with the function responses appended.
 */
export async function executiveAgentChat(rawContents: unknown): Promise<AgentChatResult> {
  const s = await agentSession("chat");
  if (!s) return { ok: false, error: "forbidden" };
  if (!s.config.enabled) return { ok: false, error: "not_configured" };
  const contents = sanitizeContents(rawContents);
  if (!contents || contents.length === 0) return { ok: false, error: "bad_request" };
  const serialized = JSON.stringify(contents);
  if (serialized.length > 600_000) return { ok: false, error: "bad_request" };

  const system = executiveAgentInstruction({
    companyName: s.companyName,
    managerName: s.managerName,
    todayRiyadh: s.today,
    voice: false,
  });
  const actions: Array<{ tool: string; ok: boolean }> = [];

  try {
    for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
      const reply = await agentGenerate(s.config, { systemInstruction: system, contents, withTools: true });
      contents.push(reply);
      const calls = reply.parts.filter((p) => p.functionCall).map((p) => p.functionCall!);
      if (calls.length === 0) {
        if (actions.length) revalidatePath("/executive-agent");
        return { ok: true, contents, reply: modelText(reply), pendingClientCalls: [], serverResponses: [], actions };
      }
      const clientCalls = calls.filter((c) => isClientTool(c.name));
      if (clientCalls.length > 0) {
        // Run the server calls of this turn first, then hand the rest to the browser.
        const responses: GeminiPart[] = [];
        for (const call of calls.filter((c) => !isClientTool(c.name))) {
          const result = await executeAgentTool(s.tool, call.name, call.args ?? {});
          if (isActionTool(call.name)) actions.push({ tool: call.name, ok: Boolean((result as { ok?: boolean })?.ok) });
          responses.push({ functionResponse: { id: call.id, name: call.name, response: { result } } });
        }
        return {
          ok: true,
          contents,
          reply: null,
          pendingClientCalls: clientCalls.map((c) => ({ id: c.id, name: c.name, args: c.args ?? {} })),
          serverResponses: responses,
          actions,
        };
      }
      const responses: GeminiPart[] = [];
      for (const call of calls) {
        const result = await executeAgentTool(s.tool, call.name, call.args ?? {});
        if (isActionTool(call.name)) actions.push({ tool: call.name, ok: Boolean((result as { ok?: boolean })?.ok) });
        responses.push({ functionResponse: { id: call.id, name: call.name, response: { result } } });
      }
      contents.push({ role: "user", parts: responses });
    }
    return {
      ok: true,
      contents,
      reply: "توقفت بعد عدة خطوات. أعد صياغة الطلب بشكل أدق.",
      pendingClientCalls: [],
      serverResponses: [],
      actions,
    };
  } catch (error) {
    logger.warn("executive agent chat failed", { detail: error instanceof Error ? error.message : String(error) });
    return { ok: false, error: errorCode(error), detail: errorDetail(error) };
  }
}

export type VoiceSessionResult =
  | { ok: true; provider: "openai"; token: string; model: string }
  | { ok: true; provider: "gemini"; token: string; model: string; setup: Record<string, unknown> }
  | { ok: false; error: AgentErrorCode; detail?: string };

/**
 * Start a voice session. OpenAI: a short-lived Realtime client secret with the persona and
 * tools fixed on the server. Gemini: a single-use Live API token + the setup message.
 */
export async function startExecutiveVoiceSession(): Promise<VoiceSessionResult> {
  const s = await agentSession("voice");
  if (!s) return { ok: false, error: "forbidden" };
  if (!s.config.enabled) return { ok: false, error: "not_configured" };
  const instructions = executiveAgentInstruction({
    companyName: s.companyName,
    managerName: s.managerName,
    todayRiyadh: s.today,
    voice: true,
  });
  try {
    if (s.config.provider === "openai") {
      const { token } = await createRealtimeSecret(s.config, { instructions, tools: openAiRealtimeTools() }, s.ctx.userId);
      return { ok: true, provider: "openai", token, model: s.config.liveModel };
    }
    const { token } = await createLiveToken(s.config);
    const generationConfig: Record<string, unknown> = { responseModalities: ["AUDIO"] };
    if (s.config.liveVoice) {
      generationConfig.speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: s.config.liveVoice } } };
    }
    return {
      ok: true,
      provider: "gemini",
      token,
      model: s.config.liveModel,
      setup: {
        model: `models/${s.config.liveModel}`,
        generationConfig,
        systemInstruction: { parts: [{ text: instructions }] },
        tools: geminiTools(),
        inputAudioTranscription: {},
        outputAudioTranscription: {},
      },
    };
  } catch (error) {
    logger.warn("executive voice token failed", { detail: error instanceof Error ? error.message : String(error) });
    return { ok: false, error: errorCode(error), detail: errorDetail(error) };
  }
}

/** Server tool for the voice session (the browser relays the model's tool calls). */
export async function runExecutiveVoiceTool(name: string, args: unknown): Promise<{ ok: boolean; result: unknown }> {
  const s = await agentSession("voice");
  if (!s) return { ok: false, result: { ok: false, error: "forbidden" } };
  if (typeof name !== "string" || name.length > 80) return { ok: false, result: { ok: false, error: "bad_request" } };
  const safeArgs = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const result = await executeAgentTool(s.tool, name, safeArgs);
  if (isActionTool(name)) revalidatePath("/executive-agent");
  return { ok: true, result };
}

/** Generate (or regenerate) today's executive brief now. */
export async function generateExecutiveBriefNow(): Promise<{ ok: boolean; error?: AgentErrorCode; detail?: string }> {
  const s = await agentSession("chat");
  if (!s) return { ok: false, error: "forbidden" };
  if (!s.config.enabled) return { ok: false, error: "not_configured" };
  try {
    const content = await buildDailyBrief(s.config, s.db, s.tool.orgId, s.companyName, s.today);
    const { error } = await s.db.from("executive_agent_briefs").upsert(
      {
        organization_id: s.tool.orgId,
        brief_date: s.today,
        content,
        model: s.config.textModel,
        created_by: s.ctx.userId,
      },
      { onConflict: "organization_id,brief_date" },
    );
    if (error) {
      logger.warn("executive brief save failed", { detail: error.message });
      return { ok: false, error: "unavailable" };
    }
    revalidatePath("/executive-agent");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorCode(error), detail: errorDetail(error) };
  }
}
