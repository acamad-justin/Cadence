-- Cadence Guided Setup, Flexible Role Slots, Project Phases & Task Planning
-- Additive, idempotent migration. Run after migrations 001 through 005.
-- Preserves all existing workspaces, members, projects, roles, tasks, history, and invitations.

begin;

-- 1. Workspace onboarding progress (persisted in DB, never browser-only)
alter table public.workspaces
  add column if not exists onboarding_step text not null default 'workspace'
    check (onboarding_step in ('workspace', 'team', 'project', 'responsibilities', 'completed'));

alter table public.workspaces
  add column if not exists onboarding_completed_at timestamptz;

alter table public.workspaces
  add column if not exists onboarding_project_id uuid references public.projects(id) on delete set null;

create index if not exists workspaces_onboarding_project_id_idx
  on public.workspaces (onboarding_project_id);

-- Backfill existing workspaces safely so owners are never forced to repeat completed setup
update public.workspaces w
set
  onboarding_step = 'completed',
  onboarding_completed_at = coalesce(w.onboarding_completed_at, now()),
  onboarding_project_id = coalesce(
    w.onboarding_project_id,
    (select p.id from public.projects p where p.workspace_id = w.id order by p.created_at asc limit 1)
  )
where w.onboarding_completed_at is null
  and exists (select 1 from public.projects p where p.workspace_id = w.id);

update public.workspaces w
set onboarding_step = 'team'
where w.onboarding_completed_at is null
  and w.onboarding_step = 'workspace'
  and not exists (select 1 from public.projects p where p.workspace_id = w.id);

