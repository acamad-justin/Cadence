-- Cadence Redesign: Dynamic Project Responsibilities, Nullable Estimates & Approval Stage Gates
-- Additive, idempotent migration. Run after 202612280003_approval_integrity.sql.

do $$
declare
  v_constraint record;
begin
  -- Replace existing project_role check constraint on public.project_members
  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.project_members'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%project_role%'
  loop
    execute format('alter table public.project_members drop constraint %I', v_constraint.conname);
  end loop;

  alter table public.project_members
    add constraint project_members_project_role_check
    check (project_role in (
      'project_lead', 'backend', 'frontend', 'database', 'qa', 'designer', 'flexible',
      'developer', 'intern', 'qa_lead', 'reviewer', 'stakeholder'
    ));

  -- Allow tasks.estimated_hours to be NULL (explicitly unestimated) instead of defaulting to 4
  alter table public.tasks
    alter column estimated_hours drop not null,
    alter column estimated_hours drop default;

  for v_constraint in
    select conname
    from pg_constraint
    where conrelid = 'public.tasks'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%estimated_hours%'
  loop
    execute format('alter table public.tasks drop constraint %I', v_constraint.conname);
  end loop;

  alter table public.tasks
    add constraint tasks_estimated_hours_check
    check (estimated_hours is null or (estimated_hours >= 0.5 and estimated_hours <= 160));
end $$;

create or replace function cadence_internal.is_eligible_project_approver(p_project_id uuid, p_member_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.project_members pm
    join public.workspace_members wm on wm.id = pm.member_id
    where pm.project_id = p_project_id
      and pm.member_id = p_member_id
      and wm.workspace_role <> 'viewer'
      and pm.project_role in (
        'project_lead', 'backend', 'frontend', 'database', 'qa', 'designer', 'flexible',
        'reviewer', 'qa_lead', 'developer'
      )
  );
$$;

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

  -- Require eligible project membership for reviewer and QA owner
  if new.reviewer_id is not null and not cadence_internal.is_eligible_project_approver(new.project_id, new.reviewer_id) then
    raise exception 'Reviewer must be an eligible non-viewer project member.' using errcode = '23514';
  end if;

  if new.qa_owner_id is not null and not cadence_internal.is_eligible_project_approver(new.project_id, new.qa_owner_id) then
    raise exception 'QA owner must be an eligible non-viewer project member.' using errcode = '23514';
  end if;

  -- Require assigned reviewer before entering Review and assigned QA owner before entering QA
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

  -- Prevent supporting members from holding review or QA gates on the same task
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

    -- Only Admin/Lead or Project Lead may reassign reviewer or QA owner
    if (new.reviewer_id is distinct from old.reviewer_id or new.qa_owner_id is distinct from old.qa_owner_id)
       and (select auth.uid()) is not null
       and not v_can_manage then
      raise exception 'Only workspace Admins/Leads or the Project Lead can reassign reviewer or QA owner.' using errcode = '42501';
    end if;

    -- Prevent self-approval on review -> qa and qa -> done transitions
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
    -- Ordinary members cannot self-assign as reviewer or QA owner on creation
    if (select auth.uid()) is not null and not v_can_manage then
      if new.reviewer_id = v_caller_member_id or new.qa_owner_id = v_caller_member_id then
        raise exception 'Ordinary project members cannot assign themselves as reviewer or QA owner.' using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function cadence_internal.is_eligible_project_approver(uuid, uuid) from public, anon;
revoke execute on function cadence_internal.enforce_task_approval_integrity() from public, anon;

grant execute on function cadence_internal.is_eligible_project_approver(uuid, uuid) to authenticated;

drop trigger if exists tasks_approval_integrity_trg on public.tasks;
create trigger tasks_approval_integrity_trg
  before insert or update on public.tasks
  for each row execute function cadence_internal.enforce_task_approval_integrity();
