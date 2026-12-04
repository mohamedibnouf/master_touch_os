import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Read-side of the executive agent (094). Every function takes a Supabase client and the
 * organization id, so the same code serves the manager's session (RLS applies) and the
 * daily-brief cron (service role). Results are compact JSON for the model: names, numbers,
 * dates — no ids except where the agent needs them for an action.
 */

type Db = SupabaseClient;

const OPEN_STAGE = ["not_started", "in_progress", "blocked"];
const OPEN_TASK = ["todo", "in_progress", "review"];
const OPEN_CLIENT_INVOICE = ["issued", "partially_paid", "overdue"];
const OPEN_SUPPLIER_INVOICE = ["received", "under_review", "matched", "discrepancy", "approved_for_payment", "partially_paid"];

type ProjectRow = {
  id: string;
  project_code: string;
  name_ar: string;
  status: string;
  progress_percentage: number | null;
  risk_level: string | null;
  planned_end_date: string | null;
  contract_value: number | null;
  project_manager_id: string | null;
  drive_folder_id?: string | null;
  drive_folder_name?: string | null;
};

const PROJECT_COLS =
  "id, project_code, name_ar, status, progress_percentage, risk_level, planned_end_date, contract_value, project_manager_id";

function num(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

function round(n: number): number {
  return Math.round(n);
}

function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / 86_400_000);
}

function monthStart(today: string): string {
  return `${today.slice(0, 7)}-01`;
}

function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function profileNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const { data } = await db.from("profiles").select("id, full_name_ar, full_name_en").in("id", unique.slice(0, 500));
  return new Map(
    ((data ?? []) as Array<{ id: string; full_name_ar: string | null; full_name_en: string | null }>).map((p) => [
      p.id,
      p.full_name_ar || p.full_name_en || "—",
    ]),
  );
}

async function loadProjects(db: Db, orgId: string): Promise<ProjectRow[]> {
  const { data } = await db
    .from("projects")
    .select(PROJECT_COLS)
    .eq("organization_id", orgId)
    .is("archived_at", null)
    .limit(1000);
  return (data ?? []) as ProjectRow[];
}

/* ------------------------------------------------------------------ finance */

export async function financeOverview(db: Db, orgId: string, today: string) {
  const [ci, cp, si, sp] = await Promise.all([
    db
      .from("client_invoices")
      .select("id, project_id, total, due_date, status")
      .eq("organization_id", orgId)
      .in("status", OPEN_CLIENT_INVOICE)
      .limit(3000),
    db.from("client_payments").select("client_invoice_id, project_id, amount, received_date").eq("organization_id", orgId).limit(5000),
    db
      .from("supplier_invoices")
      .select("id, project_id, total, due_date, status")
      .eq("organization_id", orgId)
      .in("status", OPEN_SUPPLIER_INVOICE)
      .limit(3000),
    db.from("supplier_payments").select("supplier_invoice_id, project_id, amount, payment_date").eq("organization_id", orgId).limit(5000),
  ]);

  const clientPaid = new Map<string, number>();
  for (const p of (cp.data ?? []) as Array<{ client_invoice_id: string | null; amount: number }>) {
    if (p.client_invoice_id) clientPaid.set(p.client_invoice_id, (clientPaid.get(p.client_invoice_id) ?? 0) + num(p.amount));
  }
  const supplierPaid = new Map<string, number>();
  for (const p of (sp.data ?? []) as Array<{ supplier_invoice_id: string | null; amount: number }>) {
    if (p.supplier_invoice_id) supplierPaid.set(p.supplier_invoice_id, (supplierPaid.get(p.supplier_invoice_id) ?? 0) + num(p.amount));
  }

  let receivable = 0;
  let receivableOverdue = 0;
  let overdueClientInvoices = 0;
  const exposure = new Map<string, number>();
  for (const inv of (ci.data ?? []) as Array<{ id: string; project_id: string | null; total: number; due_date: string | null }>) {
    const open = Math.max(0, num(inv.total) - (clientPaid.get(inv.id) ?? 0));
    receivable += open;
    if (inv.due_date && inv.due_date < today && open > 0) {
      receivableOverdue += open;
      overdueClientInvoices += 1;
    }
    if (inv.project_id) exposure.set(inv.project_id, (exposure.get(inv.project_id) ?? 0) + open);
  }

  let payable = 0;
  let payableOverdue = 0;
  let payableNext7 = 0;
  const next7 = addDays(today, 7);
  for (const inv of (si.data ?? []) as Array<{ id: string; total: number; due_date: string | null }>) {
    const open = Math.max(0, num(inv.total) - (supplierPaid.get(inv.id) ?? 0));
    payable += open;
    if (inv.due_date && inv.due_date < today) payableOverdue += open;
    else if (inv.due_date && inv.due_date <= next7) payableNext7 += open;
  }

  const ms = monthStart(today);
  const collectedThisMonth = ((cp.data ?? []) as Array<{ amount: number; received_date: string | null }>)
    .filter((p) => (p.received_date ?? "") >= ms)
    .reduce((s, p) => s + num(p.amount), 0);
  const paidThisMonth = ((sp.data ?? []) as Array<{ amount: number; payment_date: string | null }>)
    .filter((p) => (p.payment_date ?? "") >= ms)
    .reduce((s, p) => s + num(p.amount), 0);

  return {
    currency: "SAR",
    receivable_open: round(receivable),
    receivable_overdue: round(receivableOverdue),
    overdue_client_invoices: overdueClientInvoices,
    payable_open: round(payable),
    payable_overdue: round(payableOverdue),
    payable_due_next_7_days: round(payableNext7),
    collected_this_month: round(collectedThisMonth),
    paid_to_suppliers_this_month: round(paidThisMonth),
    _exposureByProject: exposure,
  };
}

