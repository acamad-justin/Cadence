\set ON_ERROR_STOP on
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
select public.cadence_create_workspace('Synthetic launch audit','Owner A') as wid \gset
select (public.cadence_create_project('LCH','Launch audit','Synthetic launch checks')).id as pid \gset
select id as admin from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('qa.launch_project',:'pid',true);

do $$
declare p uuid := current_setting('qa.launch_project')::uuid;
begin
  begin
    update public.projects set lifecycle_stage='active', setup_completed_at=now() where id=p;
    raise exception 'EMPTY_PROJECT_LAUNCHED';
  exception when check_violation then raise notice 'EMPTY_PROJECT_DENIED: %', sqlerrm; end;
  begin
    update public.projects set lifecycle_stage='ready_to_launch' where id=p;
    raise exception 'EMPTY_PROJECT_MARKED_READY';
  exception when check_violation then raise notice 'EMPTY_PROJECT_READY_DENIED: %', sqlerrm; end;
  begin
    update public.projects set setup_completed_at=now() where id=p;
    raise exception 'SETUP_TIMESTAMP_BYPASS';
  exception when check_violation then raise notice 'SETUP_TIMESTAMP_DENIED: %', sqlerrm; end;
end $$;

insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','outsider@example.invalid','member',:'admin') returning id as owner_inv \gset
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','invited@example.invalid','member',:'admin') returning id as qa_inv \gset
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',false);
select public.cadence_accept_workspace_invitation(:'owner_inv','Test owner');
select id as owner_id from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('request.jwt.claim.sub','cccccccc-cccc-4ccc-8ccc-cccccccccccc',false);
select public.cadence_accept_workspace_invitation(:'qa_inv','Test QA');
select id as qa_id from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
insert into public.project_members(project_id,member_id,project_role)
values (:'pid',:'owner_id','backend'), (:'pid',:'qa_id','qa');
insert into public.tasks(workspace_id,project_id,key,title,status,primary_owner_id)
values (:'wid',:'pid','LCH-100','Needs approval coverage','ready',:'owner_id') returning id as tid \gset

do $$
declare p uuid := current_setting('qa.launch_project')::uuid;
begin
  begin
    update public.projects set lifecycle_stage='active' where id=p;
    raise exception 'UNCOVERED_PROJECT_LAUNCHED';
  exception when check_violation then raise notice 'UNCOVERED_PROJECT_DENIED: %', sqlerrm; end;
  if not exists(select 1 from public.projects where id=p and lifecycle_stage='planning' and setup_completed_at is null) then
    raise exception 'REJECTED_LAUNCH_MUTATED_PROJECT';
  end if;
end $$;

update public.tasks set reviewer_id=:'admin',qa_owner_id=:'qa_id' where id=:'tid';
update public.projects set lifecycle_stage='active' where id=:'pid';
select setup_completed_at as launched_at from public.projects where id=:'pid' \gset
insert into public.tasks(workspace_id,project_id,key,title,status)
values (:'wid',:'pid','LCH-101','Follow-up planning','backlog');
update public.projects set name='Launched project remains editable' where id=:'pid';

do $$
declare p uuid := current_setting('qa.launch_project')::uuid;
begin
  if not exists(select 1 from public.projects where id=p and lifecycle_stage='active' and setup_step='launch' and setup_completed_at is not null) then
    raise exception 'VALID_LAUNCH_FAILED';
  end if;
  begin
    update public.projects set setup_completed_at=null where id=p;
    raise exception 'LAUNCH_TIMESTAMP_CHANGED';
  exception when check_violation then raise notice 'LAUNCH_TIMESTAMP_CHANGE_DENIED: %', sqlerrm; end;
  raise notice 'LAUNCH_READINESS_TESTS_PASSED';
end $$;
rollback;
