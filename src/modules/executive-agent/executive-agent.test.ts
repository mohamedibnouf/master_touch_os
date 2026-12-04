import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getExecutiveAgentConfig } from "./config";
import { executiveAgentInstruction } from "./prompt";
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
