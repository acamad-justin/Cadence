-- Cadence Migration 010: Guided Project Launch, Dependency Enforcement, Review Submission Integrity & Project Templates
-- Additive, idempotent migration. Apply after migrations 001 through 009.
-- Does not reset existing data or alter previously applied migrations.

begin;

-- =============================================================================
-- 1. Project Launch Lifecycle & Evidence Policy Columns
-- =============================================================================
alter table public.projects
  add column if not exists lifecycle_stage text not null default 'planning'
    check (lifecycle_stage in ('planning', 'ready_to_launch', 'active', 'completed')),
  add column if not exists setup_step text not null default 'details'
    check (setup_step in ('details', 'responsibilities', 'phases', 'tasks', 'readiness', 'launch')),
  add column if not exists setup_completed_at timestamptz,
  add column if not exists require_review_evidence boolean not null default false;

-- Safe backfill: existing projects that already have tasks or are completed/archived
-- are treated as already launched so they are never forced back through setup.
update public.projects p
set
  setup_completed_at = coalesce(p.setup_completed_at, p.updated_at, p.created_at, now()),
  setup_step = 'launch',
  lifecycle_stage = case
    when p.status = 'completed' then 'completed'
    else 'active'
  end
where p.setup_completed_at is null
  and (
    p.status in ('completed', 'archived')
    or exists (select 1 from public.tasks t where t.project_id = p.id)
  );

revoke update on public.projects from public, anon, authenticated;
grant update (
  name,
  summary,
  status,
  target_date,
  lifecycle_stage,
  setup_step,
  setup_completed_at,
  require_review_evidence,
  updated_at
) on public.projects to authenticated;

-- Update cadence_create_project to initialize launch lifecycle cleanly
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

  insert into public.projects (
    workspace_id,
    key,
    name,
    summary,
    status,
    target_date,
    lifecycle_stage,
    setup_step,
    setup_completed_at,
    require_review_evidence,
    is_demo
  )
  values (
    v_workspace_id,
    v_key,
    v_name,
    v_summary,
    'active',
    p_target_date,
    'planning',
    'details',
    null,
    false,
    false
  )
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

-- =============================================================================
-- 2. Strict Prerequisite Dependency Enforcement on Task Workflow Transitions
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
  v_open_dep_keys text;
  v_allow_dep_override boolean := coalesce(current_setting('cadence.dependency_override', true), '') = 'true';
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
    v_can_manage := coalesce(cadence_internal.can_manage_project(new.project_id), false);
  end if;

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

    if new.status = 'in_progress' and old.status in ('backlog', 'ready') and new.primary_owner_id is null then
      raise exception 'Assign a primary owner before starting work on this task.' using errcode = '23514';
    end if;

    if old.status = 'in_progress' and new.status = 'review' and new.reviewer_id is null then
      raise exception 'Assign an eligible independent reviewer before submitting for Review.' using errcode = '23514';
    end if;

    if old.status = 'review' and new.status = 'qa' and new.qa_owner_id is null then
      raise exception 'Assign an eligible independent QA owner before approving to QA.' using errcode = '23514';
    end if;

    -- Prerequisite dependency checks across all forward execution stages.
    select string_agg(dep.key, ', ' order by dep.key)
      into v_open_dep_keys
    from public.task_dependencies td
    join public.tasks dep on dep.id = td.depends_on_task_id
    where td.task_id = new.id
      and dep.status <> 'done';

    if v_open_dep_keys is not null then
      if old.status = 'review' and new.status = 'qa' then
        raise exception 'Cannot approve to QA while prerequisite tasks remain open: %.', v_open_dep_keys using errcode = '23514';
      end if;

      if new.status = 'done' then
        raise exception 'Cannot mark Done while prerequisite tasks remain open: %.', v_open_dep_keys using errcode = '23514';
      end if;

      if (old.status in ('backlog', 'ready') and new.status = 'in_progress')
         or (old.status = 'in_progress' and new.status = 'review') then
        if not (v_allow_dep_override and (v_uid is null or v_can_manage)) then
          raise exception 'Waiting on prerequisite task(s): %. Complete prerequisites first or request a documented manager override.', v_open_dep_keys using errcode = '23514';
        end if;
      end if;
    end if;

    if new.status = 'done' and new.is_blocked then
      raise exception 'Cannot mark a blocked task Done. Clear the blocker first.' using errcode = '23514';
    end if;

    if v_uid is not null then
      if v_caller_member_id is null or v_ws_role = 'viewer' then
        raise exception 'Read-only viewers and non-project members cannot change task status.' using errcode = '42501';
      end if;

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

