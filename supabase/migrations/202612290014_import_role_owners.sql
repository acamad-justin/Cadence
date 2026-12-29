-- Resolve sole eligible role owners during import; existing records are untouched.
begin;

drop function if exists public.cadence_apply_project_plan(uuid, jsonb);

create or replace function public.cadence_apply_project_plan(
  p_project_id uuid,
  p_plan jsonb,
  p_auto_assign_owners boolean default true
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
  v_primary_owner_id uuid;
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
  v_auto_assigned_tasks integer := 0;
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

  perform cadence_internal.validate_import_plan(p_plan);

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
        array[lower(btrim(coalesce(nullif(btrim(v_phase->>'refKey'), ''), v_phase->>'title')))],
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

      select case when count(*) = 1 then (array_agg(wm.id))[1] else null end
      into v_primary_owner_id
      from public.project_role_assignments a
      join public.workspace_members wm on wm.id = a.member_id
      where a.project_id = p_project_id and a.role_slot_id = v_slot_id
        and wm.workspace_id = v_workspace_id and wm.workspace_role <> 'viewer';
      if not coalesce(p_auto_assign_owners, true) then v_primary_owner_id := null; end if;
      if v_primary_owner_id is not null then v_auto_assigned_tasks := v_auto_assigned_tasks + 1; end if;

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
        v_primary_owner_id,
        null,
        null,
        case when jsonb_typeof(v_task->'estimatedHours') = 'number' then greatest(0.5, least(160, (v_task->>'estimatedHours')::numeric)) else null end,
        case when v_task->>'estimateUnit' in ('hours', 'days', 'weeks') then v_task->>'estimateUnit' else 'hours' end,
        false
      )
      returning id into v_task_id;

      v_task_map := jsonb_set(
        v_task_map,
        array[lower(btrim(coalesce(nullif(btrim(v_task->>'refKey'), ''), v_task->>'title')))],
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
    v_task_id := nullif(v_task_map->>lower(btrim(coalesce(nullif(btrim(v_task->>'refKey'), ''), v_task->>'title', ''))), '')::uuid;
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
        'autoAssignedTasks', v_auto_assigned_tasks,
        'dependenciesLinked', v_deps_linked
      )
    );
  end if;

  return jsonb_build_object(
    'rolesCreated', v_roles_created,
    'phasesCreated', v_phases_created,
    'tasksCreated', v_tasks_created,
        'autoAssignedTasks', v_auto_assigned_tasks,
    'dependenciesLinked', v_deps_linked
  );
end;
$$;

revoke all on function public.cadence_apply_project_plan(uuid, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.cadence_apply_project_plan(uuid, jsonb, boolean) to authenticated;

commit;
