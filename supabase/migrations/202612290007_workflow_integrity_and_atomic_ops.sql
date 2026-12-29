-- Cadence Migration 007: Workflow Integrity, Completion Rules, Phase Cycle Locks & Atomic RPCs
-- Additive, idempotent migration. Run after migrations 001 through 006.
-- Does not reset existing data. Preserves all existing workspaces, members, projects, tasks, and history.

begin;

-- =============================================================================
-- 1. Task Workflow State Machine, Gate Enforcement & Tamper Protection
-- =============================================================================
create or replace function cadence_internal.enforce_task_approval_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_caller_member_id uuid;
  v_ws_role text;
  v_proj_role text;
  v_can_manage boolean := false;
  v_is_transition_allowed boolean := false;
  v_is_owner boolean := false;
  v_is_reviewer boolean := false;
  v_is_supporter boolean := false;
begin
  if v_uid is not null then
    v_caller_member_id := cadence_internal.current_member_id(new.workspace_id);
    if v_caller_member_id is not null then
      select wm.workspace_role into v_ws_role
      from public.workspace_members wm
      where wm.id = v_caller_member_id;

      select pm.project_role into v_proj_role
      from public.project_members pm
      where pm.project_id = new.project_id
        and pm.member_id = v_caller_member_id;
    end if;
    v_can_manage := cadence_internal.can_manage_project(new.project_id);
  end if;

  -- Require eligible project membership for reviewer and QA owner
  if new.reviewer_id is not null and not cadence_internal.is_eligible_project_approver(new.project_id, new.reviewer_id) then
    raise exception 'Reviewer must be an eligible non-viewer project member.' using errcode = '23514';
  end if;

  if new.qa_owner_id is not null and not cadence_internal.is_eligible_project_approver(new.project_id, new.qa_owner_id) then
    raise exception 'QA owner must be an eligible non-viewer project member.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    if v_uid is not null then
      if v_caller_member_id is null or v_ws_role = 'viewer' then
        raise exception 'Read-only viewers and non-members cannot create tasks.' using errcode = '42501';
      end if;
      if new.status not in ('backlog', 'ready', 'in_progress') then
        raise exception 'New tasks must start in Backlog, Ready, or In Progress.' using errcode = '23514';
      end if;
      if not v_can_manage and (new.reviewer_id = v_caller_member_id or new.qa_owner_id = v_caller_member_id) then
        raise exception 'Ordinary project members cannot assign themselves as reviewer or QA owner.' using errcode = '42501';
      end if;
    end if;

    if new.status = 'in_progress' and new.primary_owner_id is null then
      raise exception 'Assign a primary owner before starting work on this task.' using errcode = '23514';
    end if;

    if new.status = 'review' and new.reviewer_id is null then
      raise exception 'Assign an eligible independent reviewer before submitting for Review.' using errcode = '23514';
    end if;

    if new.status = 'qa' and new.qa_owner_id is null then
      raise exception 'Assign an eligible independent QA owner before approving to QA.' using errcode = '23514';
    end if;

    return new;
  end if;

  -- UPDATE checks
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
     and v_uid is not null
     and not v_can_manage then
    raise exception 'Only workspace Admins/Leads or the Project Lead can reassign reviewer or QA owner.' using errcode = '42501';
  end if;

  -- Validate stage prerequisites if owner/reviewer/QA changed while already in a gated stage
  if new.status = 'in_progress' and old.status is distinct from 'in_progress' and new.primary_owner_id is null then
    raise exception 'Assign a primary owner before starting work on this task.' using errcode = '23514';
  end if;

  if new.status is distinct from old.status then
    v_is_transition_allowed := case old.status
      when 'backlog' then new.status in ('ready', 'in_progress')
      when 'ready' then new.status in ('in_progress', 'backlog')
      when 'in_progress' then new.status in ('review', 'ready', 'backlog')
      when 'review' then new.status in ('qa', 'in_progress', 'ready')
      when 'qa' then new.status in ('done', 'in_progress', 'review')
      when 'done' then new.status in ('in_progress', 'qa')
      else false
    end;

    if not v_is_transition_allowed then
      raise exception 'Cannot move task directly from % to %.', old.status, new.status using errcode = '23514';
    end if;

    -- Stage prerequisites (unconditional, including direct SQL writes)
    if new.status = 'in_progress' and old.status in ('backlog', 'ready') and new.primary_owner_id is null then
      raise exception 'Assign a primary owner before starting work on this task.' using errcode = '23514';
    end if;

    if old.status = 'in_progress' and new.status = 'review' and new.reviewer_id is null then
      raise exception 'Assign an eligible independent reviewer before submitting for Review.' using errcode = '23514';
    end if;

    if old.status = 'review' and new.status = 'qa' and new.qa_owner_id is null then
      raise exception 'Assign an eligible independent QA owner before approving to QA.' using errcode = '23514';
    end if;

    if new.status = 'done' then
      if new.is_blocked then
        raise exception 'Cannot mark a blocked task Done. Clear the blocker first.' using errcode = '23514';
      end if;
      if exists (
        select 1
        from public.task_dependencies td
        join public.tasks dep on dep.id = td.depends_on_task_id
        where td.task_id = new.id
          and dep.status <> 'done'
      ) then
        raise exception 'Cannot mark Done while prerequisite tasks remain open.' using errcode = '23514';
      end if;
    end if;

    -- Actor permission gates when called by an authenticated session
    if v_uid is not null then
      if v_caller_member_id is null or v_ws_role = 'viewer' then
        raise exception 'Read-only viewers and non-project members cannot change task status.' using errcode = '42501';
      end if;

      -- Block simultaneous swap-and-approve tampering by non-managers
      if ((old.status = 'review' and new.status = 'qa') or (old.status = 'qa' and new.status = 'done'))
         and (
           new.primary_owner_id is distinct from old.primary_owner_id
           or new.reviewer_id is distinct from old.reviewer_id
           or new.qa_owner_id is distinct from old.qa_owner_id
         )
         and not v_can_manage then
        raise exception 'Cannot modify task owner, reviewer, or QA owner while approving a stage transition.' using errcode = '42501';
      end if;

      v_is_owner := v_caller_member_id in (old.primary_owner_id, new.primary_owner_id);
      v_is_reviewer := v_caller_member_id in (old.reviewer_id, new.reviewer_id);
      v_is_supporter := exists (
        select 1 from public.task_supporters ts
        where ts.task_id = new.id and ts.member_id = v_caller_member_id
      );

      if old.status = 'review' then
        if v_is_owner or v_is_supporter then
          raise exception 'Primary owner or supporting members cannot review their own task.' using errcode = '42501';
        end if;
        if not (
          v_ws_role in ('admin', 'lead')
          or v_proj_role in ('project_lead', 'reviewer')
          or old.reviewer_id = v_caller_member_id
        ) then
          raise exception 'Only an independent assigned reviewer, project reviewer, project lead, or workspace lead/admin can complete review actions.' using errcode = '42501';
        end if;
      elsif old.status = 'qa' or (old.status = 'done' and new.status = 'qa') then
        if v_is_owner or v_is_supporter then
          raise exception 'Primary owner or supporting members cannot complete QA on their own task.' using errcode = '42501';
        end if;
        if v_is_reviewer then
          raise exception 'QA approval must be performed independently of the assigned reviewer.' using errcode = '42501';
        end if;
        if not (
          v_ws_role in ('admin', 'lead')
          or v_proj_role in ('project_lead', 'qa', 'qa_lead')
          or old.qa_owner_id = v_caller_member_id
        ) then
          raise exception 'Only an independent assigned QA owner, QA lead, project lead, or workspace lead/admin can complete QA actions.' using errcode = '42501';
        end if;
      else
        if not cadence_internal.can_mutate_project_tasks(new.project_id) then
          raise exception 'Read-only viewers and non-project members cannot change task status.' using errcode = '42501';
        end if;
      end if;
    end if;

    -- Keep lifecycle timestamps consistent on direct SQL updates as well as RPC calls
    new.status_changed_at := coalesce(new.status_changed_at, now());
    if new.status = 'done' and new.completed_at is null then
      new.completed_at := now();
    elsif old.status = 'done' and new.status <> 'done' then
      new.completed_at := null;
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function cadence_internal.enforce_task_approval_integrity() from public, anon;

