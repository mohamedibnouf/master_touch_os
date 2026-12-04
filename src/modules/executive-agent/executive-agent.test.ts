import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getExecutiveAgentConfig } from "./config";
import { executiveAgentInstruction } from "./prompt";
import { fromOpenAiMessage, openAiChatTools, openAiRealtimeTools, toOpenAiMessages } from "./openai-format";
import { ACTION_TOOLS, AGENT_TOOLS, CLIENT_TOOLS, isClientTool } from "./tool-defs";

describe("executive agent config", () => {
  it("is off without a key and never exposes models with odd characters", () => {
    expect(getExecutiveAgentConfig({}).enabled).toBe(false);
    const cfg = getExecutiveAgentConfig({ GEMINI_API_KEY: "k", GEMINI_AGENT_MODEL: "models/gemini-3.8-flash" });
    expect(cfg).toMatchObject({ enabled: true, textModel: "gemini-3.8-flash", liveModel: "gemini-3.8-live" });
    expect(getExecutiveAgentConfig({ GEMINI_API_KEY: "k" }).fallbackModels.length).toBeGreaterThan(0);
    expect(getExecutiveAgentConfig({ GEMINI_API_KEY: "k", GEMINI_LIVE_MODEL: "x/../y" }).liveModel).toBe("gemini-3.8-live");
    expect(getExecutiveAgentConfig({ GEMINI_API_KEY: "k", EXECUTIVE_AGENT_ENABLED: "false" }).enabled).toBe(false);
  });
});

describe("executive agent provider", () => {
  it("prefers OpenAI when its key is set and can be forced either way", () => {
    const cfg = getExecutiveAgentConfig({ OPENAI_API_KEY: "o", GEMINI_API_KEY: "g" });
    expect(cfg).toMatchObject({ enabled: true, provider: "openai", apiKey: "o" });
    expect(cfg.fallbackModels.length).toBeGreaterThan(0);
    expect(getExecutiveAgentConfig({ OPENAI_API_KEY: "o", GEMINI_API_KEY: "g", AGENT_PROVIDER: "gemini" }).apiKey).toBe("g");
    expect(getExecutiveAgentConfig({ GEMINI_API_KEY: "g" }).provider).toBe("gemini");
    expect(getExecutiveAgentConfig({ AGENT_PROVIDER: "openai", GEMINI_API_KEY: "g" }).enabled).toBe(false);
    expect(getExecutiveAgentConfig({ OPENAI_API_KEY: "o", OPENAI_AGENT_MODEL: "gpt-x" }).textModel).toBe("gpt-x");
  });

  it("converts tools to JSON Schema for chat and realtime", () => {
    const chat = openAiChatTools();
    expect(chat).toHaveLength(AGENT_TOOLS.length);
    for (const t of chat) {
      expect(t.type).toBe("function");
      expect(t.function.parameters.type).toBe("object");
      expect(JSON.stringify(t.function.parameters)).not.toMatch(/"(OBJECT|STRING|INTEGER|ARRAY)"/);
    }
    expect(openAiRealtimeTools()[0]).toHaveProperty("name");
  });

  it("round-trips a tool turn into Chat Completions messages", () => {
    const reply = fromOpenAiMessage({
      content: null,
      tool_calls: [{ id: "call_1", type: "function", function: { name: "list_projects", arguments: '{"status":"active"}' } }],
    });
    expect(reply.parts[0].functionCall).toEqual({ id: "call_1", name: "list_projects", args: { status: "active" } });
    const msgs = toOpenAiMessages("sys", [
      { role: "user", parts: [{ text: "hi" }] },
      reply,
      { role: "user", parts: [{ functionResponse: { id: "call_1", name: "list_projects", response: { result: [] } } }] },
      { role: "model", parts: [{ text: "done" }] },
    ]);
    expect(msgs.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "assistant"]);
    expect(msgs[3]).toMatchObject({ role: "tool", tool_call_id: "call_1" });
    expect(fromOpenAiMessage({ tool_calls: [{ id: "c", function: { name: "x", arguments: "{bad" } }] }).parts[0].functionCall?.args).toEqual({});
  });
});

describe("executive agent tools", () => {
  it("declares unique tools and every action/client tool exists", () => {
    const names = AGENT_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of [...ACTION_TOOLS, ...CLIENT_TOOLS]) expect(names).toContain(n);
    expect(isClientTool("drive_search")).toBe(true);
    expect(isClientTool("send_team_message")).toBe(false);
  });

  it("server executor handles every non-client tool", () => {
    const src = readFileSync("src/server/executive-agent/tools.ts", "utf8");
    for (const t of AGENT_TOOLS.filter((x) => !isClientTool(x.name))) {
      expect(src).toContain(`case "${t.name}":`);
    }
  });

  it("required parameters are declared properties", () => {
    for (const t of AGENT_TOOLS) {
      for (const r of t.parameters?.required ?? []) expect(Object.keys(t.parameters?.properties ?? {})).toContain(r);
    }
  });
});

describe("executive agent persona", () => {
  it("grounds answers in tools and limits authority", () => {
    const text = executiveAgentInstruction({ companyName: "ماستر تاتش", managerName: "م", todayRiyadh: "2026-12-04", voice: true });
    expect(text).toContain("ماستر تاتش");
    expect(text).toContain("get_company_overview");
    expect(text).toMatch(/لا تملك صلاحية اعتماد مدفوعات/);
  });
});

describe("094 migration", () => {
  const sql = readFileSync("supabase/migrations/094_executive_agent.sql", "utf8");
  it("grants the agent only to the general manager and super admin, non-delegable", () => {
    expect(sql).toMatch(/r\.code in \('super_admin', 'general_manager'\)/);
    expect(sql).toMatch(/'executive_agent\.use'\n  \]::text\[\]/);
    expect(sql).toMatch(/allow_system_role_ddl', 'off'/);
  });
  it("logs actions under RLS and never stores the API key", () => {
    expect(sql).toMatch(/executive_agent_actions enable row level security/);
    expect(sql).toMatch(/actor_profile_id = auth\.uid\(\)/);
    expect(sql).not.toMatch(/api_key|access_token/i);
  });
});
