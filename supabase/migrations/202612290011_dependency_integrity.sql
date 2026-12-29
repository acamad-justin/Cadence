begin;

create table if not exists cadence_internal.dependency_graph_versions (
  graph_kind text not null check (graph_kind in ('task', 'phase')),
  scope_id uuid not null,
  revision bigint not null default 0,
  primary key (graph_kind, scope_id)
);
revoke all on cadence_internal.dependency_graph_versions from public, anon, authenticated;

-- A write lock serializes graph changes. Unlike a read-only advisory lock, an
-- updated row also forces stale REPEATABLE READ transactions to retry.
create or replace function cadence_internal.lock_dependency_graph(p_kind text, p_scope_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into cadence_internal.dependency_graph_versions as guard (graph_kind, scope_id, revision)
    values (p_kind, p_scope_id, 1)
  on conflict (graph_kind, scope_id) do update set revision = guard.revision + 1;
end;
$$;
revoke all on function cadence_internal.lock_dependency_graph(text, uuid) from public, anon, authenticated;

create or replace function cadence_internal.enforce_task_dependency_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_dep_workspace_id uuid;
  v_old_source uuid;
  v_old_target uuid;
  v_has_cycle boolean;
begin
  if new.task_id = new.depends_on_task_id then
    raise exception 'A task cannot depend on itself.' using errcode = '23514';
  end if;
  select workspace_id into v_workspace_id from public.tasks where id = new.task_id;
  select workspace_id into v_dep_workspace_id from public.tasks where id = new.depends_on_task_id;
  if v_workspace_id is null or v_dep_workspace_id is distinct from v_workspace_id then
    raise exception 'Task dependencies must belong to the same workspace.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    v_old_source := old.task_id;
    v_old_target := old.depends_on_task_id;
  end if;
  perform cadence_internal.lock_dependency_graph('task', v_workspace_id);
  with recursive reach(id) as (
    select new.depends_on_task_id
    union
    select d.depends_on_task_id
    from public.task_dependencies d join reach r on d.task_id = r.id
    where (d.task_id, d.depends_on_task_id) is distinct from (v_old_source, v_old_target)
  )
  select exists(select 1 from reach where id = new.task_id) into v_has_cycle;
  if v_has_cycle then
    raise exception 'Circular task dependency is not allowed.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function cadence_internal.enforce_task_dependency_integrity() from public, anon, authenticated;
drop trigger if exists task_dependencies_integrity_trg on public.task_dependencies;
create trigger task_dependencies_integrity_trg
  before insert or update on public.task_dependencies
  for each row execute function cadence_internal.enforce_task_dependency_integrity();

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
  v_old_source uuid;
  v_old_target uuid;
  v_has_cycle boolean;
begin
  if new.phase_id = new.depends_on_phase_id then
    raise exception 'A phase cannot depend on itself.' using errcode = '23514';
  end if;
  select project_id, status into v_project_id, v_phase_status
    from public.project_phases where id = new.phase_id;
  select project_id, status into v_dep_project_id, v_dep_status
    from public.project_phases where id = new.depends_on_phase_id;
  if v_project_id is null or v_dep_project_id is distinct from v_project_id then
    raise exception 'Phase dependencies must belong to the same project.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' then
    v_old_source := old.phase_id;
    v_old_target := old.depends_on_phase_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cadence_phase_dep:' || v_project_id::text, 0));
  perform cadence_internal.lock_dependency_graph('phase', v_project_id);
  with recursive reach(id) as (
    select new.depends_on_phase_id
    union
    select d.depends_on_phase_id
    from public.project_phase_dependencies d join reach r on d.phase_id = r.id
    where (d.phase_id, d.depends_on_phase_id) is distinct from (v_old_source, v_old_target)
  )
  select exists(select 1 from reach where id = new.phase_id) into v_has_cycle;
  if v_has_cycle then
    raise exception 'Circular phase dependency is not allowed.' using errcode = '23514';
  end if;
  if v_phase_status = 'completed' and v_dep_status <> 'completed' then
    raise exception 'A completed phase cannot depend on an incomplete phase.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function cadence_internal.enforce_phase_dependency_integrity() from public, anon, authenticated;

-- Validate the submitted graph itself before the import can create any rows.
-- Alias ownership is indexed by input position, not by a possibly duplicated title.
create or replace function cadence_internal.validate_import_dependency_graph(p_nodes jsonb, p_kind text)
returns jsonb
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  v_aliases jsonb := '{}'::jsonb;
  v_node jsonb;
  v_index bigint;
  v_alias text;
  v_dep text;
  v_target bigint;
  v_targets bigint[];
  v_cycle boolean;
  v_min_title integer := case when p_kind = 'Phase' then 2 else 3 end;
begin
  if jsonb_typeof(p_nodes) is distinct from 'array' then
    raise exception '% entries must be an array.', p_kind using errcode = '22023';
  end if;
  for v_node, v_index in select value, ordinality from jsonb_array_elements(p_nodes) with ordinality
  loop
    if jsonb_typeof(v_node) is distinct from 'object'
        or jsonb_typeof(v_node->'title') is distinct from 'string'
        or char_length(btrim(v_node->>'title')) < v_min_title then
      raise exception '% entry must have a valid title.', p_kind using errcode = '22023';
    end if;
    if v_node ? 'refKey' and jsonb_typeof(v_node->'refKey') not in ('string', 'null') then
      raise exception '% reference key must be text.', p_kind using errcode = '22023';
    end if;
    for v_alias in select distinct lower(btrim(a)) from unnest(array[v_node->>'title', v_node->>'refKey']) as aliases(a)
      where nullif(btrim(a), '') is not null
    loop
      if v_aliases ? v_alias then
        raise exception '% reference "%" is ambiguous. Use unique titles and reference keys.', p_kind, v_alias using errcode = '22023';
      end if;
      v_aliases := v_aliases || jsonb_build_object(v_alias, v_index);
    end loop;
  end loop;
  for v_node, v_index in select value, ordinality from jsonb_array_elements(p_nodes) with ordinality
  loop
    if jsonb_typeof(coalesce(v_node->'dependsOn', '[]'::jsonb)) is distinct from 'array' then
      raise exception '% prerequisites must be an array.', p_kind using errcode = '22023';
    end if;
    v_targets := array[]::bigint[];
    for v_dep in select value from jsonb_array_elements_text(coalesce(v_node->'dependsOn', '[]'::jsonb))
    loop
      v_target := (v_aliases->>lower(btrim(v_dep)))::bigint;
      if v_target is null then
        raise exception '% "%" references unknown prerequisite "%".', p_kind, v_node->>'title', v_dep using errcode = '22023';
      end if;
      if v_target = v_index then
        raise exception '% "%" cannot depend on itself.', p_kind, v_node->>'title' using errcode = '23514';
      end if;
      if v_target = any(v_targets) then
        raise exception '% "%" repeats a prerequisite.', p_kind, v_node->>'title' using errcode = '22023';
      end if;
      v_targets := array_append(v_targets, v_target);
    end loop;
  end loop;
  with recursive edges(source, target) as (
    select item.n, (v_aliases->>lower(btrim(dep.value)))::bigint
    from jsonb_array_elements(p_nodes) with ordinality as item(node, n)
    cross join lateral jsonb_array_elements_text(coalesce(item.node->'dependsOn', '[]'::jsonb)) as dep(value)
  ), reachable(source, target) as (
    select source, target from edges
    union
    select r.source, e.target from reachable r join edges e on e.source = r.target
  )
  select exists(select 1 from reachable where source = target) into v_cycle;
  if v_cycle then
    raise exception '% dependencies contain a circular loop.', p_kind using errcode = '23514';
  end if;
  return v_aliases;
end;
$$;
revoke all on function cadence_internal.validate_import_dependency_graph(jsonb, text) from public, anon, authenticated;
grant execute on function cadence_internal.validate_import_dependency_graph(jsonb, text) to authenticated;

create or replace function cadence_internal.validate_import_plan(p_plan jsonb)
returns void
language plpgsql
immutable
security invoker
set search_path = ''
as $$
declare
  v_phase_aliases jsonb;
  v_task jsonb;
  v_phase_ref text;
begin
  if jsonb_typeof(p_plan) is distinct from 'object' then
    raise exception 'A project plan object is required.' using errcode = '22023';
  end if;
  v_phase_aliases := cadence_internal.validate_import_dependency_graph(coalesce(p_plan->'phases', '[]'::jsonb), 'Phase');
  perform cadence_internal.validate_import_dependency_graph(coalesce(p_plan->'tasks', '[]'::jsonb), 'Task');
  if jsonb_array_length(coalesce(p_plan->'phases', '[]'::jsonb)) = 0
      and jsonb_array_length(coalesce(p_plan->'tasks', '[]'::jsonb)) = 0 then
    raise exception 'Add at least one phase or task before applying a plan.' using errcode = '22023';
  end if;
  for v_task in select value from jsonb_array_elements(coalesce(p_plan->'tasks', '[]'::jsonb))
  loop
    v_phase_ref := lower(btrim(coalesce(v_task->>'phaseRef', '')));
    if v_phase_ref <> '' and not (v_phase_aliases ? v_phase_ref) then
      raise exception 'Task "%" references unknown phase "%".', v_task->>'title', v_phase_ref using errcode = '22023';
    end if;
  end loop;
end;
$$;
revoke all on function cadence_internal.validate_import_plan(jsonb) from public, anon, authenticated;
grant execute on function cadence_internal.validate_import_plan(jsonb) to authenticated;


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
