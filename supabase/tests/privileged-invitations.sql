\set ON_ERROR_STOP on
begin;
set role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
select public.cadence_create_workspace('Synthetic privilege audit','Owner A') as wid \gset
select id as administrator from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('qa.privilege_workspace',:'wid',true);
select set_config('qa.privilege_admin',:'administrator',true);
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','outsider@example.invalid','lead',:'administrator') returning id as lead_inv \gset
insert into public.workspace_members(workspace_id,email,display_name,workspace_role)
values (:'wid','privileged@example.invalid','Privileged planning member','admin') returning id as high_profile \gset
insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
values (:'wid','privileged@example.invalid','admin',:'administrator') returning id as high_inv \gset
insert into public.workspace_members(workspace_id,email,display_name,workspace_role)
values (:'wid','privileged-no-invite@example.invalid','Additional privileged planning member','lead');
select set_config('qa.high_profile',:'high_profile',true);
select set_config('qa.high_inv',:'high_inv',true);
select set_config('request.jwt.claim.sub','eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',false);
select public.cadence_accept_workspace_invitation(:'lead_inv','Lead B');
select id as lead from public.workspace_members where auth_user_id=auth.uid() \gset
select set_config('qa.privilege_lead',:'lead',true);
do $$
declare
  w uuid := current_setting('qa.privilege_workspace')::uuid;
  a uuid := current_setting('qa.privilege_admin')::uuid;
  l uuid := current_setting('qa.privilege_lead')::uuid;
  p uuid := current_setting('qa.high_profile')::uuid;
  i uuid := current_setting('qa.high_inv')::uuid;
  n integer;
  r text;
  low_profile uuid;
  low_inv uuid;
begin
  foreach r in array array['admin','lead'] loop
    begin
      insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
        values (w,r||'@denied.invalid',r,l);
      raise exception 'Lead granted privileged invitation %',r;
    exception when insufficient_privilege then null; end;
    begin
      insert into public.workspace_members(workspace_id,email,display_name,workspace_role)
        values (w,r||'@denied.invalid','Denied profile',r);
      raise exception 'Lead created privileged profile %',r;
    exception when insufficient_privilege then null; end;
  end loop;
  begin
    insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
      values (w,'forged@example.invalid','member',a);
    raise exception 'Lead forged Admin issuer';
  exception when insufficient_privilege then null; end;
  begin
    perform public.cadence_update_planning_member(p,'Tampered',null,'member');
    raise exception 'Lead downgraded privileged planning profile';
  exception when insufficient_privilege then null; end;
  delete from public.workspace_members where id=p;
  get diagnostics n=row_count;
  if n <> 0 then raise exception 'Lead deleted privileged planning profile'; end if;
  update public.workspace_invitations set status='revoked' where id=i;
  get diagnostics n=row_count;
  if n <> 0 then raise exception 'Lead revoked privileged invitation'; end if;
  begin
    insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
      values (w,'privileged-no-invite@example.invalid','member',l);
    raise exception 'Lead invited privileged planning profile as basic role';
  exception when insufficient_privilege then null; end;
  insert into public.workspace_members(workspace_id,email,display_name,workspace_role)
    values(w,'member@example.invalid','Member profile','member') returning id into low_profile;
  begin
    perform public.cadence_update_planning_member(low_profile,null,null,'admin');
    raise exception 'Lead elevated basic profile';
  exception when insufficient_privilege then null; end;
  insert into public.workspace_invitations(workspace_id,email,workspace_role,invited_by_member_id)
    values (w,'member@example.invalid','member',l) returning id into low_inv;
  update public.workspace_invitations set status='revoked' where id=low_inv;
  get diagnostics n=row_count;
  if n <> 1 then raise exception 'Lead could not revoke basic invitation'; end if;
  raise notice 'PRIVILEGED_INVITATION_TESTS_PASSED';
end $$;
select set_config('request.jwt.claim.sub','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',false);
update public.workspace_invitations set status='revoked' where id=:'high_inv';
rollback;