/* ----------------------------------------------------------------- overview */

export async function companyOverview(db: Db, orgId: string, today: string) {
  const nowIso = new Date().toISOString();
  const weekEnd = `${addDays(today, 7)}T23:59:59Z`;
  const [projects, stages, overdueTasks, weekTasks, approvals, attendance, leave, finance] = await Promise.all([
    loadProjects(db, orgId),
    db
      .from("project_stages")
      .select("project_id, name_ar, status, planned_end, overdue_at")
      .eq("organization_id", orgId)
      .in("status", OPEN_STAGE)
      .limit(3000),
    db
      .from("tasks")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .in("status", OPEN_TASK)
      .lt("due_at", nowIso),
    db
      .from("tasks")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .in("status", OPEN_TASK)
      .gte("due_at", nowIso)
      .lte("due_at", weekEnd),
    db
      .from("approval_requests")
      .select("title, due_at, overdue_at, created_at")
      .eq("organization_id", orgId)
      .in("status", ["pending", "in_progress"])
      .order("created_at", { ascending: true })
      .limit(200),
    db.from("attendance_records").select("employee_id, attendance_status").eq("organization_id", orgId).eq("attendance_date", today).limit(3000),
    db
      .from("leave_requests")
      .select("employee_id", { count: "exact", head: true })
      .eq("organization_id", orgId)
      .eq("status", "approved")
      .lte("start_date", today)
      .gte("end_date", today),
    financeOverview(db, orgId, today),
  ]);

  const byId = new Map(projects.map((p) => [p.id, p]));
  const active = projects.filter((p) => p.status === "active");
  const delayed = active
    .filter((p) => p.planned_end_date && p.planned_end_date < today)
    .map((p) => ({
      code: p.project_code,
      name: p.name_ar,
      planned_end: p.planned_end_date,
      days_late: daysBetween(p.planned_end_date as string, today),
      progress: num(p.progress_percentage),
    }))
    .sort((a, b) => b.days_late - a.days_late)
    .slice(0, 10);
  const highRisk = active
    .filter((p) => p.risk_level === "high" || p.risk_level === "critical")
    .map((p) => ({ code: p.project_code, name: p.name_ar, risk: p.risk_level }));

  const stageRows = (stages.data ?? []) as Array<{
    project_id: string;
    name_ar: string;
    status: string;
    planned_end: string | null;
    overdue_at: string | null;
  }>;
  const overdueStages = stageRows.filter(
    (s) => (s.overdue_at && s.overdue_at < nowIso) || (s.planned_end && s.planned_end < today),
  );
  const blockedStages = stageRows.filter((s) => s.status === "blocked");

  const attendanceByEmployee = new Map<string, Set<string>>();
  for (const r of (attendance.data ?? []) as Array<{ employee_id: string; attendance_status: string }>) {
    const set = attendanceByEmployee.get(r.employee_id) ?? new Set<string>();
    set.add(r.attendance_status);
    attendanceByEmployee.set(r.employee_id, set);
  }
  let present = 0;
  let late = 0;
  let absent = 0;
  for (const set of attendanceByEmployee.values()) {
    if (set.has("present") || set.has("late") || set.has("partial") || set.has("missing_checkout")) present += 1;
    if (set.has("late")) late += 1;
    if (set.has("absent") && !(set.has("present") || set.has("late"))) absent += 1;
  }

  const approvalRows = (approvals.data ?? []) as Array<{ title: string; overdue_at: string | null; created_at: string }>;
  const { _exposureByProject, ...financeOut } = finance;
  const topExposure = [..._exposureByProject.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, amount]) => ({ project: byId.get(id)?.name_ar ?? "—", code: byId.get(id)?.project_code ?? "", open_receivable: round(amount) }));

  return {
    as_of: today,
    projects: {
      total: projects.length,
      active: active.length,
      on_hold: projects.filter((p) => p.status === "on_hold").length,
      completed: projects.filter((p) => p.status === "completed").length,
      delayed_count: delayed.length,
      delayed,
      high_risk: highRisk,
    },
    stages: {
      overdue: overdueStages.length,
      blocked: blockedStages.length,
      overdue_examples: overdueStages.slice(0, 8).map((s) => ({
        project: byId.get(s.project_id)?.name_ar ?? "—",
        stage: s.name_ar,
        planned_end: s.planned_end,
        status: s.status,
      })),
    },
    tasks: { overdue: overdueTasks.count ?? 0, due_next_7_days: weekTasks.count ?? 0 },
    approvals: {
      pending: approvalRows.length,
      overdue: approvalRows.filter((a) => a.overdue_at && a.overdue_at < nowIso).length,
      oldest: approvalRows.slice(0, 5).map((a) => ({ title: a.title, since: a.created_at.slice(0, 10) })),
    },
    attendance_today: { recorded: attendanceByEmployee.size, present, late, absent, on_leave: leave.count ?? 0 },
    finance: { ...financeOut, top_receivable_exposure: topExposure },
  };
}

