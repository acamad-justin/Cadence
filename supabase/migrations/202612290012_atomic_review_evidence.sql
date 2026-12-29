-- Cadence Migration 012: Atomic review evidence and task transition
-- Forward migration; preserves the existing transition checks and default arguments.

begin;

drop function if exists public.cadence_transition_task(uuid, text, text, boolean, text);

create or replace function public.cadence_transition_task(
  p_task_id uuid,
  p_target_status text,
  p_note text default '',
  p_allow_dependency_override boolean default false,
  p_submission_summary text default null,
  p_evidence_label text default null,
  p_evidence_url text default null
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
  v_evidence_label text := btrim(coalesce(p_evidence_label, ''));
  v_evidence_url text := btrim(coalesce(p_evidence_url, ''));
  v_has_evidence boolean := p_evidence_label is not null or p_evidence_url is not null;
  v_evidence_host text;
  v_evidence_path text;
  v_evidence_kind text;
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

  if v_has_evidence then
    if v_task.status <> 'in_progress' or p_target_status <> 'review' then
      raise exception 'Evidence can only be attached when submitting work for Review.' using errcode = '22023';
    end if;
    if char_length(v_evidence_label) not between 2 and 100 then
      raise exception 'Evidence link label must be 2 to 100 characters.' using errcode = '22023';
    end if;
    if v_evidence_url !~ '^https?://(?:[^/?#[:space:]@]+@)?(?:\[[0-9a-fA-F:.]+\]|[[:alnum:]_.%-]+)(?::[0-9]{1,5})?(?:[/?#][^[:space:][:cntrl:]]*)?$' then
      raise exception 'Evidence link must be a valid http or https URL.' using errcode = '22023';
    end if;

    v_evidence_host := lower(regexp_replace(regexp_replace(
      substring(v_evidence_url from '^https?://([^/?#]+)'),
      '^.*@', ''), ':[0-9]+$', ''));
    v_evidence_path := lower(coalesce(substring(v_evidence_url from '^https?://[^/?#]+([^?#]*)'), ''));
    v_evidence_kind := case
      when (v_evidence_host = 'github.com' or v_evidence_host like '%.github.com') and v_evidence_path like '%/pull/%' then 'github_pr'
      when (v_evidence_host = 'github.com' or v_evidence_host like '%.github.com') and v_evidence_path like '%/issues/%' then 'github_issue'
      when v_evidence_host = 'figma.com' or v_evidence_host like '%.figma.com' then 'figma'
      when v_evidence_host in ('docs.google.com', 'drive.google.com') then 'google_doc'
      else 'url'
    end;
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

      if v_link_count = 0 and not v_has_evidence then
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

  if v_has_evidence then
    insert into public.task_links (task_id, kind, label, url, added_by_member_id)
    values (p_task_id, v_evidence_kind, v_evidence_label, v_evidence_url, v_actor_member_id);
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
      nullif(v_evidence_url, ''),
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

revoke all on function public.cadence_transition_task(uuid, text, text, boolean, text, text, text) from public, anon, authenticated;
grant execute on function public.cadence_transition_task(uuid, text, text, boolean, text, text, text) to authenticated;

commit;
