-- Cadence Approval Integrity Constraints and Triggers (PostgreSQL / Supabase)
-- Run after 202612280001_cadence_schema.sql and 202612280002_cadence_rls.sql.
-- Enforces independent Review and QA, eligible project membership, and authorized reassignment.

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_distinct_owner_reviewer'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_distinct_owner_reviewer
      check (reviewer_id is null or primary_owner_id is null or reviewer_id <> primary_owner_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_distinct_owner_qa'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_distinct_owner_qa
      check (qa_owner_id is null or primary_owner_id is null or qa_owner_id <> primary_owner_id);
  end if;

  if not exists (
    select 1 from pg_constraint
    where conname = 'tasks_distinct_reviewer_qa'
      and conrelid = 'public.tasks'::regclass
  ) then
    alter table public.tasks
      add constraint tasks_distinct_reviewer_qa
      check (reviewer_id is null or qa_owner_id is null or reviewer_id <> qa_owner_id);
  end if;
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
      and pm.project_role in ('project_lead', 'reviewer', 'qa_lead', 'developer', 'designer')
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