/* ----------------------------------------------------------------- projects */

export async function listProjects(db: Db, orgId: string, today: string, status: string) {
  let q = db.from("projects").select(PROJECT_COLS).eq("organization_id", orgId).is("archived_at", null).limit(300);
  if (status && status !== "all") q = q.eq("status", status);
  const { data } = await q;
  const rows = (data ?? []) as ProjectRow[];
  const managers = await profileNames(db, rows.map((r) => r.project_manager_id ?? ""));
  return rows
    .map((p) => ({
      code: p.project_code,
      name: p.name_ar,
      status: p.status,
      progress: num(p.progress_percentage),
      risk: p.risk_level,
      planned_end: p.planned_end_date,
      days_late: p.status === "active" && p.planned_end_date && p.planned_end_date < today ? daysBetween(p.planned_end_date, today) : 0,
      manager: p.project_manager_id ? managers.get(p.project_manager_id) ?? null : null,
      contract_value: p.contract_value != null ? round(num(p.contract_value)) : null,
    }))
    .sort((a, b) => b.days_late - a.days_late);
}

export async function findProject(db: Db, orgId: string, query: string): Promise<ProjectRow | null> {
  const q = query.trim().replace(/[%,()]/g, " ").slice(0, 80);
  if (!q) return null;
  const { data } = await db
    .from("projects")
    .select("*")
    .eq("organization_id", orgId)
    .or(`project_code.ilike.%${q}%,name_ar.ilike.%${q}%,name_en.ilike.%${q}%`)
    .order("archived_at", { ascending: true, nullsFirst: true })
    .limit(5);
  const rows = (data ?? []) as ProjectRow[];
  return rows.find((r) => r.project_code.toLowerCase() === q.toLowerCase()) ?? rows[0] ?? null;
}

