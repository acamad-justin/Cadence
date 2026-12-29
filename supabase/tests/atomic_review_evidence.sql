-- Run against a disposable database with migrations 001-012 (or later) applied.
-- These are synthetic identities from the local PostgreSQL test auth bootstrap.
-- All fixtures and the fault injection trigger are rolled back.
\set ON_ERROR_STOP on
begin;

create function public.qa_reject_review_history() returns trigger language plpgsql as $$
begin
  if current_setting('qa.fail_review_history', true) = 'yes' and new.metadata->>'to' = 'review' then
    raise exception 'Injected review activity failure' using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger qa_reject_review_history before insert on public.activity_events
  for each row execute function public.qa_reject_review_history();

set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
select public.cadence_create_workspace('Atomic evidence QA','Owner A') as wid \gset
select (public.cadence_create_project('EVD','Review evidence','Atomic submission regression')).id as pid \gset
select id as admin from public.workspace_members where auth_user_id=auth.uid() \gset
update public.projects set require_review_evidence=true where id=:'pid';
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
  values (:'wid','outsider@example.invalid','member',:'admin') returning id as inv \gset
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',true);
select public.cadence_accept_workspace_invitation(:'inv','Test member');
select id as member from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',true);
insert into public.project_members(project_id,member_id,project_role) values (:'pid',:'member','frontend');
insert into public.tasks(workspace_id,project_id,key,title,status,primary_owner_id,reviewer_id)
  values (:'wid',:'pid','EVD-001','Review evidence task','ready',:'member',:'admin') returning id as tid \gset

select set_config('qa.task',:'tid',true);
select set_config('qa.owner',:'member',true);
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',true);
do $$
declare v_task uuid := current_setting('qa.task')::uuid;
begin
  begin
    perform public.cadence_transition_task(v_task,'in_progress','',false,null,'PR #0','https://example.invalid/evidence');
    raise exception 'Evidence was accepted outside review submission';
  exception when invalid_parameter_value then null;
  end;
  if exists (select 1 from public.task_links where task_id=v_task)
     or (select status from public.tasks where id=v_task) <> 'ready'
  then raise exception 'Wrong-transition evidence modified the task'; end if;
end;
$$;
-- Legacy default/three-argument call still works after replacement.
select public.cadence_transition_task(:'tid','in_progress','');

do $$
declare v_task uuid := current_setting('qa.task')::uuid;
begin
  begin
    perform public.cadence_transition_task(v_task,'review','',false,'Ready to review');
    raise exception 'Missing evidence was accepted';
  exception when check_violation then null;
  end;
  begin
    perform public.cadence_transition_task(v_task,'review','',false,'Ready to review','Bad URL','javascript:alert(1)');
    raise exception 'Invalid evidence URL was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.cadence_transition_task(v_task,'review','',false,'Ready to review','x','https://example.invalid/evidence');
    raise exception 'Invalid evidence label was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.cadence_transition_task(v_task,'review','',false,'Ready to review','Missing URL',null);
    raise exception 'Partial evidence was accepted';
  exception when invalid_parameter_value then null;
  end;
  if exists (select 1 from public.task_links where task_id=v_task) then raise exception 'Invalid submission wrote evidence'; end if;
end;
$$;

-- Fail the final activity insert, after the link, status update and check-in.
select set_config('qa.fail_review_history','yes',true);
do $$
declare v_task uuid := current_setting('qa.task')::uuid;
begin
  begin
    perform public.cadence_transition_task(v_task,'review','',false,'Ready to review','PR #42','https://github.com/example/cadence/pull/42');
    raise exception 'Injected failure was not reached';
  exception when check_violation then
    if sqlerrm <> 'Injected review activity failure' then raise; end if;
  end;
  if exists (select 1 from public.task_links where task_id=v_task)
     or exists (select 1 from public.task_checkins where task_id=v_task)
     or exists (select 1 from public.activity_events where task_id=v_task and metadata->>'to'='review')
     or (select status from public.tasks where id=v_task) <> 'in_progress'
  then raise exception 'Partial review submission escaped rollback'; end if;
end;
$$;
select set_config('qa.fail_review_history','no',true);

select public.cadence_transition_task(:'tid','review','',false,'Ready to review','  PR #42  ','https://github.com/example/cadence/pull/42');

do $$
declare v_task uuid := current_setting('qa.task')::uuid;
begin
  if (select status from public.tasks where id=v_task) <> 'review' then raise exception 'Task status was not updated'; end if;
  if (select count(*) from public.task_links where task_id=v_task and kind='github_pr' and label='PR #42'
      and url='https://github.com/example/cadence/pull/42' and added_by_member_id=current_setting('qa.owner')::uuid) <> 1
  then raise exception 'Evidence was not saved exactly once with correct metadata'; end if;
  if (select count(*) from public.task_checkins where task_id=v_task and summary='Ready to review'
      and evidence_url='https://github.com/example/cadence/pull/42') <> 1
  then raise exception 'Review check-in did not record evidence'; end if;
  if (select count(*) from public.activity_events where task_id=v_task and metadata->>'to'='review') <> 1
  then raise exception 'Review history was not recorded exactly once'; end if;
  begin
    perform public.cadence_transition_task(v_task,'review','',false,'Duplicate request','PR #43','https://github.com/example/cadence/pull/43');
    raise exception 'Stale duplicate submission succeeded';
  exception when invalid_parameter_value then null;
  end;
  if (select count(*) from public.task_links where task_id=v_task) <> 1 then raise exception 'Stale duplicate left evidence behind'; end if;
end;
$$;
rollback;
