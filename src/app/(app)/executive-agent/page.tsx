import { redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { PageHeader } from "@/components/ui/primitives";
import {
  ExecutiveAgentConsole,
  type ActionRow,
  type BriefRow,
} from "@/components/executive-agent/executive-agent-console";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { getI18n } from "@/lib/i18n/server";
import { getExecutiveAgentConfig } from "@/modules/executive-agent/config";
import { getAuthContext } from "@/server/context";
import { hasPermission } from "@/server/policies/authorize";

export const dynamic = "force-dynamic";
// Server actions of this page (agent tool loop, Gemini calls) may take longer than the default.
export const maxDuration = 120;

export default async function ExecutiveAgentPage() {
  const ctx = await getAuthContext();
  if (!ctx) redirect("/login");
  if (!hasPermission(ctx, "executive_agent.use")) redirect("/");

  const { t } = await getI18n();
  const config = getExecutiveAgentConfig();
  const supabase = await createServerSupabaseClient();
  // Before migration 094 these tables are missing; the queries then just return nothing.
  const [briefsRes, actionsRes] = await Promise.all([
    supabase
      .from("executive_agent_briefs")
      .select("brief_date, content")
      .eq("organization_id", ctx.organization.id)
      .order("brief_date", { ascending: false })
      .limit(7),
    supabase
      .from("executive_agent_actions")
      .select("id, tool, status, created_at, args")
      .eq("organization_id", ctx.organization.id)
      .order("created_at", { ascending: false })
      .limit(25),
  ]);

  return (
    <PageContainer data-testid="executive-agent" className="space-y-5">
      <PageHeader title={t.executiveAgent.title} description={t.executiveAgent.subtitle} />
      <ExecutiveAgentConsole
        enabled={config.enabled}
        briefs={(briefsRes.data ?? []) as BriefRow[]}
        actions={(actionsRes.data ?? []) as ActionRow[]}
      />
    </PageContainer>
  );
}
