/**
 * Executive agent: OpenAI adapter for the conversation format.
 *
 * The browser keeps the conversation in one provider-neutral shape (the Gemini-style
 * `contents` with functionCall / functionResponse parts, ids always set). These helpers
 * turn it into Chat Completions messages and back, and convert the tool declarations.
 */
import { AGENT_TOOLS, type AgentFunctionDeclaration } from "./tool-defs";

export type ConversationPart = {
  text?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
  thoughtSignature?: string;
  thought?: boolean;
};

export type ConversationContent = { role: "user" | "model"; parts: ConversationPart[] };

export type OpenAiToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

export type OpenAiMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAiToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

type JsonSchema = Record<string, unknown>;

/** Gemini schema (upper-case types) → JSON Schema (lower-case types). */
export function toJsonSchema(schema: AgentFunctionDeclaration["parameters"]): JsonSchema {
  if (!schema) return { type: "object", properties: {} };
  const out: JsonSchema = { type: schema.type.toLowerCase() };
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.enum;
  if (schema.properties) {
    out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toJsonSchema(v)]));
  } else if (schema.type === "OBJECT") {
    out.properties = {};
  }
  if (schema.required?.length) out.required = schema.required;
  if (schema.items) out.items = toJsonSchema(schema.items);
  return out;
}

/** Tools for Chat Completions. */
export function openAiChatTools() {
  return AGENT_TOOLS.map((t) => ({
    type: "function" as const,
    function: { name: t.name, description: t.description, parameters: toJsonSchema(t.parameters) },
  }));
}

/** Tools for the Realtime (voice) session. */
export function openAiRealtimeTools() {
  return AGENT_TOOLS.map((t) => ({
    type: "function" as const,
    name: t.name,
    description: t.description,
    parameters: toJsonSchema(t.parameters),
  }));
}

/**
 * Conversation → Chat Completions messages. The tool loop always answers every call
 * before the next model request, so each assistant tool call has its tool reply.
 * Ids are assigned by position when a stored part has none (older conversations).
 */
export function toOpenAiMessages(system: string, contents: ConversationContent[]): OpenAiMessage[] {
  const messages: OpenAiMessage[] = [{ role: "system", content: system }];
  let callCounter = 0;
  let responseCounter = 0;
  for (const c of contents) {
    const text = c.parts
      .filter((p) => typeof p.text === "string" && !p.thought)
      .map((p) => p.text)
      .join("");
    if (c.role === "model") {
      const calls: OpenAiToolCall[] = [];
      for (const p of c.parts) {
        if (!p.functionCall) continue;
        const id = p.functionCall.id || `call_seq_${callCounter}`;
        callCounter += 1;
        calls.push({
          id,
          type: "function",
          function: { name: p.functionCall.name, arguments: JSON.stringify(p.functionCall.args ?? {}) },
        });
      }
      if (calls.length) messages.push({ role: "assistant", content: text || null, tool_calls: calls });
      else if (text) messages.push({ role: "assistant", content: text });
      continue;
    }
    for (const p of c.parts) {
      if (!p.functionResponse) continue;
      const id = p.functionResponse.id || `call_seq_${responseCounter}`;
      responseCounter += 1;
      messages.push({ role: "tool", tool_call_id: id, content: JSON.stringify(p.functionResponse.response ?? {}) });
    }
    if (text) messages.push({ role: "user", content: text });
  }
  return messages;
}

/** Chat Completions assistant message → conversation content (ids kept). */
export function fromOpenAiMessage(message: {
  content?: string | null;
  tool_calls?: Array<{ id: string; type?: string; function?: { name: string; arguments?: string } }>;
}): ConversationContent {
  const parts: ConversationPart[] = [];
  if (message.content) parts.push({ text: message.content });
  for (const call of message.tool_calls ?? []) {
    if (!call.function?.name) continue;
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(call.function.arguments || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) args = parsed;
    } catch {
      /* malformed arguments: run the tool with none */
    }
    parts.push({ functionCall: { id: call.id, name: call.function.name, args } });
  }
  if (parts.length === 0) parts.push({ text: "" });
  return { role: "model", parts };
}