-- Newly created workspaces start at Step 2 (Team) because Step 1 (Workspace) is complete
create or replace function public.cadence_create_workspace(p_name text, p_display_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := cadence_internal.verified_onboarding_email();
  v_id uuid := gen_random_uuid();
  v_name text := btrim(p_name);
  v_display text := btrim(p_display_name);
  v_slug text;
begin
  if v_name is null or char_length(v_name) not between 2 and 80
    or v_display is null or char_length(v_display) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Workspace name and your name must be 2 to 80 characters.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if exists (select 1 from public.workspace_members where auth_user_id = v_user) then
    raise exception using errcode = '23505', message = 'Your account already belongs to a workspace.';
  end if;
  v_slug := trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  v_slug := coalesce(nullif(left(v_slug, 60), ''), 'workspace') || '-' || v_id::text;
  insert into public.workspaces(id, name, slug, is_demo, onboarding_step)
    values(v_id, v_name, v_slug, false, 'team');
  insert into public.workspace_members(workspace_id, auth_user_id, email, display_name, title, workspace_role, is_demo)
    values(v_id, v_user, v_email, v_display, 'Workspace owner', 'admin', false);
  return v_id;
end;
$$;
revoke all on function public.cadence_create_workspace(text, text) from public, anon, authenticated;
grant execute on function public.cadence_create_workspace(text, text) to authenticated;

-- Column-level update grant on workspaces for onboarding progression only
revoke update on public.workspaces from public, anon, authenticated;
grant update (onboarding_step, onboarding_completed_at, onboarding_project_id) on public.workspaces to authenticated;
drop policy if exists workspaces_update_onboarding on public.workspaces;
create policy workspaces_update_onboarding on public.workspaces
  for update to authenticated
  using ((select cadence_internal.is_workspace_admin_or_lead(id)))
  with check ((select cadence_internal.is_workspace_admin_or_lead(id)));

-- Safe editing and removal of unlinked planning profiles (never modifies linked auth accounts)
create or replace function public.cadence_update_planning_member(
  p_member_id uuid,
  p_display_name text,
  p_title text,
  p_workspace_role text
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_target public.workspace_members%rowtype;
begin
  select * into v_target from public.workspace_members where id = p_member_id for update;
  if not found then
    raise exception using errcode = '22023', message = 'Member not found.';
  end if;
  if not cadence_internal.is_workspace_admin_or_lead(v_target.workspace_id) then
    raise exception using errcode = '42501', message = 'Only workspace Admins or Leads can edit member profiles.';
  end if;
  if v_target.auth_user_id is not null then
    raise exception using errcode = '42501', message = 'Linked user accounts cannot be edited here.';
  end if;
  if p_workspace_role is not null and p_workspace_role not in ('admin', 'lead', 'member', 'viewer') then
    raise exception using errcode = '22023', message = 'Invalid workspace role.';
  end if;
  if p_display_name is not null and char_length(btrim(p_display_name)) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Display name must be 2 to 80 characters.';
  end if;

  update public.workspace_members
  set
    display_name = coalesce(nullif(btrim(p_display_name), ''), display_name),
    title = coalesce(btrim(p_title), title),
    workspace_role = coalesce(p_workspace_role, workspace_role),
    updated_at = now()
  where id = p_member_id;

  return p_member_id;
end;
$$;
revoke all on function public.cadence_update_planning_member(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.cadence_update_planning_member(uuid, text, text, text) to authenticated;

drop policy if exists workspace_members_delete_planning on public.workspace_members;
create policy workspace_members_delete_planning on public.workspace_members
  for delete to authenticated
  using (
    (select cadence_internal.is_workspace_admin_or_lead(workspace_id))
    and auth_user_id is null
    and not is_demo
  );

-- 2. Flexible project responsibility slots (never grant workspace or approval permissions)
create table if not exists public.project_role_slots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 60),
  slug text not null check (slug ~ '^[a-z0-9_]+$'),
  description text not null default '',
  display_order integer not null default 0 check (display_order >= 0),
  is_default_slot boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (project_id, slug)
);

create index if not exists project_role_slots_workspace_id_idx on public.project_role_slots (workspace_id);
create index if not exists project_role_slots_project_order_idx on public.project_role_slots (project_id, display_order);

create table if not exists public.project_role_assignments (
  role_slot_id uuid not null references public.project_role_slots(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (role_slot_id, member_id)
);

create index if not exists project_role_assignments_slot_idx on public.project_role_assignments (role_slot_id);
create index if not exists project_role_assignments_project_idx on public.project_role_assignments (project_id);
create index if not exists project_role_assignments_member_idx on public.project_role_assignments (member_id);

-- Backfill default 7 role slots for every existing project
insert into public.project_role_slots (workspace_id, project_id, name, slug, display_order, is_default_slot)
select p.workspace_id, p.id, d.name, d.slug, d.ord, true
from public.projects p
cross join (values
  ('Project Lead', 'project_lead', 0),
  ('Frontend', 'frontend', 1),
  ('Backend', 'backend', 2),
  ('Database', 'database', 3),
  ('QA', 'qa', 4),
  ('Flexible', 'flexible', 5),
  ('Designer', 'designer', 6)
) as d(name, slug, ord)
on conflict (project_id, slug) do nothing;

-- Backfill role slots for any existing legacy project_members roles
insert into public.project_role_slots (workspace_id, project_id, name, slug, display_order, is_default_slot)
select distinct
  p.workspace_id,
  pm.project_id,
  case pm.project_role
    when 'developer' then 'Developer'
    when 'intern' then 'Intern'
    when 'qa_lead' then 'QA Lead'
    when 'reviewer' then 'Reviewer'
    when 'stakeholder' then 'Stakeholder'
    else initcap(replace(pm.project_role, '_', ' '))
  end,
  pm.project_role,
  10,
  false
from public.project_members pm
join public.projects p on p.id = pm.project_id
on conflict (project_id, slug) do nothing;

-- Backfill role assignments from existing project_members without data loss
insert into public.project_role_assignments (role_slot_id, project_id, member_id, created_at)
select prs.id, pm.project_id, pm.member_id, pm.created_at
from public.project_members pm
join public.project_role_slots prs
  on prs.project_id = pm.project_id and prs.slug = pm.project_role
on conflict (role_slot_id, member_id) do nothing;

-- 3. Project roadmap phases & phase dependencies
create table if not exists public.project_phases (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 2 and 100),
  objective text not null default '',
  estimated_timespan text not null default '',
  start_date date,
  target_date date,
  priority text not null default 'medium' check (priority in ('urgent', 'high', 'medium', 'low')),
  status text not null default 'planned' check (status in ('planned', 'active', 'blocked', 'completed')),
  display_order integer not null default 0 check (display_order >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists project_phases_workspace_id_idx on public.project_phases (workspace_id);
create index if not exists project_phases_project_order_idx on public.project_phases (project_id, display_order);

create table if not exists public.project_phase_dependencies (
  phase_id uuid not null references public.project_phases(id) on delete cascade,
  depends_on_phase_id uuid not null references public.project_phases(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (phase_id, depends_on_phase_id),
  constraint project_phase_dependencies_no_self check (phase_id <> depends_on_phase_id)
);

create index if not exists project_phase_dependencies_phase_idx on public.project_phase_dependencies (phase_id);
create index if not exists project_phase_dependencies_dep_idx on public.project_phase_dependencies (depends_on_phase_id);

-- 4. Task extensions for phases, responsible roles, supporting roles, and estimate units
alter table public.tasks
  add column if not exists phase_id uuid references public.project_phases(id) on delete set null;

alter table public.tasks
  add column if not exists responsible_role_id uuid references public.project_role_slots(id) on delete set null;

alter table public.tasks
  add column if not exists estimate_unit text not null default 'hours'
    check (estimate_unit in ('hours', 'days', 'weeks'));

create index if not exists tasks_phase_id_idx on public.tasks (phase_id);
create index if not exists tasks_responsible_role_id_idx on public.tasks (responsible_role_id);

create table if not exists public.task_supporting_roles (
  task_id uuid not null references public.tasks(id) on delete cascade,
  role_slot_id uuid not null references public.project_role_slots(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, role_slot_id)
);

create index if not exists task_supporting_roles_task_idx on public.task_supporting_roles (task_id);
create index if not exists task_supporting_roles_role_idx on public.task_supporting_roles (role_slot_id);

-- Update column-level grants on tasks to include phase_id, responsible_role_id, estimate_unit
revoke update on public.tasks from public, anon, authenticated;
grant update (
  milestone_id, phase_id, responsible_role_id,
  title, description, acceptance_criteria, status, priority,
  primary_owner_id, reviewer_id, qa_owner_id,
  estimated_hours, estimate_unit, due_date,
  is_blocked, blocker_reason, blocker_owner_id, blocker_next_action, blocked_since,
  status_changed_at, completed_at, updated_at
) on public.tasks to authenticated;

-- 5. Enable RLS & column-level update grants on new tables
alter table public.project_role_slots enable row level security;
alter table public.project_role_assignments enable row level security;
alter table public.project_phases enable row level security;
alter table public.project_phase_dependencies enable row level security;
alter table public.task_supporting_roles enable row level security;

revoke update on public.project_role_slots from public, anon, authenticated;
grant update (name, slug, description, display_order, updated_at) on public.project_role_slots to authenticated;

revoke update on public.project_phases from public, anon, authenticated;
grant update (title, objective, estimated_timespan, start_date, target_date, priority, status, display_order, updated_at) on public.project_phases to authenticated;

-- project_role_slots policies
drop policy if exists project_role_slots_select on public.project_role_slots;
create policy project_role_slots_select on public.project_role_slots
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(workspace_id)));

drop policy if exists project_role_slots_insert on public.project_role_slots;
create policy project_role_slots_insert on public.project_role_slots
  for insert to authenticated
  with check ((select cadence_internal.can_manage_project(project_id)));

drop policy if exists project_role_slots_update on public.project_role_slots;
create policy project_role_slots_update on public.project_role_slots
  for update to authenticated
  using ((select cadence_internal.can_manage_project(project_id)))
  with check ((select cadence_internal.can_manage_project(project_id)));

drop policy if exists project_role_slots_delete on public.project_role_slots;
create policy project_role_slots_delete on public.project_role_slots
  for delete to authenticated
  using ((select cadence_internal.can_manage_project(project_id)));

-- project_role_assignments policies
drop policy if exists project_role_assignments_select on public.project_role_assignments;
create policy project_role_assignments_select on public.project_role_assignments
  for select to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = project_role_assignments.project_id
        and (select cadence_internal.is_workspace_member(p.workspace_id))
    )
  );