export async function projectDetail(db: Db, orgId: string, today: string, query: string) {
  const p = await findProject(db, orgId, query);
  if (!p) return { found: false, message: "No project matches that code or name." };
  const nowIso = new Date().toISOString();
  const [stages, list, members, ci, cp, si, sp, budget] = await Promise.all([
    db
      .from("project_stages")
      .select("name_ar, sequence, status, planned_end, actual_end, progress_percentage, overdue_at, risk_level")
      .eq("project_id", p.id)
      .order("sequence"),
    db.from("task_lists").select("id").eq("project_id", p.id).maybeSingle<{ id: string }>(),
    db.from("project_members").select("profile_id, role_label").eq("project_id", p.id).eq("is_active", true).limit(50),
    db.from("client_invoices").select("id, total, due_date, status").eq("project_id", p.id).neq("status", "cancelled").limit(500),
    db.from("client_payments").select("amount").eq("project_id", p.id).limit(2000),
    db.from("supplier_invoices").select("total, status").eq("project_id", p.id).not("status", "in", "(rejected,cancelled)").limit(1000),
    db.from("supplier_payments").select("amount").eq("project_id", p.id).limit(2000),
    db.from("project_budgets").select("original_budget_amount, approved_variation_amount, status").eq("project_id", p.id).maybeSingle(),
  ]);

  let openTasks: Array<{ title: string; due_at: string | null; status: string; id: string }> = [];
  if (list.data?.id) {
    const { data } = await db
      .from("tasks")
      .select("id, title, due_at, status")
      .eq("list_id", list.data.id)
      .in("status", OPEN_TASK)
      .order("due_at", { ascending: true, nullsFirst: false })
      .limit(100);
    openTasks = (data ?? []) as typeof openTasks;
  }
  const memberRows = (members.data ?? []) as Array<{ profile_id: string; role_label: string | null }>;
  const names = await profileNames(db, [...memberRows.map((m) => m.profile_id), p.project_manager_id ?? ""]);

  const invoiced = ((ci.data ?? []) as Array<{ total: number; status: string }>)
    .filter((i) => i.status !== "draft")
    .reduce((s, i) => s + num(i.total), 0);
  const collected = ((cp.data ?? []) as Array<{ amount: number }>).reduce((s, x) => s + num(x.amount), 0);
  const supplierInvoiced = ((si.data ?? []) as Array<{ total: number }>).reduce((s, x) => s + num(x.total), 0);
  const supplierPaid = ((sp.data ?? []) as Array<{ amount: number }>).reduce((s, x) => s + num(x.amount), 0);
  const b = budget.data as { original_budget_amount: number | null; approved_variation_amount: number | null } | null;
  const budgetTotal = b ? num(b.original_budget_amount) + num(b.approved_variation_amount) : null;

  const stageRows = (stages.data ?? []) as Array<{
    name_ar: string;
    status: string;
    planned_end: string | null;
    actual_end: string | null;
    progress_percentage: number | null;
    overdue_at: string | null;
    risk_level: string | null;
  }>;

  return {
    found: true,
    code: p.project_code,
    name: p.name_ar,
    status: p.status,
    progress: num(p.progress_percentage),
    risk: p.risk_level,
    planned_end: p.planned_end_date,
    days_late: p.status === "active" && p.planned_end_date && p.planned_end_date < today ? daysBetween(p.planned_end_date, today) : 0,
    manager: p.project_manager_id ? names.get(p.project_manager_id) ?? null : null,
    drive_folder: p.drive_folder_id ? { id: p.drive_folder_id, name: p.drive_folder_name ?? "" } : null,
    stages: stageRows.map((s) => ({
      name: s.name_ar,
      status: s.status,
      planned_end: s.planned_end,
      done: s.actual_end,
      progress: num(s.progress_percentage),
      overdue: OPEN_STAGE.includes(s.status) && Boolean((s.overdue_at && s.overdue_at < nowIso) || (s.planned_end && s.planned_end < today)),
      risk: s.risk_level,
    })),
    tasks: {
      open: openTasks.length,
      overdue: openTasks.filter((t) => t.due_at && t.due_at < nowIso).length,
      next: openTasks.slice(0, 10).map((t) => ({ title: t.title, due: t.due_at?.slice(0, 10) ?? null, status: t.status })),
    },
    finance: {
      currency: "SAR",
      contract_value: p.contract_value != null ? round(num(p.contract_value)) : null,
      budget: budgetTotal != null ? round(budgetTotal) : null,
      invoiced_to_client: round(invoiced),
      collected: round(collected),
      outstanding: round(Math.max(0, invoiced - collected)),
      supplier_costs_invoiced: round(supplierInvoiced),
      supplier_paid: round(supplierPaid),
      budget_used_percent: budgetTotal ? Math.round((supplierInvoiced / budgetTotal) * 100) : null,
    },
    team: memberRows.map((m) => ({ name: names.get(m.profile_id) ?? "—", role: m.role_label, profile_id: m.profile_id })),
  };
}