drop trigger if exists tasks_approval_integrity_trg on public.tasks;
create trigger tasks_approval_integrity_trg
  before insert or update on public.tasks
  for each row execute function cadence_internal.enforce_task_approval_integrity();

-- =============================================================================
-- 2. Phase & Project Completion Integrity + Auto-Reopen on Task Reopen/Addition
-- =============================================================================
create or replace function cadence_internal.enforce_phase_completion_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total_tasks integer;
  v_open_tasks integer;
begin
  if new.status = 'completed' then
    select
      count(*)::integer,
      count(*) filter (where t.status <> 'done')::integer
    into v_total_tasks, v_open_tasks
    from public.tasks t
    where t.phase_id = new.id;

    if v_open_tasks > 0 then
      raise exception 'Cannot mark phase Completed while tasks in this phase remain unfinished.' using errcode = '23514';
    end if;

    if v_total_tasks = 0 then
      raise exception 'Add and complete at least one task before marking a phase Completed.' using errcode = '23514';
    end if;

    if exists (
      select 1
      from public.project_phase_dependencies d
      join public.project_phases prereq on prereq.id = d.depends_on_phase_id
      where d.phase_id = new.id
        and prereq.status <> 'completed'
    ) then
      raise exception 'Cannot mark phase Completed while prerequisite phases remain incomplete.' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function cadence_internal.enforce_phase_completion_integrity() from public, anon, authenticated;