drop policy if exists project_role_assignments_insert on public.project_role_assignments;
create policy project_role_assignments_insert on public.project_role_assignments
  for insert to authenticated
  with check ((select cadence_internal.can_manage_project(project_id)));

drop policy if exists project_role_assignments_delete on public.project_role_assignments;
create policy project_role_assignments_delete on public.project_role_assignments
  for delete to authenticated
  using ((select cadence_internal.can_manage_project(project_id)));

-- project_phases policies
drop policy if exists project_phases_select on public.project_phases;
create policy project_phases_select on public.project_phases
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(workspace_id)));

drop policy if exists project_phases_insert on public.project_phases;
create policy project_phases_insert on public.project_phases
  for insert to authenticated
  with check ((select cadence_internal.can_manage_project(project_id)));

drop policy if exists project_phases_update on public.project_phases;
create policy project_phases_update on public.project_phases
  for update to authenticated
  using ((select cadence_internal.can_manage_project(project_id)))
  with check ((select cadence_internal.can_manage_project(project_id)));

drop policy if exists project_phases_delete on public.project_phases;
create policy project_phases_delete on public.project_phases
  for delete to authenticated
  using ((select cadence_internal.can_manage_project(project_id)));

-- project_phase_dependencies policies
drop policy if exists project_phase_dependencies_select on public.project_phase_dependencies;
create policy project_phase_dependencies_select on public.project_phase_dependencies
  for select to authenticated
  using (
    exists (
      select 1 from public.project_phases ph
      where ph.id = project_phase_dependencies.phase_id
        and (select cadence_internal.is_workspace_member(ph.workspace_id))
    )
  );