/* --------------------------------------------------------------------- team */

export async function overdueTasksByPerson(db: Db, orgId: string) {
  const nowIso = new Date().toISOString();
  const { data } = await db
    .from("tasks")
    .select("id, title, due_at, task_assignees(profile_id)")
    .eq("organization_id", orgId)
    .in("status", OPEN_TASK)
    .lt("due_at", nowIso)
    .limit(2000);
  const counts = new Map<string, number>();
  for (const t of (data ?? []) as Array<{ task_assignees: Array<{ profile_id: string }> | null }>) {
    for (const a of t.task_assignees ?? []) counts.set(a.profile_id, (counts.get(a.profile_id) ?? 0) + 1);
  }
  const names = await profileNames(db, [...counts.keys()]);
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([id, n]) => ({ name: names.get(id) ?? "—", profile_id: id, overdue_tasks: n }));
}

export async function teamStatus(db: Db, orgId: string, today: string) {
  const [employees, attendance, leave, overdue] = await Promise.all([
    db.from("employees").select("id, profile_id", { count: "exact" }).eq("organization_id", orgId).eq("is_active", true).limit(2000),
    db.from("attendance_records").select("employee_id, attendance_status, late_minutes").eq("organization_id", orgId).eq("attendance_date", today).limit(3000),
    db
      .from("leave_requests")
      .select("employee_id")
      .eq("organization_id", orgId)
      .eq("status", "approved")
      .lte("start_date", today)
      .gte("end_date", today)
      .limit(500),
    overdueTasksByPerson(db, orgId),
  ]);
  const empRows = (employees.data ?? []) as Array<{ id: string; profile_id: string | null }>;
  const profileByEmp = new Map(empRows.map((e) => [e.id, e.profile_id ?? ""]));
  const names = await profileNames(db, empRows.map((e) => e.profile_id ?? ""));

  const lateList: Array<{ name: string; minutes: number }> = [];
  const seen = new Set<string>();
  const absentees = new Set<string>();
  for (const r of (attendance.data ?? []) as Array<{ employee_id: string; attendance_status: string; late_minutes: number | null }>) {
    seen.add(r.employee_id);
    if (r.attendance_status === "late") {
      lateList.push({ name: names.get(profileByEmp.get(r.employee_id) ?? "") ?? "—", minutes: num(r.late_minutes) });
    }
    if (r.attendance_status === "absent") absentees.add(r.employee_id);
  }
  const onLeave = new Set(((leave.data ?? []) as Array<{ employee_id: string }>).map((l) => l.employee_id));
  return {
    date: today,
    active_employees: employees.count ?? empRows.length,
    with_attendance_today: seen.size,
    late: lateList.sort((a, b) => b.minutes - a.minutes).slice(0, 15),
    absent: [...absentees].map((id) => names.get(profileByEmp.get(id) ?? "") ?? "—").slice(0, 20),
    on_leave: [...onLeave].map((id) => names.get(profileByEmp.get(id) ?? "") ?? "—").slice(0, 20),
    most_overdue_tasks: overdue,
  };
}