drop trigger if exists project_phases_completion_integrity_trg on public.project_phases;
create trigger project_phases_completion_integrity_trg
  before insert or update on public.project_phases
  for each row execute function cadence_internal.enforce_phase_completion_integrity();

create or replace function cadence_internal.enforce_project_completion_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'completed' then
    if exists (
      select 1 from public.tasks t where t.project_id = new.id and t.status <> 'done'
    ) then
      raise exception 'Cannot mark project Completed while open tasks remain.' using errcode = '23514';
    end if;

    if exists (
      select 1 from public.project_phases ph where ph.project_id = new.id and ph.status <> 'completed'
    ) then
      raise exception 'Cannot mark project Completed while phases remain incomplete.' using errcode = '23514';
    end if;

    if not exists (
      select 1 from public.tasks t where t.project_id = new.id
    ) then
      raise exception 'Add and complete at least one task before marking a project Completed.' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function cadence_internal.enforce_project_completion_integrity() from public, anon, authenticated;

drop trigger if exists projects_completion_integrity_trg on public.projects;
create trigger projects_completion_integrity_trg
  before insert or update on public.projects
  for each row execute function cadence_internal.enforce_project_completion_integrity();

-- Automatically reopen a completed phase or project when a task is reopened or added/moved in as incomplete.
-- SECURITY DEFINER is required so ordinary members reopening a task do not fail column/RLS checks on project_phases/projects.
create or replace function cadence_internal.sync_phase_and_project_on_task_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status <> 'done' and (
    tg_op = 'INSERT'
    or old.status = 'done'
    or new.phase_id is distinct from old.phase_id
  ) then
    if new.phase_id is not null then
      update public.project_phases
      set status = 'active', updated_at = now()
      where id = new.phase_id
        and status = 'completed';
    end if;

    update public.projects
    set status = 'active', updated_at = now()
    where id = new.project_id
      and status = 'completed';
  end if;

  return new;
end;
$$;

revoke execute on function cadence_internal.sync_phase_and_project_on_task_change() from public, anon, authenticated;

drop trigger if exists tasks_sync_completion_trg on public.tasks;
create trigger tasks_sync_completion_trg
  after insert or update on public.tasks
  for each row execute function cadence_internal.sync_phase_and_project_on_task_change();

-- =============================================================================
-- 3. Phase Dependency Validity & Concurrent Cycle Protection
-- =============================================================================
create or replace function cadence_internal.enforce_phase_dependency_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project_id uuid;
  v_dep_project_id uuid;
  v_phase_status text;
  v_dep_status text;
  v_has_cycle boolean := false;