drop policy if exists project_phase_dependencies_insert on public.project_phase_dependencies;
create policy project_phase_dependencies_insert on public.project_phase_dependencies
  for insert to authenticated
  with check (
    exists (
      select 1 from public.project_phases ph
      where ph.id = project_phase_dependencies.phase_id
        and (select cadence_internal.can_manage_project(ph.project_id))
    )
  );

drop policy if exists project_phase_dependencies_delete on public.project_phase_dependencies;
create policy project_phase_dependencies_delete on public.project_phase_dependencies
  for delete to authenticated
  using (
    exists (
      select 1 from public.project_phases ph
      where ph.id = project_phase_dependencies.phase_id
        and (select cadence_internal.can_manage_project(ph.project_id))
    )
  );

-- task_supporting_roles policies
drop policy if exists task_supporting_roles_select on public.task_supporting_roles;
create policy task_supporting_roles_select on public.task_supporting_roles
  for select to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_supporting_roles.task_id
        and (select cadence_internal.is_workspace_member(t.workspace_id))
    )
  );

drop policy if exists task_supporting_roles_insert on public.task_supporting_roles;
create policy task_supporting_roles_insert on public.task_supporting_roles
  for insert to authenticated
  with check (
    exists (
      select 1 from public.tasks t
      where t.id = task_supporting_roles.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

drop policy if exists task_supporting_roles_delete on public.task_supporting_roles;
create policy task_supporting_roles_delete on public.task_supporting_roles
  for delete to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_supporting_roles.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

-- 6. Strengthen task approval integrity to also require primary_owner_id when starting work
create or replace function cadence_internal.enforce_task_approval_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_caller_member_id uuid;
  v_can_manage boolean;
begin
  v_caller_member_id := cadence_internal.current_member_id(new.workspace_id);
  v_can_manage := cadence_internal.can_manage_project(new.project_id);

  if new.reviewer_id is not null and not cadence_internal.is_eligible_project_approver(new.project_id, new.reviewer_id) then
    raise exception 'Reviewer must be an eligible non-viewer project member.' using errcode = '23514';
  end if;

  if new.qa_owner_id is not null and not cadence_internal.is_eligible_project_approver(new.project_id, new.qa_owner_id) then
    raise exception 'QA owner must be an eligible non-viewer project member.' using errcode = '23514';
  end if;

  if new.status = 'in_progress' and (tg_op = 'INSERT' or old.status is distinct from 'in_progress') then
    if new.primary_owner_id is null then
      raise exception 'Assign a primary owner before starting work on this task.' using errcode = '23514';
    end if;
  end if;

  if new.status = 'review' and (tg_op = 'INSERT' or old.status is distinct from 'review') then
    if new.reviewer_id is null then
      raise exception 'Assign an eligible independent reviewer before submitting for Review.' using errcode = '23514';
    end if;
  end if;

  if new.status = 'qa' and (tg_op = 'INSERT' or old.status is distinct from 'qa') then
    if new.qa_owner_id is null then
      raise exception 'Assign an eligible independent QA owner before approving to QA.' using errcode = '23514';
    end if;
  end if;

  if tg_op = 'UPDATE' then
    if new.reviewer_id is not null and exists (
      select 1 from public.task_supporters ts where ts.task_id = new.id and ts.member_id = new.reviewer_id
    ) then
      raise exception 'Supporting members cannot be assigned as reviewer on the same task.' using errcode = '23514';
    end if;

    if new.qa_owner_id is not null and exists (
      select 1 from public.task_supporters ts where ts.task_id = new.id and ts.member_id = new.qa_owner_id
    ) then
      raise exception 'Supporting members cannot be assigned as QA owner on the same task.' using errcode = '23514';
    end if;

    if (new.reviewer_id is distinct from old.reviewer_id or new.qa_owner_id is distinct from old.qa_owner_id)
       and (select auth.uid()) is not null
       and not v_can_manage then
      raise exception 'Only workspace Admins/Leads or the Project Lead can reassign reviewer or QA owner.' using errcode = '42501';
    end if;

    if (select auth.uid()) is not null and old.status = 'review' and new.status = 'qa' then
      if new.primary_owner_id = v_caller_member_id
         or exists (select 1 from public.task_supporters ts where ts.task_id = new.id and ts.member_id = v_caller_member_id) then
        raise exception 'Primary owner or supporting members cannot approve their own task in Review.' using errcode = '42501';
      end if;
    end if;

    if (select auth.uid()) is not null and old.status = 'qa' and new.status = 'done' then
      if new.primary_owner_id = v_caller_member_id
         or (new.reviewer_id is not null and new.reviewer_id = v_caller_member_id)
         or exists (select 1 from public.task_supporters ts where ts.task_id = new.id and ts.member_id = v_caller_member_id) then
        raise exception 'QA approval must be performed independently of the owner, supporters, and reviewer.' using errcode = '42501';
      end if;
    end if;
  elsif tg_op = 'INSERT' then
    if (select auth.uid()) is not null and not v_can_manage then
      if new.reviewer_id = v_caller_member_id or new.qa_owner_id = v_caller_member_id then
        raise exception 'Ordinary project members cannot assign themselves as reviewer or QA owner.' using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;
revoke execute on function cadence_internal.enforce_task_approval_integrity() from public, anon;

-- 7. Extend cross-workspace boundary trigger to cover all new tables and columns
create or replace function cadence_internal.enforce_workspace_boundary()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace uuid;
  v_other uuid;
  v_project uuid;
  v_other_project uuid;
  v_member uuid;
begin
  if TG_TABLE_NAME = 'workspaces' then
    if new.onboarding_project_id is not null and not exists (
      select 1 from public.projects where id = new.onboarding_project_id and workspace_id = new.id
    ) then
      raise exception using errcode = '23514', message = 'Onboarding project must belong to the same workspace.';
    end if;
  elsif TG_TABLE_NAME = 'project_members' then
    if TG_OP = 'UPDATE' and (new.project_id is distinct from old.project_id or new.member_id is distinct from old.member_id) then
      raise exception using errcode = '23514', message = 'Project member identity cannot be changed.';
    end if;
    select workspace_id into v_workspace from public.projects where id = new.project_id;
    select workspace_id into v_other from public.workspace_members where id = new.member_id;
    if v_workspace is distinct from v_other then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
  elsif TG_TABLE_NAME in ('project_role_slots', 'project_phases') then
    select workspace_id into v_workspace from public.projects where id = new.project_id;
    if v_workspace is distinct from new.workspace_id then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
  elsif TG_TABLE_NAME = 'project_role_assignments' then
    select workspace_id into v_workspace from public.projects where id = new.project_id;
    select workspace_id into v_other from public.workspace_members where id = new.member_id;
    if v_workspace is distinct from v_other then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
    if not exists (select 1 from public.project_role_slots where id = new.role_slot_id and project_id = new.project_id) then
      raise exception using errcode = '23514', message = 'Role slot must belong to the same project.';
    end if;
  elsif TG_TABLE_NAME = 'project_phase_dependencies' then
    select project_id into v_project from public.project_phases where id = new.phase_id;
    select project_id into v_other_project from public.project_phases where id = new.depends_on_phase_id;
    if v_project is distinct from v_other_project then
      raise exception using errcode = '23514', message = 'Phase dependencies must belong to the same project.';
    end if;
  elsif TG_TABLE_NAME = 'tasks' then
    select workspace_id into v_workspace from public.projects where id = new.project_id;
    if v_workspace is distinct from new.workspace_id then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
    foreach v_member in array array[new.primary_owner_id, new.reviewer_id, new.qa_owner_id, new.blocker_owner_id] loop
      if v_member is not null and not exists(select 1 from public.workspace_members where id = v_member and workspace_id = v_workspace) then
        raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.';
      end if;
    end loop;
    if new.milestone_id is not null and not exists(select 1 from public.milestones where id = new.milestone_id and project_id = new.project_id) then
      raise exception using errcode = '23514', message = 'Milestone must belong to the same project.';
    end if;
    if new.phase_id is not null and not exists(select 1 from public.project_phases where id = new.phase_id and project_id = new.project_id) then
      raise exception using errcode = '23514', message = 'Phase must belong to the same project.';
    end if;
    if new.responsible_role_id is not null and not exists(select 1 from public.project_role_slots where id = new.responsible_role_id and project_id = new.project_id) then
      raise exception using errcode = '23514', message = 'Responsible role must belong to the same project.';
    end if;
  elsif TG_TABLE_NAME = 'task_supporting_roles' then
    select project_id into v_project from public.tasks where id = new.task_id;
    select project_id into v_other_project from public.project_role_slots where id = new.role_slot_id;
    if v_project is distinct from v_other_project then
      raise exception using errcode = '23514', message = 'Supporting role must belong to the same project.';
    end if;
  elsif TG_TABLE_NAME in ('task_supporters','task_dependencies','task_links','task_checkins') then
    select workspace_id into v_workspace from public.tasks where id = new.task_id;
    if TG_TABLE_NAME = 'task_dependencies' then
      select workspace_id into v_other from public.tasks where id = new.depends_on_task_id;
    else
      if TG_TABLE_NAME = 'task_supporters' then v_member := new.member_id;
      elsif TG_TABLE_NAME = 'task_links' then v_member := new.added_by_member_id;
      else v_member := new.author_member_id;
      end if;
      select workspace_id into v_other from public.workspace_members where id = v_member;
    end if;
    if v_workspace is distinct from v_other then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
  elsif TG_TABLE_NAME = 'workspace_invitations' then
    if not exists(select 1 from public.workspace_members where id = new.invited_by_member_id and workspace_id = new.workspace_id) then
      raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.';
    end if;
  elsif TG_TABLE_NAME = 'activity_events' then
    if not exists(select 1 from public.workspace_members where id = new.actor_member_id and workspace_id = new.workspace_id)
      or (new.project_id is not null and not exists(select 1 from public.projects where id = new.project_id and workspace_id = new.workspace_id))
      or (new.task_id is not null and not exists(select 1 from public.tasks where id = new.task_id and workspace_id = new.workspace_id)) then
      raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function cadence_internal.enforce_workspace_boundary() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array[
    'workspaces', 'project_members', 'project_role_slots', 'project_role_assignments',
    'project_phases', 'project_phase_dependencies', 'tasks', 'task_supporting_roles',
    'task_supporters', 'task_dependencies', 'task_links', 'task_checkins',
    'workspace_invitations', 'activity_events'
  ] loop
    execute format('drop trigger if exists cadence_workspace_boundary on public.%I', t);
    execute format('create trigger cadence_workspace_boundary before insert or update on public.%I for each row execute function cadence_internal.enforce_workspace_boundary()', t);
  end loop;
end;
$$;

commit;
