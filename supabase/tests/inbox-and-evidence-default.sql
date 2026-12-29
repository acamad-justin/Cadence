\set ON_ERROR_STOP on
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
select public.cadence_create_workspace('Synthetic inbox audit','Owner A') as wid \gset
select id as admin from public.workspace_members where auth_user_id=auth.uid() \gset
select (public.cadence_create_project('INB','Inbox QA','Synthetic evidence default')).id as pid \gset
select set_config('qa.inbox_workspace',:'wid',true);
select set_config('qa.inbox_admin',:'admin',true);
select set_config('qa.inbox_project',:'pid',true);
do $$begin
 if not (select require_review_evidence from public.projects where id=current_setting('qa.inbox_project')::uuid) then raise exception 'Evidence default was not applied'; end if;
end$$;
update public.projects set require_review_evidence=false where id=:'pid';
insert into public.inbox_read_receipts(workspace_id,member_id,item_key) values (:'wid',:'admin','assignment:test:owner');
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','outsider@example.invalid','member',:'admin') returning id as inv \gset
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',false);
select public.cadence_accept_workspace_invitation(:'inv','Member B');
select id as member from public.workspace_members where auth_user_id=auth.uid() \gset
do $$begin
 if exists(select 1 from public.inbox_read_receipts where workspace_id=current_setting('qa.inbox_workspace')::uuid) then raise exception 'Other user receipts leaked'; end if;
 begin
  insert into public.inbox_read_receipts(workspace_id,member_id,item_key) values(current_setting('qa.inbox_workspace')::uuid,current_setting('qa.inbox_admin')::uuid,'spoof');
  raise exception 'Spoofed receipt accepted';
 exception when insufficient_privilege then null;
 end;
end$$;
insert into public.inbox_read_receipts(workspace_id,member_id,item_key) values (:'wid',:'member','review:test:member') on conflict do nothing;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
do $$begin
 if (select count(*) from public.inbox_read_receipts where workspace_id=current_setting('qa.inbox_workspace')::uuid)<>1 then raise exception 'Receipt isolation failed';end if;
 if (select require_review_evidence from public.projects where id=current_setting('qa.inbox_project')::uuid) then raise exception 'Explicit evidence opt-out failed';end if;
 raise notice 'INBOX_PRIVACY_AND_EVIDENCE_DEFAULT_PASSED';
end$$;
rollback;
