\set ON_ERROR_STOP on
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
select public.cadence_create_workspace('Synthetic import audit','Owner A') as wid \gset
select (public.cadence_create_project('IMP','Import audit','Synthetic owner defaults')).id as pid \gset
select id as admin from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('qa.import_project',:'pid',true);
select set_config('qa.import_admin',:'admin',true);
insert into public.project_role_assignments(role_slot_id,project_id,member_id)
select id,project_id,:'admin' from public.project_role_slots where project_id=:'pid' and name='Backend';
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','outsider@example.invalid','member',:'admin') returning id as inv \gset
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',false);
select public.cadence_accept_workspace_invitation(:'inv','Second teammate');
select id as second from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
insert into public.project_members(project_id,member_id,project_role) values(:'pid',:'second','frontend');
insert into public.project_role_assignments(role_slot_id,project_id,member_id)
select id,project_id,:'admin' from public.project_role_slots where project_id=:'pid' and name='Frontend' on conflict do nothing;
insert into public.project_role_assignments(role_slot_id,project_id,member_id)
select id,project_id,:'second' from public.project_role_slots where project_id=:'pid' and name='Frontend' on conflict do nothing;
insert into public.tasks(workspace_id,project_id,key,title,status,responsible_role_id)
select :'wid',:'pid','IMP-100','Existing unowned','backlog',id from public.project_role_slots where project_id=:'pid' and name='Backend';
do $$
declare
  p uuid := current_setting('qa.import_project')::uuid;
  owner uuid := current_setting('qa.import_admin')::uuid;
  result jsonb;
begin
  result := public.cadence_apply_project_plan(p,'{"roles":[{"name":"New role"}],"tasks":[{"title":"Backend first","responsibleRole":" backend "},{"title":"Backend second","responsibleRole":"Backend"},{"title":"Shared frontend","responsibleRole":"Frontend"},{"title":"Vacant database","responsibleRole":"Database"},{"title":"New role task","responsibleRole":"New role"},{"title":"No role task"}]}'::jsonb,true);
  if (result->>'autoAssignedTasks')::int <> 2 then raise exception 'WRONG_AUTO_ASSIGNMENT_COUNT: %', result; end if;
  if (select count(*) from public.tasks where project_id=p and primary_owner_id=owner) <> 2 then raise exception 'WRONG_ASSIGNED_OWNERS'; end if;
  if (select count(*) from public.tasks where project_id=p and primary_owner_id is null) <> 5 then raise exception 'WRONG_UNASSIGNED_OWNERS'; end if;
  if exists(select 1 from public.tasks where project_id=p and (reviewer_id is not null or qa_owner_id is not null)) then raise exception 'APPROVALS_ASSIGNED'; end if;
  if not exists(select 1 from public.tasks where project_id=p and title='Existing unowned' and primary_owner_id is null) then raise exception 'EXISTING_TASK_CHANGED'; end if;
  raise notice 'IMPORT_ROLE_OWNERS_TESTS_PASSED';
end $$;
rollback;
