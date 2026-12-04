-- Master Touch OS — 093
-- Projects mirror Google Drive: the organization names one Drive folder that holds one
-- sub-folder per project; a new project is created FROM one of those folders and stays
-- linked to it, and each project section (drawings, submittals, contracts, ...) can point
-- at the matching sub-folder.
-- Additive and idempotent. Does NOT modify 001–092. No rows are changed.
-- Files are never copied: the app lists them live from Drive with each user's own Google
-- sign-in, so Drive sharing stays the source of truth for who sees what.

-- =============================================================================
-- A. Columns
-- =============================================================================

alter table public.organizations
  add column if not exists drive_projects_root_id text,
  add column if not exists drive_projects_root_name text;

alter table public.projects
  add column if not exists drive_folder_id text,
  add column if not exists drive_folder_name text,
  add column if not exists drive_section_folders jsonb not null default '{}'::jsonb;

alter table public.organizations
  drop constraint if exists organizations_drive_projects_root_id_chk;
alter table public.organizations
  add constraint organizations_drive_projects_root_id_chk
  check (drive_projects_root_id is null or drive_projects_root_id ~ '^[A-Za-z0-9_-]{10,128}$');

alter table public.projects
  drop constraint if exists projects_drive_folder_id_chk;
alter table public.projects
  add constraint projects_drive_folder_id_chk
  check (drive_folder_id is null or drive_folder_id ~ '^[A-Za-z0-9_-]{10,128}$');

alter table public.projects
  drop constraint if exists projects_drive_section_folders_chk;
alter table public.projects
  add constraint projects_drive_section_folders_chk
  check (jsonb_typeof(drive_section_folders) = 'object');

-- One project per Drive folder inside an organization.
create unique index if not exists projects_org_drive_folder_uidx
  on public.projects (organization_id, drive_folder_id)
  where drive_folder_id is not null;

comment on column public.organizations.drive_projects_root_id is
  'Google Drive folder id that contains one sub-folder per project.';
comment on column public.projects.drive_folder_id is
  'Google Drive folder of this project (a child of organizations.drive_projects_root_id).';
comment on column public.projects.drive_section_folders is
  'Section key -> {"id","name"} of the Drive sub-folder shown in that project section.';

-- =============================================================================
-- B. Organization root folder (settings.manage)
-- =============================================================================