begin
  if new.phase_id = new.depends_on_phase_id then
    raise exception 'A phase cannot depend on itself.' using errcode = '23514';
  end if;

  select ph.project_id, ph.status into v_project_id, v_phase_status
  from public.project_phases ph
  where ph.id = new.phase_id;

  select ph.project_id, ph.status into v_dep_project_id, v_dep_status
  from public.project_phases ph
  where ph.id = new.depends_on_phase_id;

  if v_project_id is null or v_dep_project_id is null or v_project_id is distinct from v_dep_project_id then
    raise exception 'Phase dependencies must belong to the same project.' using errcode = '23514';
  end if;

  -- Serialize all dependency mutations for this project to prevent concurrent race cycles
  perform pg_advisory_xact_lock(hashtextextended('cadence_phase_dep:' || v_project_id::text, 0));

  -- Adding new.phase_id -> new.depends_on_phase_id creates a cycle iff new.phase_id is reachable from new.depends_on_phase_id
  with recursive reach(curr_id, path) as (
    select d.depends_on_phase_id, array[new.depends_on_phase_id, d.depends_on_phase_id]
    from public.project_phase_dependencies d
    join public.project_phases ph on ph.id = d.phase_id
    where ph.project_id = v_project_id
      and d.phase_id = new.depends_on_phase_id
      and not (tg_op = 'UPDATE' and d.phase_id = old.phase_id and d.depends_on_phase_id = old.depends_on_phase_id)
    union all
    select d.depends_on_phase_id, r.path || d.depends_on_phase_id
    from reach r
    join public.project_phase_dependencies d on d.phase_id = r.curr_id
    join public.project_phases ph on ph.id = d.phase_id
    where ph.project_id = v_project_id
      and not (tg_op = 'UPDATE' and d.phase_id = old.phase_id and d.depends_on_phase_id = old.depends_on_phase_id)
      and not (d.depends_on_phase_id = any(r.path))
  )
  select exists (
    select 1 from reach where curr_id = new.phase_id
  ) into v_has_cycle;

  if v_has_cycle then
    raise exception 'Circular phase dependency is not allowed.' using errcode = '23514';
  end if;

  if v_phase_status = 'completed' and v_dep_status <> 'completed' then
    raise exception 'A completed phase cannot depend on an incomplete phase.' using errcode = '23514';
  end if;

  return new;
end;
$$;

revoke execute on function cadence_internal.enforce_phase_dependency_integrity() from public, anon, authenticated;

drop trigger if exists project_phase_dependencies_integrity_trg on public.project_phase_dependencies;
create trigger project_phase_dependencies_integrity_trg
  before insert or update on public.project_phase_dependencies
  for each row execute function cadence_internal.enforce_phase_dependency_integrity();

-- =============================================================================
-- 4. Atomic Operations (SECURITY INVOKER RPCs under caller RLS)
-- =============================================================================

