-- Master Touch OS — 094
-- Executive agent (Gemini): the general manager talks to an AI "executive director" by
-- voice or text. It reads the operational picture (projects, team, tasks, finance, Drive),
-- sends messages to the team, creates tasks, and writes a daily executive brief.
-- Additive and idempotent. Does NOT modify 001–093 files.
--
--  A. Permission executive_agent.use — general manager + super admin only, non-delegable
--     (cannot be copied into custom roles).
--  B. executive_agent_actions — every action the agent took (who, tool, arguments, result).
--  C. executive_agent_briefs — one daily brief per organization.
--  D. ensure_executive_task_list() — the task list that holds agent tasks not tied to a
--     project ("Executive office" space).

-- =============================================================================
-- A. Permission
-- =============================================================================

insert into public.permissions (key, resource, action, description_ar, description_en) values
  ('executive_agent.use', 'executive_agent', 'use',
   'استخدام المدير التنفيذي الذكي (محادثة صوتية ونصية وإجراءات)',
   'Use the AI executive agent (voice and text, actions)')
on conflict (key) do nothing;

select set_config('master_touch.allow_system_role_ddl', 'on', true);

insert into public.role_permissions (role_id, permission_key)
select r.id, 'executive_agent.use'
from public.roles r
where r.organization_id is null
  and r.is_system = true
  and r.code in ('super_admin', 'general_manager')
on conflict do nothing;

select set_config('master_touch.allow_system_role_ddl', 'off', true);

-- Custom roles may never receive it (latest list: 069).
create or replace function public.non_delegable_permission_keys()
returns text[]
language sql
immutable
as $$
  select array[
    'settings.manage',
    'role.manage',
    'role.assign',
    'user.create',
    'user.disable',
    'user.update',
    'organization.update',
    'executive_agent.use'
  ]::text[];
$$;

-- =============================================================================
-- B. Action log
-- =============================================================================

create table if not exists public.executive_agent_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  actor_profile_id uuid references public.profiles (id) on delete set null,
  channel text not null check (channel in ('voice', 'chat', 'cron')),
  tool text not null check (char_length(tool) between 1 and 80),
  args jsonb not null default '{}'::jsonb,
  result jsonb not null default '{}'::jsonb,
  status text not null check (status in ('done', 'failed')),
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists executive_agent_actions_org_created_idx
  on public.executive_agent_actions (organization_id, created_at desc);

alter table public.executive_agent_actions enable row level security;

drop policy if exists executive_agent_actions_select on public.executive_agent_actions;
create policy executive_agent_actions_select on public.executive_agent_actions
  for select to authenticated
  using (public.has_permission('executive_agent.use', organization_id));

drop policy if exists executive_agent_actions_insert on public.executive_agent_actions;
create policy executive_agent_actions_insert on public.executive_agent_actions
  for insert to authenticated
  with check (
    actor_profile_id = auth.uid()
    and channel in ('voice', 'chat')
    and public.has_permission('executive_agent.use', organization_id)
  );

revoke all on public.executive_agent_actions from anon;
grant select, insert on public.executive_agent_actions to authenticated;

-- =============================================================================
-- C. Daily briefs
-- =============================================================================

create table if not exists public.executive_agent_briefs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  brief_date date not null,
  content text not null check (char_length(content) between 1 and 20000),
  model text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  constraint executive_agent_briefs_org_date_key unique (organization_id, brief_date)
);

alter table public.executive_agent_briefs enable row level security;

drop policy if exists executive_agent_briefs_select on public.executive_agent_briefs;
create policy executive_agent_briefs_select on public.executive_agent_briefs
  for select to authenticated
  using (public.has_permission('executive_agent.use', organization_id));

drop policy if exists executive_agent_briefs_insert on public.executive_agent_briefs;
create policy executive_agent_briefs_insert on public.executive_agent_briefs
  for insert to authenticated
  with check (created_by = auth.uid() and public.has_permission('executive_agent.use', organization_id));

drop policy if exists executive_agent_briefs_update on public.executive_agent_briefs;
create policy executive_agent_briefs_update on public.executive_agent_briefs
  for update to authenticated
  using (public.has_permission('executive_agent.use', organization_id))
  with check (created_by = auth.uid() and public.has_permission('executive_agent.use', organization_id));

revoke all on public.executive_agent_briefs from anon;
grant select, insert, update on public.executive_agent_briefs to authenticated;

-- =============================================================================
-- D. Task list for agent tasks without a project
-- =============================================================================

alter table public.organizations
  add column if not exists executive_task_list_id uuid references public.task_lists (id) on delete set null;

create or replace function public.ensure_executive_task_list(p_organization_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_list uuid;
  v_space uuid;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if not coalesce(public.has_permission('executive_agent.use', p_organization_id), false) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;

  select o.executive_task_list_id into v_list
  from public.organizations o
  where o.id = p_organization_id
  for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  if v_list is not null and exists (
    select 1 from public.task_lists l where l.id = v_list and l.is_archived = false
  ) then
    return v_list;
  end if;

  insert into public.task_spaces (organization_id, name_ar, name_en, color, icon, created_by)
  values (p_organization_id, 'المكتب التنفيذي', 'Executive office', '#ea580c', 'briefcase', auth.uid())
  returning id into v_space;

  insert into public.task_lists (organization_id, space_id, name_ar, name_en, created_by)
  values (p_organization_id, v_space, 'متابعات المدير التنفيذي', 'Executive follow-ups', auth.uid())
  returning id into v_list;

  update public.organizations set executive_task_list_id = v_list where id = p_organization_id;
  return v_list;
end;
$$;

revoke all on function public.ensure_executive_task_list(uuid) from public, anon;
grant execute on function public.ensure_executive_task_list(uuid) to authenticated;