-- =============================================================================
-- 3. Replace cadence_transition_task (drop 3-arg to avoid PostgREST overload ambiguity)
-- =============================================================================
drop function if exists public.cadence_transition_task(uuid, text, text);
drop function if exists public.cadence_transition_task(uuid, text, text, boolean, text);

create or replace function public.cadence_transition_task(
  p_task_id uuid,
  p_target_status text,
  p_note text default '',
  p_allow_dependency_override boolean default false,
  p_submission_summary text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.tasks%rowtype;
  v_project public.projects%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
  v_submission_summary text := btrim(coalesce(nullif(btrim(coalesce(p_submission_summary, '')), ''), v_note));
  v_requires_note boolean;
  v_action text;
  v_summary text;
  v_actor_member_id uuid;
  v_is_override boolean := false;
  v_is_dep_override boolean := false;
  v_can_manage boolean := false;
  v_open_dep_keys text;
  v_link_count integer := 0;
  v_now timestamptz := now();
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'Task not found.' using errcode = '22023';
  end if;

  select * into v_project from public.projects where id = v_task.project_id;
  if not found then
    raise exception 'Project not found.' using errcode = '22023';
  end if;

  if v_task.status = p_target_status then
    raise exception 'Task is already in this status.' using errcode = '22023';
  end if;

  v_actor_member_id := cadence_internal.current_member_id(v_task.workspace_id);
  if auth.uid() is null or v_actor_member_id is null
     or not coalesce(cadence_internal.can_mutate_project_tasks(v_task.project_id), false) then
    raise exception 'Only eligible project members may change task status.' using errcode = '42501';
  end if;

  v_can_manage := coalesce(cadence_internal.can_manage_project(v_task.project_id), false);

  -- Preserve Migration 008 actor checks
  if v_task.status = 'review' then
    if v_task.reviewer_id is distinct from v_actor_member_id then
      raise exception 'Only the assigned reviewer may complete review actions.' using errcode = '42501';
    end if;
  elsif v_task.status = 'qa' or (v_task.status = 'done' and p_target_status = 'qa') then
    if v_task.qa_owner_id is distinct from v_actor_member_id then
      raise exception 'Only the assigned QA owner may complete QA actions.' using errcode = '42501';
    end if;
  else
    if v_task.primary_owner_id is distinct from v_actor_member_id then
      if not v_can_manage then
        raise exception 'Only the primary owner or a project manager may change work status.' using errcode = '42501';
      end if;
      v_is_override := v_task.primary_owner_id is not null;
    end if;
  end if;

  -- Check prerequisite tasks
  select string_agg(dep.key, ', ' order by dep.key)
    into v_open_dep_keys
  from public.task_dependencies td
  join public.tasks dep on dep.id = td.depends_on_task_id
  where td.task_id = p_task_id
    and dep.status <> 'done';

  if v_open_dep_keys is not null then
    if v_task.status = 'review' and p_target_status = 'qa' then
      raise exception 'Cannot approve to QA while prerequisite tasks remain open: %.', v_open_dep_keys using errcode = '23514';
    end if;

    if p_target_status = 'done' then
      raise exception 'Cannot mark Done while prerequisite tasks remain open: %.', v_open_dep_keys using errcode = '23514';
    end if;

    if (v_task.status in ('backlog', 'ready') and p_target_status = 'in_progress')
       or (v_task.status = 'in_progress' and p_target_status = 'review') then
      if not coalesce(p_allow_dependency_override, false) then
        raise exception 'Waiting on prerequisite task(s): %. Complete prerequisites first or use an audited manager override.', v_open_dep_keys using errcode = '23514';
      end if;
      if not v_can_manage then
        raise exception 'Only a project manager can override open prerequisites for parallel work.' using errcode = '42501';
      end if;
      if char_length(v_note) < 4 then
        raise exception 'Provide a brief reason (at least 4 characters) to override open prerequisites.' using errcode = '22023';
      end if;
      v_is_dep_override := true;
    end if;
  end if;

  -- Submit for Review requires a meaningful submission summary and optional project-enforced evidence link
  if v_task.status = 'in_progress' and p_target_status = 'review' then
    if char_length(v_submission_summary) < 4 then
      raise exception 'Add a brief submission summary (at least 4 characters) before submitting for Review.' using errcode = '22023';
    end if;

    if v_project.require_review_evidence then
      select count(*)::integer into v_link_count
      from public.task_links
      where task_id = p_task_id;

      if v_link_count = 0 then
        raise exception 'This project requires at least one evidence link (PR, document, design, or URL) before submitting for Review.' using errcode = '23514';
      end if;
    end if;
  end if;

  v_requires_note := v_is_override or v_is_dep_override
    or (v_task.status = 'review' and p_target_status in ('in_progress', 'ready'))
    or (v_task.status = 'qa' and p_target_status in ('in_progress', 'review'))
    or (v_task.status = 'done' and p_target_status in ('in_progress', 'qa'));

  if v_requires_note and char_length(v_note) < 4 then
    raise exception 'A brief reason (at least 4 characters) is required for this transition.' using errcode = '22023';
  end if;

  if v_is_dep_override then
    perform set_config('cadence.dependency_override', 'true', true);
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

  if v_task.status = 'in_progress' and p_target_status = 'review' then
    insert into public.task_checkins (
      task_id,
      author_member_id,
      summary,
      next_action,
      evidence_url,
      flagged_blocker
    )
    values (
      p_task_id,
      v_actor_member_id,
      left(v_submission_summary, 800),
      'Review submitted work.',
      null,
      false
    );
  end if;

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

  if v_is_dep_override then
    v_summary := format('Dependency override (open: %s): %s', v_open_dep_keys, v_summary);
  elsif v_is_override then
    v_summary := format('Lead override on behalf of assigned owner: %s', v_summary);
  end if;

  insert into public.activity_events (workspace_id, project_id, task_id, actor_member_id, action, summary, metadata)
  values (
    v_task.workspace_id,
    v_task.project_id,
    p_task_id,
    v_actor_member_id,
    v_action,
    v_summary,
    jsonb_build_object(
      'from', v_task.status,
      'to', p_target_status,
      'note', nullif(v_note, ''),
      'submission_summary', case when v_task.status = 'in_progress' and p_target_status = 'review' then v_submission_summary else null end,
      'is_override', v_is_override,
      'dependency_override', v_is_dep_override,
      'blocking_keys', v_open_dep_keys,
      'assigned_owner_id', v_task.primary_owner_id
    )
  );

  return p_task_id;
end;
$$;

revoke all on function public.cadence_transition_task(uuid, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.cadence_transition_task(uuid, text, text, boolean, text) to authenticated;

-- =============================================================================
-- 4. Reusable Project Templates & Atomic Plan Import RPC
-- =============================================================================
create table if not exists public.project_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 100),
  description text not null default '' check (char_length(description) <= 500),
  source_project_id uuid references public.projects(id) on delete set null,
  plan_json jsonb not null,
  created_by_member_id uuid references public.workspace_members(id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists project_templates_workspace_created_idx
  on public.project_templates (workspace_id, created_at desc);

alter table public.project_templates enable row level security;

revoke all on public.project_templates from public, anon, authenticated;
grant select, insert, update, delete on public.project_templates to authenticated;

drop policy if exists project_templates_select on public.project_templates;
create policy project_templates_select on public.project_templates
  for select to authenticated
  using (cadence_internal.is_workspace_member(workspace_id));

drop policy if exists project_templates_insert on public.project_templates;
create policy project_templates_insert on public.project_templates
  for insert to authenticated
  with check (cadence_internal.is_workspace_admin_or_lead(workspace_id));

drop policy if exists project_templates_update on public.project_templates;
create policy project_templates_update on public.project_templates
  for update to authenticated
  using (cadence_internal.is_workspace_admin_or_lead(workspace_id))
  with check (cadence_internal.is_workspace_admin_or_lead(workspace_id));

drop policy if exists project_templates_delete on public.project_templates;
create policy project_templates_delete on public.project_templates
  for delete to authenticated
  using (cadence_internal.is_workspace_admin_or_lead(workspace_id));

-- Extend cross-workspace boundary trigger for project_templates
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
  elsif TG_TABLE_NAME = 'project_templates' then
    if new.source_project_id is not null and not exists (
      select 1 from public.projects where id = new.source_project_id and workspace_id = new.workspace_id
    ) then
      raise exception using errcode = '23514', message = 'Template source project must belong to the same workspace.';
    end if;
    if new.created_by_member_id is not null and not exists (
      select 1 from public.workspace_members where id = new.created_by_member_id and workspace_id = new.workspace_id
    ) then
      raise exception using errcode = '23514', message = 'Template creator must belong to the same workspace.';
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

drop trigger if exists cadence_workspace_boundary on public.project_templates;
create trigger cadence_workspace_boundary
  before insert or update on public.project_templates
  for each row execute function cadence_internal.enforce_workspace_boundary();

-- Atomic plan import / template application (creates fresh project-specific IDs, never copies real people)
create or replace function public.cadence_apply_project_plan(
  p_project_id uuid,
  p_plan jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_project_key text;
  v_actor_member_id uuid;
  v_role jsonb;
  v_phase jsonb;
  v_task jsonb;
  v_slot_id uuid;
  v_slot_name text;
  v_slot_slug text;
  v_next_slot_order integer := 0;
  v_next_phase_order integer := 0;
  v_next_task_seq integer := 1;
  v_max_key_seq integer := 0;
  v_phase_id uuid;
  v_dep_title text;
  v_dep_phase_id uuid;
  v_task_id uuid;
  v_task_key text;
  v_dep_task_id uuid;
  v_support_name text;
  v_support_id uuid;
  v_role_map jsonb := '{}'::jsonb;
  v_phase_map jsonb := '{}'::jsonb;
  v_task_map jsonb := '{}'::jsonb;
  v_roles_created integer := 0;
  v_phases_created integer := 0;
  v_tasks_created integer := 0;
  v_deps_linked integer := 0;
begin
  if not cadence_internal.can_manage_project(p_project_id) then
    raise exception 'Only workspace Admins/Leads or the Project Lead can apply a plan or template.' using errcode = '42501';
  end if;

  select p.workspace_id, p.key into v_workspace_id, v_project_key
  from public.projects p
  where p.id = p_project_id;

  if v_workspace_id is null then
    raise exception 'Project not found.' using errcode = '22023';
  end if;

  -- Serialize phase graph and task key allocation per project
  perform pg_advisory_xact_lock(hashtextextended('cadence_phase_dep:' || p_project_id::text, 0));

  -- Seed role map with existing slots
  select coalesce(max(display_order), -1) + 1 into v_next_slot_order
  from public.project_role_slots
  where project_id = p_project_id;

  for v_slot_id, v_slot_name in
    select id, lower(btrim(name)) from public.project_role_slots where project_id = p_project_id
  loop
    v_role_map := jsonb_set(v_role_map, array[v_slot_name], to_jsonb(v_slot_id::text), true);
  end loop;

  for v_role in select value from jsonb_array_elements(coalesce(p_plan->'roles', '[]'::jsonb))
  loop
    v_slot_name := btrim(coalesce(v_role->>'name', ''));
    if char_length(v_slot_name) >= 2 and not (v_role_map ? lower(v_slot_name)) then
      v_slot_slug := regexp_replace(lower(v_slot_name), '[^a-z0-9]+', '_', 'g');
      v_slot_slug := btrim(v_slot_slug, '_');
      if v_slot_slug = '' then v_slot_slug := 'role_' || v_next_slot_order; end if;

      insert into public.project_role_slots (
        workspace_id, project_id, name, slug, description, display_order, is_default_slot
      )
      values (
        v_workspace_id,
        p_project_id,
        left(v_slot_name, 60),
        left(v_slot_slug, 60) || '_' || substr(gen_random_uuid()::text, 1, 4),
        left(coalesce(v_role->>'description', ''), 300),
        v_next_slot_order,
        false
      )
      returning id into v_slot_id;

      v_role_map := jsonb_set(v_role_map, array[lower(v_slot_name)], to_jsonb(v_slot_id::text), true);
      v_next_slot_order := v_next_slot_order + 1;
      v_roles_created := v_roles_created + 1;
    end if;
  end loop;

  -- Create phases
  select coalesce(max(display_order), -1) + 1 into v_next_phase_order
  from public.project_phases
  where project_id = p_project_id;

  for v_phase in select value from jsonb_array_elements(coalesce(p_plan->'phases', '[]'::jsonb))
  loop
    if char_length(btrim(coalesce(v_phase->>'title', ''))) >= 2 then
      insert into public.project_phases (
        workspace_id,
        project_id,
        title,
        objective,
        estimated_timespan,
        priority,
        status,
        display_order
      )
      values (
        v_workspace_id,
        p_project_id,
        left(btrim(v_phase->>'title'), 100),
        left(coalesce(v_phase->>'objective', ''), 600),
        left(coalesce(v_phase->>'estimatedTimespan', ''), 60),
        case when v_phase->>'priority' in ('urgent', 'high', 'medium', 'low') then v_phase->>'priority' else 'medium' end,
        'planned',
        v_next_phase_order
      )
      returning id into v_phase_id;

      v_phase_map := jsonb_set(
        v_phase_map,
        array[lower(btrim(coalesce(nullif(v_phase->>'refKey', ''), v_phase->>'title')))],
        to_jsonb(v_phase_id::text),
        true
      );
      v_phase_map := jsonb_set(
        v_phase_map,
        array[lower(btrim(v_phase->>'title'))],
        to_jsonb(v_phase_id::text),
        true
      );
      v_next_phase_order := v_next_phase_order + 1;
      v_phases_created := v_phases_created + 1;
    end if;
  end loop;

  -- Link phase dependencies (trigger prevents cycles)
  for v_phase in select value from jsonb_array_elements(coalesce(p_plan->'phases', '[]'::jsonb))
  loop
    v_phase_id := nullif(v_phase_map->>lower(btrim(coalesce(v_phase->>'title', ''))), '')::uuid;
    if v_phase_id is not null then
      for v_dep_title in select value from jsonb_array_elements_text(coalesce(v_phase->'dependsOn', '[]'::jsonb))
      loop
        v_dep_phase_id := nullif(v_phase_map->>lower(btrim(v_dep_title)), '')::uuid;
        if v_dep_phase_id is not null and v_dep_phase_id <> v_phase_id then
          insert into public.project_phase_dependencies (phase_id, depends_on_phase_id)
          values (v_phase_id, v_dep_phase_id)
          on conflict (phase_id, depends_on_phase_id) do nothing;
        end if;
      end loop;
    end if;
  end loop;

  -- Allocate task keys after existing max sequence
  select coalesce(max(nullif(substring(t.key from '-([0-9]+)$'), '')::integer), 100)
    into v_max_key_seq
  from public.tasks t
  where t.project_id = p_project_id;
  v_next_task_seq := v_max_key_seq + 1;

  for v_task in select value from jsonb_array_elements(coalesce(p_plan->'tasks', '[]'::jsonb))
  loop
    if char_length(btrim(coalesce(v_task->>'title', ''))) >= 3 then
      v_phase_id := case
        when coalesce(btrim(v_task->>'phaseRef'), '') <> ''
          then nullif(v_phase_map->>lower(btrim(v_task->>'phaseRef')), '')::uuid
        else null
      end;

      v_slot_id := case
        when coalesce(btrim(v_task->>'responsibleRole'), '') <> ''
          then nullif(v_role_map->>lower(btrim(v_task->>'responsibleRole')), '')::uuid
        else null
      end;

      v_task_key := v_project_key || '-' || v_next_task_seq::text;
      v_next_task_seq := v_next_task_seq + 1;

      insert into public.tasks (
        workspace_id,
        project_id,
        key,
        phase_id,
        responsible_role_id,
        title,
        description,
        acceptance_criteria,
        status,
        priority,
        primary_owner_id,
        reviewer_id,
        qa_owner_id,
        estimated_hours,
        estimate_unit,
        is_demo
      )
      values (
        v_workspace_id,
        p_project_id,
        v_task_key,
        v_phase_id,
        v_slot_id,
        left(btrim(v_task->>'title'), 140),
        left(coalesce(v_task->>'description', ''), 2000),
        left(coalesce(v_task->>'acceptanceCriteria', ''), 2000),
        'backlog',
        case when v_task->>'priority' in ('urgent', 'high', 'medium', 'low') then v_task->>'priority' else 'medium' end,
        null,
        null,
        null,
        case when jsonb_typeof(v_task->'estimatedHours') = 'number' then greatest(0.5, least(160, (v_task->>'estimatedHours')::numeric)) else null end,
        case when v_task->>'estimateUnit' in ('hours', 'days', 'weeks') then v_task->>'estimateUnit' else 'hours' end,
        false
      )
      returning id into v_task_id;

      v_task_map := jsonb_set(
        v_task_map,
        array[lower(btrim(coalesce(nullif(v_task->>'refKey', ''), v_task->>'title')))],
        to_jsonb(v_task_id::text),
        true
      );
      v_task_map := jsonb_set(
        v_task_map,
        array[lower(btrim(v_task->>'title'))],
        to_jsonb(v_task_id::text),
        true
      );

      for v_support_name in select value from jsonb_array_elements_text(coalesce(v_task->'supportingRoles', '[]'::jsonb))
      loop
        v_support_id := nullif(v_role_map->>lower(btrim(v_support_name)), '')::uuid;
        if v_support_id is not null and v_support_id is distinct from v_slot_id then
          insert into public.task_supporting_roles (task_id, role_slot_id)
          values (v_task_id, v_support_id)
          on conflict (task_id, role_slot_id) do nothing;
        end if;
      end loop;

      v_tasks_created := v_tasks_created + 1;
    end if;
  end loop;

  -- Link task dependencies
  for v_task in select value from jsonb_array_elements(coalesce(p_plan->'tasks', '[]'::jsonb))
  loop
    v_task_id := nullif(v_task_map->>lower(btrim(coalesce(nullif(v_task->>'refKey', ''), v_task->>'title', ''))), '')::uuid;
    if v_task_id is not null then
      for v_dep_title in select value from jsonb_array_elements_text(coalesce(v_task->'dependsOn', '[]'::jsonb))
      loop
        v_dep_task_id := nullif(v_task_map->>lower(btrim(v_dep_title)), '')::uuid;
        if v_dep_task_id is not null and v_dep_task_id <> v_task_id then
          insert into public.task_dependencies (task_id, depends_on_task_id)
          values (v_task_id, v_dep_task_id)
          on conflict (task_id, depends_on_task_id) do nothing;
          v_deps_linked := v_deps_linked + 1;
        end if;
      end loop;
    end if;
  end loop;

  v_actor_member_id := cadence_internal.current_member_id(v_workspace_id);
  if v_actor_member_id is not null then
    insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
    values (
      v_workspace_id,
      p_project_id,
      v_actor_member_id,
      'project_updated',
      format('Applied plan to %s: %s role(s), %s phase(s), %s task(s).', v_project_key, v_roles_created, v_phases_created, v_tasks_created),
      jsonb_build_object(
        'rolesCreated', v_roles_created,
        'phasesCreated', v_phases_created,
        'tasksCreated', v_tasks_created,
        'dependenciesLinked', v_deps_linked
      )
    );
  end if;

  return jsonb_build_object(
    'rolesCreated', v_roles_created,
    'phasesCreated', v_phases_created,
    'tasksCreated', v_tasks_created,
    'dependenciesLinked', v_deps_linked
  );
end;
$$;

revoke all on function public.cadence_apply_project_plan(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.cadence_apply_project_plan(uuid, jsonb) to authenticated;

commit;