create or replace function public.set_organization_drive_root(
  p_organization_id uuid,
  p_folder_id text,
  p_folder_name text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_prev text;
  v_id text := nullif(btrim(coalesce(p_folder_id, '')), '');
  v_name text := nullif(left(btrim(coalesce(p_folder_name, '')), 240), '');
begin
  if auth.uid() is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if not (public.has_permission('settings.manage', p_organization_id) or public.is_platform_admin()) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_id is not null and v_id !~ '^[A-Za-z0-9_-]{10,128}$' then
    raise exception 'DRIVE_FOLDER_INVALID' using errcode = 'P0001';
  end if;

  select drive_projects_root_id into v_prev from public.organizations where id = p_organization_id for update;
  if not found then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;

  update public.organizations
  set drive_projects_root_id = v_id,
      drive_projects_root_name = case when v_id is null then null else v_name end
  where id = p_organization_id;

  perform public.log_audit(
    p_organization_id,
    'organization.drive_root.changed',
    'organization',
    p_organization_id,
    jsonb_build_object('drive_projects_root_id', v_prev),
    jsonb_build_object('drive_projects_root_id', v_id, 'name', v_name),
    null, null, null
  );
end;
$$;

revoke all on function public.set_organization_drive_root(uuid, text, text) from public, anon;
grant execute on function public.set_organization_drive_root(uuid, text, text) to authenticated;

-- =============================================================================
-- C. Link / unlink a project folder
-- =============================================================================

create or replace function public.can_manage_project_drive(p_project public.projects)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  -- coalesce: a project without a manager must not turn the check into NULL (= allowed)
  select coalesce(auth.uid() is not null and (
    public.is_platform_admin()
    or public.has_permission('project.update', p_project.organization_id)
    or public.has_permission('project.create', p_project.organization_id)
    or p_project.project_manager_id = auth.uid()
  ), false);
$$;

revoke all on function public.can_manage_project_drive(public.projects) from public, anon, authenticated;

create or replace function public.link_project_drive_folder(
  p_project_id uuid,
  p_folder_id text,
  p_folder_name text
)
returns public.projects
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects;
  v_id text := nullif(btrim(coalesce(p_folder_id, '')), '');
  v_name text := nullif(left(btrim(coalesce(p_folder_name, '')), 240), '');
  v_prev jsonb;
begin
  if auth.uid() is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;

  select * into v_project from public.projects where id = p_project_id for update;
  if v_project.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if not coalesce(public.can_manage_project_drive(v_project), false) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_id is not null and v_id !~ '^[A-Za-z0-9_-]{10,128}$' then
    raise exception 'DRIVE_FOLDER_INVALID' using errcode = 'P0001';
  end if;
  if v_id is not null and exists (
    select 1 from public.projects p
    where p.organization_id = v_project.organization_id
      and p.drive_folder_id = v_id
      and p.id <> v_project.id
  ) then
    raise exception 'DRIVE_FOLDER_ALREADY_LINKED' using errcode = 'P0001';
  end if;

  v_prev := jsonb_build_object('drive_folder_id', v_project.drive_folder_id, 'drive_folder_name', v_project.drive_folder_name);

  update public.projects
  set drive_folder_id = v_id,
      drive_folder_name = case when v_id is null then null else v_name end,
      -- a different folder means different sub-folders
      drive_section_folders = case
        when v_id is distinct from v_project.drive_folder_id then '{}'::jsonb
        else drive_section_folders
      end,
      updated_at = timezone('utc', now())
  where id = v_project.id
  returning * into v_project;

  perform public.log_audit(
    v_project.organization_id,
    case when v_id is null then 'project.drive_folder.unlinked' else 'project.drive_folder.linked' end,
    'project',
    v_project.id,
    v_prev,
    jsonb_build_object('drive_folder_id', v_id, 'drive_folder_name', v_name),
    null, null, null
  );

  return v_project;
end;
$$;

revoke all on function public.link_project_drive_folder(uuid, text, text) from public, anon;
grant execute on function public.link_project_drive_folder(uuid, text, text) to authenticated;

-- =============================================================================
-- D. Section -> sub-folder
-- =============================================================================

create or replace function public.set_project_drive_section_folder(
  p_project_id uuid,
  p_section text,
  p_folder_id text,
  p_folder_name text
)
returns public.projects
language plpgsql
security definer
set search_path = public
as $$
declare
  v_project public.projects;
  v_section text := btrim(coalesce(p_section, ''));
  v_id text := nullif(btrim(coalesce(p_folder_id, '')), '');
  v_name text := nullif(left(btrim(coalesce(p_folder_name, '')), 240), '');
begin
  if auth.uid() is null then
    raise exception 'UNAUTHORIZED' using errcode = 'P0001';
  end if;
  if v_section not in (
    'engineering', 'shop', 'submittals', 'rfis', 'inspections', 'ncr',
    'reports', 'correspondence', 'commercial'
  ) then
    raise exception 'VALIDATION' using errcode = 'P0001';
  end if;
  if v_id is not null and v_id !~ '^[A-Za-z0-9_-]{10,128}$' then
    raise exception 'DRIVE_FOLDER_INVALID' using errcode = 'P0001';
  end if;

  select * into v_project from public.projects where id = p_project_id for update;
  if v_project.id is null then
    raise exception 'NOT_FOUND' using errcode = 'P0001';
  end if;
  if not coalesce(public.can_manage_project_drive(v_project), false) then
    raise exception 'FORBIDDEN' using errcode = 'P0001';
  end if;
  if v_project.drive_folder_id is null then
    raise exception 'DRIVE_PROJECT_NOT_LINKED' using errcode = 'P0001';
  end if;

  update public.projects
  set drive_section_folders = case
        when v_id is null then drive_section_folders - v_section
        else drive_section_folders || jsonb_build_object(
          v_section, jsonb_build_object('id', v_id, 'name', coalesce(v_name, ''))
        )
      end,
      updated_at = timezone('utc', now())
  where id = v_project.id
  returning * into v_project;

  perform public.log_audit(
    v_project.organization_id,
    'project.drive_section.changed',
    'project',
    v_project.id,
    null,
    jsonb_build_object('section', v_section, 'drive_folder_id', v_id, 'name', v_name),
    null, null, null
  );

  return v_project;
end;
$$;

revoke all on function public.set_project_drive_section_folder(uuid, text, text, text) from public, anon;
grant execute on function public.set_project_drive_section_folder(uuid, text, text, text) to authenticated;
