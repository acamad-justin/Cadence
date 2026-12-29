\set ON_ERROR_STOP on
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
select public.cadence_create_workspace('Synthetic dependency audit','Owner A') as wid \gset
select (public.cadence_create_project('DEP','Dependency audit','Synthetic graph validation')).id as pid \gset
select set_config('qa.dep_project',:'pid',true);
select set_config('qa.dep_workspace',:'wid',true);
do $$
declare
  p uuid := current_setting('qa.dep_project')::uuid;
  invalid jsonb;
  initial_roles integer;
  initial_phases integer;
  initial_tasks integer;
  initial_events integer;
begin
  select count(*) into initial_roles from public.project_role_slots where project_id=p;
  select count(*) into initial_phases from public.project_phases where project_id=p;
  select count(*) into initial_tasks from public.tasks where project_id=p;
  select count(*) into initial_events from public.activity_events where project_id=p;
  foreach invalid in array array[
   '{"roles":[{"name":"Uncreated role"}],"phases":[{"title":"Uncreated phase"}],"tasks":[{"refKey":"a","title":"First task","dependsOn":["b"]},{"refKey":"b","title":"Second task","dependsOn":["c"]},{"refKey":"c","title":"Third task","dependsOn":["first task"]}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task","dependsOn":["A"]}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task"},{"refKey":" A ","title":"Second task"}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task"},{"refKey":"first task","title":"Second task"}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task"},{"refKey":"b","title":"FIRST TASK"}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task"},{"refKey":"b","title":"Second task","dependsOn":["a"," First task "]}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task","dependsOn":["missing"]}]}'::jsonb,
   '{"tasks":[{"refKey":"a","title":"First task","phaseRef":"missing"}]}'::jsonb,
   '{"phases":[{"refKey":"a","title":"First phase","dependsOn":["b"]},{"refKey":"b","title":"Second phase","dependsOn":["first phase"]}]}'::jsonb,
   '{"phases":[{"refKey":"a","title":"First phase","dependsOn":["first phase"]}]}'::jsonb
  ] loop
    begin
      perform public.cadence_apply_project_plan(p,invalid);
      raise exception 'INVALID_IMPORT_ACCEPTED: %', invalid;
    exception when check_violation or invalid_parameter_value then
      raise notice 'INVALID_IMPORT_REJECTED: %', sqlerrm;
    end;
  end loop;
  if initial_roles <> (select count(*) from public.project_role_slots where project_id=p)
     or initial_phases <> (select count(*) from public.project_phases where project_id=p)
     or initial_tasks <> (select count(*) from public.tasks where project_id=p)
     or initial_events <> (select count(*) from public.activity_events where project_id=p) then
    raise exception 'INVALID_IMPORT_PARTIALLY_WRITTEN';
  end if;
end $$;
select public.cadence_apply_project_plan(:'pid','{"phases":[{"refKey":"phase-a","title":"First phase"},{"refKey":"phase-b","title":"Second phase","dependsOn":["first phase"]}],"tasks":[{"refKey":" a ","title":"First task","phaseRef":"phase-a","dependsOn":["b"]},{"refKey":"b","title":"Second task","phaseRef":"phase-a","dependsOn":["third task"]},{"refKey":"c","title":"Third task","phaseRef":"phase-b"}]}'::jsonb);
do $$
declare
  p uuid := current_setting('qa.dep_project')::uuid;
  t1 uuid;
  t2 uuid;
  t3 uuid;
  ph1 uuid;
  ph2 uuid;
begin
  select id into strict t1 from public.tasks where project_id=p and title='First task';
  select id into strict t2 from public.tasks where project_id=p and title='Second task';
  select id into strict t3 from public.tasks where project_id=p and title='Third task';
  select id into strict ph1 from public.project_phases where project_id=p and title='First phase';
  select id into strict ph2 from public.project_phases where project_id=p and title='Second phase';
  if (select count(*) from public.task_dependencies d where task_id in (t1,t2,t3)) <> 2 then
    raise exception 'VALID_DEPENDENCIES_MISSING';
  end if;
  begin
    insert into public.task_dependencies(task_id,depends_on_task_id) values(t3,t1);
    raise exception 'DIRECT_CYCLE_ACCEPTED';
  exception when check_violation then raise notice 'DIRECT_TASK_CYCLE_REJECTED: %', sqlerrm; end;
  begin
    insert into public.task_dependencies(task_id,depends_on_task_id) values(t3,t3);
    raise exception 'DIRECT_SELF_EDGE_ACCEPTED';
  exception when check_violation then raise notice 'DIRECT_TASK_SELF_REJECTED: %', sqlerrm; end;
  begin
    insert into public.project_phase_dependencies(phase_id,depends_on_phase_id) values(ph1,ph2);
    raise exception 'DIRECT_PHASE_CYCLE_ACCEPTED';
  exception when check_violation then raise notice 'DIRECT_PHASE_CYCLE_REJECTED: %', sqlerrm; end;
end $$;
-- Authenticated users lack an edge-update policy; run as the isolated database
-- owner too, confirming the trigger also prevents a privileged cyclic update.
reset role;
do $$
declare
  p uuid := current_setting('qa.dep_project')::uuid;
  t1 uuid;
  t2 uuid;
  t3 uuid;
begin
  select id into strict t1 from public.tasks where project_id=p and title='First task';
  select id into strict t2 from public.tasks where project_id=p and title='Second task';
  select id into strict t3 from public.tasks where project_id=p and title='Third task';
  begin
    update public.task_dependencies set task_id=t3 where task_id=t1 and depends_on_task_id=t2;
    raise exception 'DIRECT_UPDATE_CYCLE_ACCEPTED';
  exception when check_violation then raise notice 'DIRECT_TASK_UPDATE_REJECTED: %', sqlerrm; end;
  raise notice 'IMPORT_AND_STORAGE_TESTS_PASSED';
end $$;
rollback;
