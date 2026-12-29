-- Consistent observer-only access and eligible delivery staffing.
begin;
create or replace function cadence_internal.is_observer_role(p_name text)
returns boolean language sql immutable set search_path = ''
as $$ select lower(btrim(p_name)) in ('stakeholder','observer','read-only observer','read only observer','readonly observer','read_only_observer','readonly_observer') $$;

create or replace function cadence_internal.enforce_eligible_role_assignment()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.project_id,new.role_slot_id,new.member_id) is not distinct from (old.project_id,old.role_slot_id,old.member_id) then return new; end if;
  end if;
  if exists (
    select 1 from public.workspace_members m join public.project_role_slots s on s.id = new.role_slot_id
    where m.id=new.member_id and m.workspace_role='viewer' and not cadence_internal.is_observer_role(s.name)
  ) then
    raise exception 'Read-only viewers can only be assigned to Stakeholder or Observer roles.' using errcode='23514';
  end if;
  return new;
end; $$;
revoke execute on function cadence_internal.enforce_eligible_role_assignment() from public, anon, authenticated;
drop trigger if exists project_role_assignments_eligible_trg on public.project_role_assignments;
create trigger project_role_assignments_eligible_trg before insert or update on public.project_role_assignments
for each row execute function cadence_internal.enforce_eligible_role_assignment();

create or replace function cadence_internal.enforce_eligible_legacy_project_member()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op='UPDATE' then
    if (new.project_id,new.member_id,new.project_role) is not distinct from (old.project_id,old.member_id,old.project_role) then return new; end if;
  end if;
  if new.project_role <> 'stakeholder' and exists (select 1 from public.workspace_members m where m.id=new.member_id and m.workspace_role='viewer') then
    raise exception 'Read-only viewers must be Stakeholders.' using errcode='23514';
  end if;
  return new;
end; $$;
revoke execute on function cadence_internal.enforce_eligible_legacy_project_member() from public, anon, authenticated;
drop trigger if exists project_members_eligible_trg on public.project_members;
create trigger project_members_eligible_trg before insert or update on public.project_members
for each row execute function cadence_internal.enforce_eligible_legacy_project_member();

create or replace function cadence_internal.enforce_eligible_observer_rename()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if cadence_internal.is_observer_role(old.name) and not cadence_internal.is_observer_role(new.name) and exists (
    select 1 from public.project_role_assignments a join public.workspace_members m on m.id=a.member_id
    where a.role_slot_id=new.id and m.workspace_role='viewer'
  ) then
    raise exception 'Remove read-only viewers before renaming this observer role to a delivery role.' using errcode='23514';
  end if;
  return new;
end; $$;
revoke execute on function cadence_internal.enforce_eligible_observer_rename() from public, anon, authenticated;
drop trigger if exists project_role_slots_eligible_rename_trg on public.project_role_slots;
create trigger project_role_slots_eligible_rename_trg before update of name on public.project_role_slots
for each row execute function cadence_internal.enforce_eligible_observer_rename();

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
    join public.workspace_members m on m.id = a.member_id
    where a.project_id = new.id and s.project_id = new.id
      and m.workspace_role <> 'viewer' and not cadence_internal.is_observer_role(s.name)
  ) or exists (
    select 1 from public.tasks t
    where t.project_id = new.id and t.status <> 'done' and t.responsible_role_id is not null
      and not exists (
        select 1 from public.project_role_assignments a
        join public.project_role_slots s on s.id = a.role_slot_id
        join public.workspace_members m on m.id = a.member_id
        where a.role_slot_id = t.responsible_role_id and a.project_id = new.id
          and m.workspace_role <> 'viewer' and not cadence_internal.is_observer_role(s.name)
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