-- 4.1 Atomic project creation (project + creator project_lead + 7 role slots + assignment + activity)
create or replace function public.cadence_create_project(
  p_key text,
  p_name text,
  p_summary text,
  p_target_date date default null
)
returns public.projects
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_member_id uuid;
  v_key text := upper(btrim(coalesce(p_key, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_summary text := btrim(coalesce(p_summary, ''));
  v_project public.projects%rowtype;
  v_lead_slot_id uuid;
begin
  select wm.workspace_id, wm.id into v_workspace_id, v_member_id
  from public.workspace_members wm
  where wm.auth_user_id = (select auth.uid())
  limit 1;

  if v_workspace_id is null or v_member_id is null then
    raise exception 'No accessible workspace found for your account.' using errcode = '42501';
  end if;

  if not cadence_internal.is_workspace_admin_or_lead(v_workspace_id) then
    raise exception 'Only workspace Admins or Leads can create projects.' using errcode = '42501';
  end if;

  if v_key !~ '^[A-Z0-9]{2,8}$' then
    raise exception 'Project key must be 2 to 8 letters or numbers.' using errcode = '22023';
  end if;

  if char_length(v_name) not between 2 and 80 then
    raise exception 'Project name must be 2 to 80 characters.' using errcode = '22023';
  end if;

  if char_length(v_summary) not between 4 and 400 then
    raise exception 'Project summary must be 4 to 400 characters.' using errcode = '22023';
  end if;

  insert into public.projects (workspace_id, key, name, summary, status, target_date, is_demo)
  values (v_workspace_id, v_key, v_name, v_summary, 'active', p_target_date, false)
  returning * into v_project;

  insert into public.project_members (project_id, member_id, project_role)
  values (v_project.id, v_member_id, 'project_lead');

  insert into public.project_role_slots (workspace_id, project_id, name, slug, display_order, is_default_slot)
  values
    (v_workspace_id, v_project.id, 'Project Lead', 'project_lead', 0, true),
    (v_workspace_id, v_project.id, 'Frontend', 'frontend', 1, true),
    (v_workspace_id, v_project.id, 'Backend', 'backend', 2, true),
    (v_workspace_id, v_project.id, 'Database', 'database', 3, true),
    (v_workspace_id, v_project.id, 'QA', 'qa', 4, true),
    (v_workspace_id, v_project.id, 'Flexible', 'flexible', 5, true),
    (v_workspace_id, v_project.id, 'Designer', 'designer', 6, true);

  select id into v_lead_slot_id
  from public.project_role_slots
  where project_id = v_project.id and slug = 'project_lead'
  limit 1;

  if v_lead_slot_id is not null then
    insert into public.project_role_assignments (role_slot_id, project_id, member_id)
    values (v_lead_slot_id, v_project.id, v_member_id);
  end if;

  insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
  values (
    v_workspace_id,
    v_project.id,
    v_member_id,
    'project_created',
    format('Created project %s: %s.', v_project.key, v_project.name),
    '{}'::jsonb
  );

  return v_project;
end;
$$;

revoke all on function public.cadence_create_project(text, text, text, date) from public, anon, authenticated;
grant execute on function public.cadence_create_project(text, text, text, date) to authenticated;

-- 4.2 Atomic member assignment to a responsibility slot (never escalates permissions)
create or replace function public.cadence_assign_member_to_role_slot(
  p_project_id uuid,
  p_slot_id uuid,
  p_member_id uuid
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_project_key text;
  v_slot_name text;
  v_member_name text;
  v_member_ws_role text;
  v_actor_member_id uuid;
  v_safe_role text;
begin
  if not cadence_internal.can_manage_project(p_project_id) then
    raise exception 'Only workspace Admins/Leads or the Project Lead can assign project roles.' using errcode = '42501';
  end if;

  select p.workspace_id, p.key into v_workspace_id, v_project_key
  from public.projects p
  where p.id = p_project_id;

  if v_workspace_id is null then
    raise exception 'Project not found.' using errcode = '22023';
  end if;

  select prs.name into v_slot_name
  from public.project_role_slots prs
  where prs.id = p_slot_id and prs.project_id = p_project_id;

  if v_slot_name is null then
    raise exception 'Project role slot not found.' using errcode = '22023';
  end if;

  select wm.display_name, wm.workspace_role into v_member_name, v_member_ws_role
  from public.workspace_members wm
  where wm.id = p_member_id and wm.workspace_id = v_workspace_id;

  if v_member_name is null then
    raise exception 'Workspace member not found in this workspace.' using errcode = '22023';
  end if;

  insert into public.project_role_assignments (role_slot_id, project_id, member_id)
  values (p_slot_id, p_project_id, p_member_id)
  on conflict (role_slot_id, member_id) do nothing;

  if not exists (
    select 1 from public.project_members pm
    where pm.project_id = p_project_id and pm.member_id = p_member_id
  ) then
    v_safe_role := case when v_member_ws_role = 'viewer' then 'stakeholder' else 'flexible' end;
    insert into public.project_members (project_id, member_id, project_role)
    values (p_project_id, p_member_id, v_safe_role)
    on conflict (project_id, member_id) do nothing;
  end if;

  v_actor_member_id := cadence_internal.current_member_id(v_workspace_id);
  if v_actor_member_id is not null then
    insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
    values (
      v_workspace_id,
      p_project_id,
      v_actor_member_id,
      'role_assigned',
      format('Assigned %s to %s on %s.', v_member_name, v_slot_name, v_project_key),
      jsonb_build_object('roleSlotId', p_slot_id, 'memberId', p_member_id)
    );
  end if;

  return p_slot_id;
end;
$$;

revoke all on function public.cadence_assign_member_to_role_slot(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.cadence_assign_member_to_role_slot(uuid, uuid, uuid) to authenticated;

-- 4.3 Atomic deliberate assignment of selected waiting tasks for a role slot
create or replace function public.cadence_assign_role_slot_tasks(
  p_project_id uuid,
  p_slot_id uuid,
  p_member_id uuid,
  p_task_ids uuid[]
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_slot_name text;
  v_member_name text;
  v_member_ws_role text;
  v_actor_member_id uuid;
  v_updated_count integer := 0;
begin
  if not cadence_internal.can_manage_project(p_project_id) then
    raise exception 'Only workspace Admins/Leads or the Project Lead can assign tasks for a role.' using errcode = '42501';
  end if;

  if p_task_ids is null or cardinality(p_task_ids) = 0 then
    raise exception 'Select at least one waiting task to assign.' using errcode = '22023';
  end if;

  select p.workspace_id into v_workspace_id
  from public.projects p
  where p.id = p_project_id;

  select prs.name into v_slot_name
  from public.project_role_slots prs
  where prs.id = p_slot_id and prs.project_id = p_project_id;

  if v_workspace_id is null or v_slot_name is null then
    raise exception 'Project or role slot not found.' using errcode = '22023';
  end if;

  select wm.display_name, wm.workspace_role into v_member_name, v_member_ws_role
  from public.workspace_members wm
  where wm.id = p_member_id and wm.workspace_id = v_workspace_id;

  if v_member_name is null then
    raise exception 'Selected member was not found in this workspace.' using errcode = '22023';
  end if;

  if v_member_ws_role = 'viewer' then
    raise exception 'Read-only viewers cannot own tasks.' using errcode = '23514';
  end if;

  if not exists (
    select 1 from public.project_members pm
    where pm.project_id = p_project_id and pm.member_id = p_member_id
  ) then
    insert into public.project_members (project_id, member_id, project_role)
    values (p_project_id, p_member_id, 'flexible')
    on conflict (project_id, member_id) do nothing;
  end if;

  if exists (
    select 1 from public.tasks t
    where t.id = any(p_task_ids)
      and t.project_id = p_project_id
      and t.responsible_role_id = p_slot_id
      and t.primary_owner_id is null
      and t.status <> 'done'
      and (t.reviewer_id = p_member_id or t.qa_owner_id = p_member_id)
  ) then
    raise exception 'One or more selected tasks already assign % as Reviewer or QA Owner. Reassign that gate first to preserve independent approval.', v_member_name using errcode = '23514';
  end if;

  update public.tasks
  set primary_owner_id = p_member_id, updated_at = now()
  where id = any(p_task_ids)
    and project_id = p_project_id
    and responsible_role_id = p_slot_id
    and primary_owner_id is null
    and status <> 'done';

  get diagnostics v_updated_count = row_count;

  v_actor_member_id := cadence_internal.current_member_id(v_workspace_id);
  if v_actor_member_id is not null and v_updated_count > 0 then
    insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
    values (
      v_workspace_id,
      p_project_id,
      v_actor_member_id,
      'task_updated',
      format('Assigned %s waiting %s task(s) to %s.', v_updated_count, v_slot_name, v_member_name),
      jsonb_build_object('roleSlotId', p_slot_id, 'memberId', p_member_id, 'assignedCount', v_updated_count)
    );
  end if;

  return v_updated_count;
end;
$$;

revoke all on function public.cadence_assign_role_slot_tasks(uuid, uuid, uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.cadence_assign_role_slot_tasks(uuid, uuid, uuid, uuid[]) to authenticated;

-- 4.4 Atomic phase create/update + dependencies + activity
create or replace function public.cadence_save_project_phase(
  p_project_id uuid,
  p_phase_id uuid,
  p_title text,
  p_objective text,
  p_estimated_timespan text,
  p_start_date date,
  p_target_date date,
  p_priority text,
  p_status text,
  p_depends_on_phase_ids uuid[]
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_project_key text;
  v_actor_member_id uuid;
  v_phase_id uuid;
  v_next_order integer;
  v_dep_id uuid;
  v_action text;
  v_summary text;
begin
  if not cadence_internal.can_manage_project(p_project_id) then
    raise exception 'Only workspace Admins/Leads or the Project Lead can manage project phases.' using errcode = '42501';
  end if;

  select p.workspace_id, p.key into v_workspace_id, v_project_key
  from public.projects p
  where p.id = p_project_id;

  if v_workspace_id is null then
    raise exception 'Project not found.' using errcode = '22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('cadence_phase_dep:' || p_project_id::text, 0));

  if p_phase_id is null then
    select coalesce(max(display_order), -1) + 1 into v_next_order
    from public.project_phases
    where project_id = p_project_id;

    insert into public.project_phases (
      workspace_id, project_id, title, objective, estimated_timespan,
      start_date, target_date, priority, status, display_order
    )
    values (
      v_workspace_id,
      p_project_id,
      btrim(p_title),
      coalesce(btrim(p_objective), ''),
      coalesce(btrim(p_estimated_timespan), ''),
      p_start_date,
      p_target_date,
      coalesce(p_priority, 'medium'),
      coalesce(p_status, 'planned'),
      v_next_order
    )
    returning id into v_phase_id;

    v_action := 'phase_created';
    v_summary := format('Created phase "%s" on %s.', btrim(p_title), v_project_key);
  else
    update public.project_phases
    set
      title = coalesce(nullif(btrim(p_title), ''), title),
      objective = coalesce(btrim(p_objective), objective),
      estimated_timespan = coalesce(btrim(p_estimated_timespan), estimated_timespan),
      start_date = p_start_date,
      target_date = p_target_date,
      priority = coalesce(p_priority, priority),
      status = coalesce(p_status, status),
      updated_at = now()
    where id = p_phase_id and project_id = p_project_id
    returning id into v_phase_id;

    if v_phase_id is null then
      raise exception 'Project phase not found.' using errcode = '22023';
    end if;

    v_action := 'phase_updated';
    v_summary := format('Updated phase "%s" on %s.', btrim(p_title), v_project_key);
  end if;

  if p_depends_on_phase_ids is not null then
    delete from public.project_phase_dependencies where phase_id = v_phase_id;
    foreach v_dep_id in array p_depends_on_phase_ids loop
      if v_dep_id is not null then
        insert into public.project_phase_dependencies (phase_id, depends_on_phase_id)
        values (v_phase_id, v_dep_id)
        on conflict (phase_id, depends_on_phase_id) do nothing;
      end if;
    end loop;
  end if;

  v_actor_member_id := cadence_internal.current_member_id(v_workspace_id);
  if v_actor_member_id is not null then
    insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
    values (
      v_workspace_id,
      p_project_id,
      v_actor_member_id,
      v_action,
      v_summary,
      jsonb_build_object('phaseId', v_phase_id)
    );
  end if;

  return v_phase_id;
end;
$$;

revoke all on function public.cadence_save_project_phase(uuid, uuid, text, text, text, date, date, text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.cadence_save_project_phase(uuid, uuid, text, text, text, date, date, text, text, uuid[]) to authenticated;

-- 4.5 Atomic phase reorder
create or replace function public.cadence_reorder_project_phases(
  p_project_id uuid,
  p_phase_ids uuid[]
)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_project_key text;
  v_actor_member_id uuid;
  v_invalid_count integer;
begin
  if not cadence_internal.can_manage_project(p_project_id) then
    raise exception 'Only workspace Admins/Leads or the Project Lead can reorder project phases.' using errcode = '42501';
  end if;

  select p.workspace_id, p.key into v_workspace_id, v_project_key
  from public.projects p
  where p.id = p_project_id;

  if v_workspace_id is null then
    raise exception 'Project not found.' using errcode = '22023';
  end if;

  select count(*)::integer into v_invalid_count
  from unnest(p_phase_ids) as x(phase_id)
  where not exists (
    select 1 from public.project_phases ph
    where ph.id = x.phase_id and ph.project_id = p_project_id
  );

  if v_invalid_count > 0 then
    raise exception 'All phases in reorder list must belong to this project.' using errcode = '22023';
  end if;

  update public.project_phases ph
  set display_order = ord.pos - 1, updated_at = now()
  from unnest(p_phase_ids) with ordinality as ord(phase_id, pos)
  where ph.id = ord.phase_id
    and ph.project_id = p_project_id;

  v_actor_member_id := cadence_internal.current_member_id(v_workspace_id);
  if v_actor_member_id is not null then
    insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
    values (
      v_workspace_id,
      p_project_id,
      v_actor_member_id,
      'phases_reordered',
      format('Reordered roadmap phases on %s.', v_project_key),
      '{}'::jsonb
    );
  end if;
end;
$$;

revoke all on function public.cadence_reorder_project_phases(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.cadence_reorder_project_phases(uuid, uuid[]) to authenticated;

-- 4.6 Atomic task transition + activity event
create or replace function public.cadence_transition_task(
  p_task_id uuid,
  p_target_status text,
  p_note text default ''
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_task public.tasks%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
  v_requires_note boolean;
  v_action text;
  v_summary text;
  v_actor_member_id uuid;
  v_now timestamptz := now();
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'Task not found.' using errcode = '22023';
  end if;

  v_requires_note :=
    (v_task.status = 'review' and p_target_status in ('in_progress', 'ready'))
    or (v_task.status = 'qa' and p_target_status in ('in_progress', 'review'))
    or (v_task.status = 'done' and p_target_status in ('in_progress', 'qa'));

  if v_requires_note and char_length(v_note) < 4 then
    raise exception 'A brief reason (at least 4 characters) is required for this transition.' using errcode = '22023';
  end if;

  update public.tasks
  set
    status = p_target_status,
    status_changed_at = v_now,
    completed_at = case
      when p_target_status = 'done' then v_now
      when v_task.status = 'done' then null
      else v_task.completed_at
    end,
    updated_at = v_now
  where id = p_task_id;

  v_action := case
    when v_task.status = 'review' and p_target_status = 'qa' then 'review_approved'
    when v_task.status = 'review' and p_target_status in ('in_progress', 'ready') then 'review_changes_requested'
    when v_task.status = 'qa' and p_target_status = 'done' then 'qa_passed'
    when v_task.status = 'qa' and p_target_status in ('in_progress', 'review') then 'qa_rejected'
    else 'status_changed'
  end;

  v_summary := case v_action
    when 'review_changes_requested' then format('Requested changes on %s (returned to %s): %s', v_task.key, p_target_status, v_note)
    when 'review_approved' then format('Approved %s from Review to QA%s', v_task.key, case when v_note <> '' then ': ' || v_note else '.' end)
    when 'qa_rejected' then format('Rejected %s from QA back to %s: %s', v_task.key, p_target_status, v_note)
    when 'qa_passed' then format('Passed QA on %s and marked Done%s', v_task.key, case when v_note <> '' then ': ' || v_note else '.' end)
    else format('Moved %s from %s to %s%s', v_task.key, v_task.status, p_target_status, case when v_note <> '' then ': ' || v_note else '.' end)
  end;

  v_actor_member_id := cadence_internal.current_member_id(v_task.workspace_id);
  if v_actor_member_id is not null then
    insert into public.activity_events (workspace_id, project_id, task_id, actor_member_id, action, summary, metadata)
    values (
      v_task.workspace_id,
      v_task.project_id,
      p_task_id,
      v_actor_member_id,
      v_action,
      v_summary,
      jsonb_build_object('from', v_task.status, 'to', p_target_status, 'note', nullif(v_note, ''))
    );
  end if;

  return p_task_id;
end;
$$;

revoke all on function public.cadence_transition_task(uuid, text, text) from public, anon, authenticated;
grant execute on function public.cadence_transition_task(uuid, text, text) to authenticated;

commit;
