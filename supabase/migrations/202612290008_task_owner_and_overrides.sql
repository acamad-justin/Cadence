-- Cadence Migration 008: Owner-controlled task status and audited lead overrides
-- Additive; apply after 007. Existing task records are preserved.
begin;

-- Protect status and lifecycle timestamps from direct authenticated writes.
-- All interactive status changes must go through the audited RPC below.
revoke update (status, status_changed_at, completed_at) on public.tasks from public, anon, authenticated;

create or replace function cadence_internal.enforce_task_actor_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_member uuid;
  v_manage boolean;
begin
  if auth.uid() is null then return new; end if;
  v_member := cadence_internal.current_member_id(new.workspace_id);
  v_manage := coalesce(cadence_internal.can_manage_project(new.project_id),false);

  if tg_op = 'INSERT' then
    if new.status = 'in_progress' and new.primary_owner_id is distinct from v_member then
      raise exception 'Only the assigned owner may create their task as In Progress. Create it Ready and request a recorded override if needed.' using errcode = '42501';
    end if;
    return new;
  end if;

  if (new.primary_owner_id is distinct from old.primary_owner_id or new.due_date is distinct from old.due_date)
     and not v_manage then
    raise exception 'Only a project manager may reassign the primary owner or change a due date.' using errcode = '42501';
  end if;

  if new.status is distinct from old.status then
    if old.status = 'review' then
      if old.reviewer_id is distinct from v_member then
        raise exception 'Only the assigned reviewer may complete Review.' using errcode = '42501';
      end if;
    elsif old.status = 'qa' or (old.status = 'done' and new.status = 'qa') then
      if old.qa_owner_id is distinct from v_member then
        raise exception 'Only the assigned QA owner may complete QA.' using errcode = '42501';
      end if;
    elsif old.primary_owner_id is distinct from v_member and not v_manage then
      raise exception 'Only the primary owner or a project manager may change work status.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function cadence_internal.enforce_task_actor_integrity() from public, anon, authenticated;
drop trigger if exists tasks_actor_integrity_trg on public.tasks;
create trigger tasks_actor_integrity_trg before insert or update on public.tasks
  for each row execute function cadence_internal.enforce_task_actor_integrity();

-- Definer RPC is necessary because direct status writes are revoked. It locks the task
-- and explicitly validates membership/actor before updating. Migration 007's trigger
-- continues validating the state machine, prerequisites and independent approvals.
create or replace function public.cadence_transition_task(
  p_task_id uuid,
  p_target_status text,
  p_note text default ''
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_task public.tasks%rowtype;
  v_note text := btrim(coalesce(p_note, ''));
  v_requires_note boolean;
  v_action text;
  v_summary text;
  v_actor_member_id uuid;
  v_is_override boolean := false;
  v_can_manage boolean := false;
  v_now timestamptz := now();
begin
  select * into v_task from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'Task not found.' using errcode = '22023';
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

  v_requires_note := v_is_override or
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

  if v_is_override then
    v_summary := format('Lead override on behalf of assigned owner: %s', v_summary);
  end if;
  if v_actor_member_id is not null then
    insert into public.activity_events (workspace_id, project_id, task_id, actor_member_id, action, summary, metadata)
    values (
      v_task.workspace_id,
      v_task.project_id,
      p_task_id,
      v_actor_member_id,
      v_action,
      v_summary,
      jsonb_build_object('from', v_task.status, 'to', p_target_status, 'note', nullif(v_note, ''), 'is_override', v_is_override, 'assigned_owner_id', v_task.primary_owner_id)
    );
  end if;

  return p_task_id;
end;
$$;

revoke all on function public.cadence_transition_task(uuid, text, text) from public, anon, authenticated;
grant execute on function public.cadence_transition_task(uuid, text, text) to authenticated;

commit;
