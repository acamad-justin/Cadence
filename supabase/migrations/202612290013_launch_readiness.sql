-- Migration 013: only launch projects whose current required checks pass.
-- Existing active projects remain untouched; this guards the transition, not every later edit.
begin;

create or replace function cadence_internal.enforce_project_launch_readiness()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.lifecycle_stage <> 'planning' or new.setup_completed_at is not null then
      raise exception 'Cannot launch project: new projects must start in Planning.' using errcode = '23514';
    end if;
    return new;
  end if;

  if old.lifecycle_stage in ('active', 'completed') then
    if new.lifecycle_stage in ('planning', 'ready_to_launch') then
      raise exception 'A launched project cannot return to Planning.' using errcode = '23514';
    end if;
    if old.setup_completed_at is not null and new.setup_completed_at is distinct from old.setup_completed_at then
      raise exception 'The original project launch timestamp is immutable.' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.status = 'completed' then
    new.lifecycle_stage := 'completed';
  elsif new.lifecycle_stage = 'completed' then
    raise exception 'Set the project status to Completed to complete its lifecycle.' using errcode = '23514';
  end if;

  if new.lifecycle_stage in ('planning', 'ready_to_launch') and new.setup_completed_at is not null then
    raise exception 'Cannot launch project: Planning projects cannot have a completed setup.' using errcode = '23514';
  end if;
  if new.lifecycle_stage = 'planning' then
    return new;
  end if;
  if new.lifecycle_stage = 'ready_to_launch' and old.lifecycle_stage = 'ready_to_launch' then
    return new;
  end if;

  -- The same five required checks used by buildProjectReadiness, evaluated against stored data.
  if char_length(btrim(new.name, E' \t\r\n')) < 2 or char_length(btrim(new.summary, E' \t\r\n')) < 4 then
    raise exception 'Cannot launch project: define the project name and objective.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.tasks t where t.project_id = new.id) then
    raise exception 'Cannot launch project: plan at least one task.' using errcode = '23514';
  end if;
  if not exists (
    select 1 from public.project_role_assignments a
    join public.project_role_slots s on s.id = a.role_slot_id
    where a.project_id = new.id and s.project_id = new.id
  ) or exists (
    select 1 from public.tasks t
    where t.project_id = new.id and t.status <> 'done' and t.responsible_role_id is not null
      and not exists (
        select 1 from public.project_role_assignments a
        where a.role_slot_id = t.responsible_role_id and a.project_id = new.id
      )
  ) then
    raise exception 'Cannot launch project: staff roles with open tasks.' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.tasks t where t.project_id = new.id and t.status <> 'done' and t.primary_owner_id is null
  ) then
    raise exception 'Cannot launch project: assign owners to all open tasks.' using errcode = '23514';
  end if;
  if exists (
    select 1 from public.tasks t where t.project_id = new.id and t.status <> 'done'
      and (t.reviewer_id is null or t.qa_owner_id is null
        or t.reviewer_id = t.qa_owner_id or t.primary_owner_id = t.reviewer_id or t.primary_owner_id = t.qa_owner_id)
  ) then
    raise exception 'Cannot launch project: assign independent Review and QA owners.' using errcode = '23514';
  end if;

  if new.lifecycle_stage in ('active', 'completed') then
    new.setup_completed_at := now();
    new.setup_step := 'launch';
  end if;
  return new;
end;
$$;

revoke execute on function cadence_internal.enforce_project_launch_readiness() from public, anon, authenticated;
drop trigger if exists projects_launch_readiness_trg on public.projects;
create trigger projects_launch_readiness_trg
before insert or update on public.projects
for each row execute function cadence_internal.enforce_project_launch_readiness();

commit;
