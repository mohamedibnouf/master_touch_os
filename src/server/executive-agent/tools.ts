import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { createNotificationService } from "@/server/services/notification.service";
import { createTaskAction } from "@/server/use-cases/tasks";
import { isClientTool } from "@/modules/executive-agent/tool-defs";
import {
  companyOverview,
  financeOverview,
  findPeople,
  findProject,
  listProjects,
  listTasks,
  projectDetail,
  teamStatus,
} from "./data";

export type AgentToolContext = {
  db: SupabaseClient;
  orgId: string;
  actorProfileId: string;
  actorName: string;
  today: string;
  channel: "voice" | "chat";
};

type Args = Record<string, unknown>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(v: unknown, max = 500): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function ids(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return [...new Set(v.filter((x): x is string => typeof x === "string" && UUID_RE.test(x)))].slice(0, 25);
}

async function logAction(ctx: AgentToolContext, tool: string, args: Args, result: unknown, ok: boolean) {
  const { error } = await ctx.db.from("executive_agent_actions").insert({
    organization_id: ctx.orgId,
    actor_profile_id: ctx.actorProfileId,
    channel: ctx.channel,
    tool,
    args,
    result: (result ?? {}) as object,
    status: ok ? "done" : "failed",
  });
  if (error) logger.warn("executive_agent action log failed", { detail: error.message });
}

/** Recipients must be active members of the same organization. */
async function activeMembers(ctx: AgentToolContext, profileIds: string[]): Promise<string[]> {
  if (profileIds.length === 0) return [];
  const { data } = await ctx.db
    .from("organization_members")
    .select("profile_id")
    .eq("organization_id", ctx.orgId)
    .eq("status", "active")
    .in("profile_id", profileIds);
  return ((data ?? []) as Array<{ profile_id: string }>).map((m) => m.profile_id);
}

async function sendTeamMessage(ctx: AgentToolContext, args: Args) {
  const requested = ids(args.profile_ids);
  const title = str(args.title, 140);
  const message = str(args.message, 1500);
  if (requested.length === 0 || !title || !message) {
    return { ok: false, error: "profile_ids, title and message are required (use find_people first)." };
  }
  const recipients = await activeMembers(ctx, requested);
  if (recipients.length === 0) return { ok: false, error: "None of these people are active members." };
  const priority = ["normal", "high", "urgent"].includes(str(args.priority)) ? (str(args.priority) as "normal" | "high" | "urgent") : "normal";
  let href: string | null = null;
  let projectId: string | null = null;
  if (str(args.project_query)) {
    const p = await findProject(ctx.db, ctx.orgId, str(args.project_query));
    if (p) {
      projectId = p.id;
      href = `/projects/${p.id}`;
    }
  }
  const service = createNotificationService(ctx.db);
  const sent: string[] = [];
  const stamp = Date.now();
  for (const profileId of recipients) {
    const id = await service.notify({
      organizationId: ctx.orgId,
      recipientProfileId: profileId,
      type: "WORK_ASSIGNED",
      title,
      message: `${message}\n\n— المدير التنفيذي (نيابة عن ${ctx.actorName})`,
      entityType: projectId ? "project" : null,
      entityId: projectId,
      priority,
      dedupKey: `executive_agent:${stamp}:${profileId}`,
      href,
    });
    if (id) sent.push(profileId);
  }
  return { ok: sent.length > 0, sent_to: sent.length, skipped: recipients.length - sent.length };
}

async function createTask(ctx: AgentToolContext, args: Args) {
  const title = str(args.title, 200);
  if (!title) return { ok: false, error: "title is required" };
  let listId: string | null = null;
  let projectName: string | null = null;
  if (str(args.project_query)) {
    const p = await findProject(ctx.db, ctx.orgId, str(args.project_query));
    if (!p) return { ok: false, error: "Project not found." };
    const { data, error } = await ctx.db.rpc("ensure_project_task_list", { p_project_id: p.id });
    if (error || !data) return { ok: false, error: "Could not open the project's task list." };
    listId = String(data);
    projectName = p.name_ar;
  } else {
    const { data, error } = await ctx.db.rpc("ensure_executive_task_list", { p_organization_id: ctx.orgId });
    if (error || !data) return { ok: false, error: "Could not open the executive task list." };
    listId = String(data);
  }
  const assignees = await activeMembers(ctx, ids(args.assignee_profile_ids));
  const form = new FormData();
  form.set("title", title);
  form.set("listId", listId);
  const description = str(args.description, 4000);
  if (description) form.set("description", description);
  const due = str(args.due_date, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(due)) form.set("dueDate", due);
  const priority = str(args.priority);
  if (["low", "normal", "high", "urgent"].includes(priority)) form.set("priority", priority);
  if (assignees.length) form.set("assigneeIds", assignees.join(","));
  const res = await createTaskAction(null, form);
  if (!res?.ok) {
    return { ok: false, error: res?.message ?? "Task was not created." };
  }
  return { ok: true, title, project: projectName, assignees: assignees.length, due: due || null };
}

/**
 * Run one tool on the server. Client tools (Drive) are refused here: the browser runs them
 * with the manager's own Google sign-in. Action tools are logged in executive_agent_actions.
 */
export async function executeAgentTool(ctx: AgentToolContext, name: string, args: Args): Promise<unknown> {
  if (isClientTool(name)) return { ok: false, error: "client_tool" };
  try {
    switch (name) {
      case "get_company_overview":
        return await companyOverview(ctx.db, ctx.orgId, ctx.today);
      case "list_projects":
        return { projects: await listProjects(ctx.db, ctx.orgId, ctx.today, str(args.status) || "active") };
      case "get_project":
        return await projectDetail(ctx.db, ctx.orgId, ctx.today, str(args.query, 80));
      case "get_team_status":
        return await teamStatus(ctx.db, ctx.orgId, ctx.today);
      case "list_tasks":
        return await listTasks(ctx.db, ctx.orgId, ctx.today, str(args.scope) || "overdue", str(args.person, 60) || undefined);
      case "get_finance_overview": {
        const { _exposureByProject, ...rest } = await financeOverview(ctx.db, ctx.orgId, ctx.today);
        void _exposureByProject;
        return rest;
      }
      case "find_people":
        return { people: await findPeople(ctx.db, ctx.orgId, str(args.query, 60)) };
      case "send_team_message": {
        const result = await sendTeamMessage(ctx, args);
        await logAction(ctx, name, args, result, Boolean(result.ok));
        return result;
      }
      case "create_task": {
        const result = await createTask(ctx, args);
        await logAction(ctx, name, args, result, Boolean(result.ok));
        return result;
      }
      default:
        return { ok: false, error: `unknown tool ${name}` };
    }
  } catch (error) {
    logger.error("executive_agent tool failed", { tool: name, detail: error instanceof Error ? error.message : String(error) });
    return { ok: false, error: "tool_failed" };
  }
}
