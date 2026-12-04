import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import type { ExecutiveAgentConfig } from "@/modules/executive-agent/config";
import { dailyBriefInstruction } from "@/modules/executive-agent/prompt";
import { companyOverview, overdueTasksByPerson } from "./data";
import { modelText } from "./gemini";
import { agentGenerate } from "./llm";

/** Build the daily executive brief text from live data (no tools: one model call). */
export async function buildDailyBrief(
  config: ExecutiveAgentConfig,
  db: SupabaseClient,
  orgId: string,
  companyName: string,
  today: string,
): Promise<string> {
  const [overview, overdueByPerson] = await Promise.all([
    companyOverview(db, orgId, today),
    overdueTasksByPerson(db, orgId),
  ]);
  const data = JSON.stringify({ overview, overdue_tasks_by_person: overdueByPerson });
  const content = await agentGenerate(config, {
    systemInstruction: dailyBriefInstruction(companyName, today),
    contents: [{ role: "user", parts: [{ text: `البيانات (JSON):\n${data}` }] }],
    temperature: 0.3,
    maxOutputTokens: 1500,
  });
  return modelText(content) || "لم يتمكن النموذج من كتابة الملخص اليوم.";
}
