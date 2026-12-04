import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { getExecutiveAgentConfig } from "@/modules/executive-agent/config";
import { riyadhTodayYmd } from "@/modules/management/riyadh-date";
import { isNotificationsCronAuthorized } from "@/modules/notifications/cron-auth";
import { buildDailyBrief } from "@/server/executive-agent/brief";
import { createNotificationService } from "@/server/services/notification.service";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Daily executive brief (094). Vercel Cron, 04:00 UTC = 07:00 Riyadh. For each organization
 * whose managers hold executive_agent.use: build the brief from live data, store it, and
 * notify those managers (in-app + email as their preferences allow).
 */
export async function GET(req: Request) {
  if (!isNotificationsCronAuthorized(req.headers.get("authorization"))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  const config = getExecutiveAgentConfig();
  if (!config.enabled) return NextResponse.json({ ok: true, skipped: "not_configured" });

  const db = createAdminSupabaseClient();
  const today = riyadhTodayYmd();

  const { data: roleRows } = await db.from("role_permissions").select("role_id").eq("permission_key", "executive_agent.use");
  const roleIds = ((roleRows ?? []) as Array<{ role_id: string }>).map((r) => r.role_id);
  if (roleIds.length === 0) return NextResponse.json({ ok: true, organizations: 0 });

  const { data: holders } = await db
    .from("user_roles")
    .select("organization_id, profile_id")
    .in("role_id", roleIds)
    .eq("scope_type", "organization");
  const byOrg = new Map<string, Set<string>>();
  for (const h of (holders ?? []) as Array<{ organization_id: string; profile_id: string }>) {
    const set = byOrg.get(h.organization_id) ?? new Set<string>();
    set.add(h.profile_id);
    byOrg.set(h.organization_id, set);
  }

  const results: Array<{ organization: string; ok: boolean }> = [];
  for (const [orgId, profileIds] of byOrg) {
    try {
      const { data: existing } = await db
        .from("executive_agent_briefs")
        .select("id")
        .eq("organization_id", orgId)
        .eq("brief_date", today)
        .maybeSingle();
      if (existing) {
        results.push({ organization: orgId, ok: true });
        continue;
      }
      const { data: org } = await db.from("organizations").select("name_ar, name_en").eq("id", orgId).maybeSingle<{
        name_ar: string | null;
        name_en: string | null;
      }>();
      const content = await buildDailyBrief(config, db, orgId, org?.name_ar || org?.name_en || "الشركة", today);
      await db.from("executive_agent_briefs").insert({
        organization_id: orgId,
        brief_date: today,
        content,
        model: config.textModel,
      });
      const { data: members } = await db
        .from("organization_members")
        .select("profile_id")
        .eq("organization_id", orgId)
        .eq("status", "active")
        .in("profile_id", [...profileIds]);
      const service = createNotificationService(db);
      const summary = content.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 600);
      for (const m of (members ?? []) as Array<{ profile_id: string }>) {
        await service.notify({
          organizationId: orgId,
          recipientProfileId: m.profile_id,
          type: "MANAGEMENT_DIGEST",
          title: `الملخص التنفيذي اليومي — ${today}`,
          message: summary,
          titleEn: `Daily executive brief — ${today}`,
          messageEn: summary,
          priority: "normal",
          dedupKey: `executive_brief:${orgId}:${today}:${m.profile_id}`,
          href: "/executive-agent",
        });
      }
      results.push({ organization: orgId, ok: true });
    } catch (error) {
      logger.error("executive brief cron failed", { detail: error instanceof Error ? error.message : String(error) });
      results.push({ organization: orgId, ok: false });
    }
  }
  return NextResponse.json({ ok: true, results });
}

export async function POST(req: Request) {
  return GET(req);
}