export async function findPeople(db: Db, orgId: string, query: string) {
  const q = query.trim().replace(/[%,()]/g, " ").slice(0, 60);
  if (!q) return [];
  const { data: profiles } = await db
    .from("profiles")
    .select("id, full_name_ar, full_name_en")
    .or(`full_name_ar.ilike.%${q}%,full_name_en.ilike.%${q}%`)
    .limit(30);
  const { data: byTitle } = await db
    .from("employees")
    .select("profile_id")
    .eq("organization_id", orgId)
    .eq("is_active", true)
    .or(`job_title_ar.ilike.%${q}%,job_title_en.ilike.%${q}%`)
    .limit(30);
  const ids = [
    ...new Set([
      ...((profiles ?? []) as Array<{ id: string }>).map((p) => p.id),
      ...((byTitle ?? []) as Array<{ profile_id: string | null }>).map((e) => e.profile_id ?? ""),
    ]),
  ].filter(Boolean);
  if (ids.length === 0) return [];
  const { data: members } = await db
    .from("organization_members")
    .select("profile_id")
    .eq("organization_id", orgId)
    .eq("status", "active")
    .in("profile_id", ids);
  const activeIds = ((members ?? []) as Array<{ profile_id: string }>).map((m) => m.profile_id);
  const [names, emps] = await Promise.all([
    profileNames(db, activeIds),
    db.from("employees").select("profile_id, job_title_ar").eq("organization_id", orgId).in("profile_id", activeIds),
  ]);
  const titles = new Map(((emps.data ?? []) as Array<{ profile_id: string; job_title_ar: string | null }>).map((e) => [e.profile_id, e.job_title_ar]));
  return activeIds.slice(0, 10).map((id) => ({ profile_id: id, name: names.get(id) ?? "—", job_title: titles.get(id) ?? null }));
}

/* -------------------------------------------------------------------- tasks */

export async function listTasks(db: Db, orgId: string, today: string, scope: string, person?: string) {
  const nowIso = new Date().toISOString();
  let assigneeFilter: string[] | null = null;
  if (person) {
    const people = await findPeople(db, orgId, person);
    assigneeFilter = people.map((p) => p.profile_id);
    if (assigneeFilter.length === 0) return { person_found: false, tasks: [] };
  }
  let q = db
    .from("tasks")
    .select("id, title, due_at, status, priority, list_id, task_assignees(profile_id), task_lists(name_ar, project_id)")
    .eq("organization_id", orgId)
    .in("status", OPEN_TASK)
    .order("due_at", { ascending: true, nullsFirst: false })
    .limit(300);
  if (scope === "overdue") q = q.lt("due_at", nowIso);
  if (scope === "due_this_week") q = q.gte("due_at", nowIso).lte("due_at", `${addDays(today, 7)}T23:59:59Z`);
  const { data } = await q;
  type Row = {
    title: string;
    due_at: string | null;
    status: string;
    priority: string;
    task_assignees: Array<{ profile_id: string }> | null;
    task_lists: { name_ar: string } | null;
  };
  let rows = (data ?? []) as unknown as Row[];
  if (assigneeFilter) {
    const set = new Set(assigneeFilter);
    rows = rows.filter((r) => (r.task_assignees ?? []).some((a) => set.has(a.profile_id)));
  }
  const names = await profileNames(db, rows.flatMap((r) => (r.task_assignees ?? []).map((a) => a.profile_id)));
  return {
    count: rows.length,
    tasks: rows.slice(0, 40).map((r) => ({
      title: r.title,
      due: r.due_at?.slice(0, 10) ?? null,
      status: r.status,
      priority: r.priority,
      list: r.task_lists?.name_ar ?? null,
      assignees: (r.task_assignees ?? []).map((a) => names.get(a.profile_id) ?? "—"),
    })),
  };
}
