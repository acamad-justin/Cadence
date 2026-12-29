\set ON_ERROR_STOP on
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
select public.cadence_create_workspace('Synthetic staffing audit','Owner A') as wid \gset
select (public.cadence_create_project('STF','Staffing audit','Synthetic staffing checks')).id as pid \gset
select id as admin from public.workspace_members where auth_user_id=auth.uid() \gset
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','outsider@example.invalid','member',:'admin') returning id as inv \gset
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','invited@example.invalid','viewer',:'admin') returning id as v_inv \gset
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',false);
select public.cadence_accept_workspace_invitation(:'inv','Delivery');
select id as delivery from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('request.jwt.claim.sub','cccccccc-cccc-4ccc-8ccc-cccccccccccc',false);
select public.cadence_accept_workspace_invitation(:'v_inv','Observer');
select id as viewer from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
insert into public.project_role_slots(workspace_id,project_id,name,slug,display_order)
values (:'wid',:'pid','Stakeholder','stakeholder',99) returning id as observer \gset
select id as frontend from public.project_role_slots where project_id=:'pid' and name='Frontend' \gset
select id as backend from public.project_role_slots where project_id=:'pid' and name='Backend' \gset
select set_config('qa.staff_project',:'pid',true);
select set_config('qa.staff_viewer',:'viewer',true);
select set_config('qa.staff_frontend',:'frontend',true);
select set_config('qa.staff_observer',:'observer',true);
select public.cadence_assign_member_to_role_slot(:'pid',:'frontend',:'delivery');
select public.cadence_assign_member_to_role_slot(:'pid',:'backend',:'delivery');
select public.cadence_assign_member_to_role_slot(:'pid',:'observer',:'viewer');
do $$
declare
 p uuid:=current_setting('qa.staff_project')::uuid;
 v uuid:=current_setting('qa.staff_viewer')::uuid;
 f uuid:=current_setting('qa.staff_frontend')::uuid;
 o uuid:=current_setting('qa.staff_observer')::uuid;
begin
  begin
    insert into public.project_role_assignments(role_slot_id,project_id,member_id) values(f,p,v);
    raise exception 'VIEWER_DELIVERY_BYPASS';
  exception when check_violation then raise notice 'VIEWER_ASSIGNMENT_REJECTED'; end;
  begin
    update public.project_role_slots set name='Security' where id=o;
    raise exception 'OBSERVER_RENAME_BYPASS';
  exception when check_violation then raise notice 'OBSERVER_RENAME_REJECTED'; end;
end $$;
insert into public.tasks(workspace_id,project_id,key,title,status,responsible_role_id,primary_owner_id)
values (:'wid',:'pid','STF-101','Delivery task','backlog',:'frontend',:'delivery');
reset role;
update public.workspace_members set workspace_role='viewer' where id=:'delivery';
do $$
declare
 p uuid:=current_setting('qa.staff_project')::uuid;
 f uuid:=current_setting('qa.staff_frontend')::uuid;
begin
  if not exists(select 1 from public.project_role_assignments a join public.workspace_members m on m.id=a.member_id where a.role_slot_id=f and m.workspace_role='viewer') then raise exception 'LEGACY_ASSIGNMENT_REMOVED'; end if;
  begin
    update public.projects set lifecycle_stage='active' where id=p;
    raise exception 'LEGACY_VIEWER_STAFFING_BYPASS';
  exception when check_violation then
    if sqlerrm not like '%staff roles%' then raise; end if;
    raise notice 'LEGACY_VIEWER_STAFFING_REJECTED';
  end;
  raise notice 'ROLE_STAFFING_TESTS_PASSED';
end $$;
rollback;
