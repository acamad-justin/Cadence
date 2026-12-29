-- Workspace access tiers: Admin inherits Lead capabilities; Lead cannot grant or alter privileged access.
-- Existing members and recorded invitations remain unchanged; invalid legacy pending grants cannot be accepted.
begin;

create or replace function cadence_internal.can_manage_workspace_role(p_workspace_id uuid, p_target_role text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = p_workspace_id and wm.auth_user_id = (select auth.uid())
      and (
        (wm.workspace_role = 'admin' and p_target_role in ('admin','lead','member','viewer'))
        or (wm.workspace_role = 'lead' and p_target_role in ('member','viewer'))
      )
  );
$$;
revoke all on function cadence_internal.can_manage_workspace_role(uuid,text) from public, anon, authenticated;
grant execute on function cadence_internal.can_manage_workspace_role(uuid,text) to authenticated;

-- Recheck invitation grant authority when listed or accepted, including historical invitations
-- and invitations for an existing unlinked planning profile.
create or replace function cadence_internal.invitation_grant_valid(
  p_workspace_id uuid, p_issuer_id uuid, p_target_role text, p_email text
)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.workspace_members issuer
    where issuer.id = p_issuer_id and issuer.workspace_id = p_workspace_id
      and issuer.auth_user_id is not null
      and (
        (issuer.workspace_role = 'admin' and p_target_role in ('admin','lead','member','viewer'))
        or (
          issuer.workspace_role = 'lead' and p_target_role in ('member','viewer')
          and not exists (
            select 1 from public.workspace_members target
            where target.workspace_id = p_workspace_id and lower(btrim(target.email)) = lower(btrim(p_email))
              and target.workspace_role in ('admin','lead')
          )
        )
      )
  ) and not exists (
    select 1 from public.workspace_members linked
    where linked.workspace_id = p_workspace_id and lower(btrim(linked.email)) = lower(btrim(p_email))
      and linked.auth_user_id is not null
  );
$$;
revoke all on function cadence_internal.invitation_grant_valid(uuid,uuid,text,text) from public, anon, authenticated;

-- The RLS insert check itself resolves the current authenticated issuer, never trusting client attribution.
create or replace function cadence_internal.can_issue_workspace_invitation(
  p_workspace_id uuid, p_issuer_id uuid, p_target_role text, p_email text
)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_issuer_id = cadence_internal.current_member_id(p_workspace_id)
    and cadence_internal.can_manage_workspace_role(p_workspace_id, p_target_role)
    and cadence_internal.invitation_grant_valid(p_workspace_id, p_issuer_id, p_target_role, p_email);
$$;
revoke all on function cadence_internal.can_issue_workspace_invitation(uuid,uuid,text,text) from public, anon, authenticated;
grant execute on function cadence_internal.can_issue_workspace_invitation(uuid,uuid,text,text) to authenticated;

drop policy if exists workspace_invitations_insert on public.workspace_invitations;
create policy workspace_invitations_insert on public.workspace_invitations for insert to authenticated
  with check (status = 'pending' and not is_demo and
    cadence_internal.can_issue_workspace_invitation(workspace_id, invited_by_member_id, workspace_role, email));

drop policy if exists workspace_invitations_update on public.workspace_invitations;
create policy workspace_invitations_update on public.workspace_invitations for update to authenticated
  using (status = 'pending' and cadence_internal.can_manage_workspace_role(workspace_id,workspace_role))
  with check (status = 'revoked' and cadence_internal.can_manage_workspace_role(workspace_id,workspace_role));

drop policy if exists workspace_members_insert_lead on public.workspace_members;
create policy workspace_members_insert_lead on public.workspace_members for insert to authenticated
  with check (cadence_internal.can_manage_workspace_role(workspace_id,workspace_role) and auth_user_id is null and not is_demo);

drop policy if exists workspace_members_delete_planning on public.workspace_members;
create policy workspace_members_delete_planning on public.workspace_members for delete to authenticated
  using (cadence_internal.can_manage_workspace_role(workspace_id,workspace_role) and auth_user_id is null and not is_demo);

create or replace function public.cadence_my_workspace_invitations()
returns table(invitation_id uuid, workspace_name text, workspace_role text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text := cadence_internal.verified_onboarding_email();
begin
  if exists (select 1 from public.workspace_members m where m.auth_user_id = auth.uid()) then
    return;
  end if;
  return query select i.id, w.name, i.workspace_role
    from public.workspace_invitations i join public.workspaces w on w.id = i.workspace_id
    where lower(btrim(i.email)) = v_email and i.status = 'pending' and not i.is_demo and not w.is_demo
      and cadence_internal.invitation_grant_valid(i.workspace_id, i.invited_by_member_id, i.workspace_role, i.email)
    order by i.created_at desc, i.id;
end;
$$;

create or replace function public.cadence_accept_workspace_invitation(p_invitation_id uuid, p_display_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := cadence_internal.verified_onboarding_email();
  v_inv public.workspace_invitations%rowtype;
  v_member public.workspace_members%rowtype;
  v_display text := btrim(p_display_name);
begin
  if v_display is null or char_length(v_display) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Your name must be 2 to 80 characters.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if exists (select 1 from public.workspace_members where auth_user_id = v_user) then
    raise exception using errcode = '23505', message = 'Your account already belongs to a workspace.';
  end if;
  select i.* into v_inv from public.workspace_invitations i
    join public.workspaces w on w.id = i.workspace_id
    where i.id = p_invitation_id and lower(btrim(i.email)) = v_email
      and i.status = 'pending' and not i.is_demo and not w.is_demo
    for update of i;
  if not found then
    raise exception using errcode = '42501', message = 'This invitation is not available for your verified email.';
  end if;
  if not cadence_internal.invitation_grant_valid(v_inv.workspace_id, v_inv.invited_by_member_id, v_inv.workspace_role, v_inv.email) then
    raise exception using errcode = '42501', message = 'The invitation must be reissued by an authorized workspace administrator.';
  end if;
  if (select count(*) from public.workspace_members m where m.workspace_id = v_inv.workspace_id and lower(btrim(m.email)) = v_email) > 1 then
    raise exception using errcode = '23505', message = 'Ask the workspace administrator to resolve duplicate member records.';
  end if;
  select m.* into v_member from public.workspace_members m
    where m.workspace_id = v_inv.workspace_id and lower(btrim(m.email)) = v_email for update;
  if found then
    if v_member.auth_user_id is not null then
      raise exception using errcode = '23505', message = 'This member is already linked to an account.';
    end if;
    if not cadence_internal.invitation_grant_valid(v_inv.workspace_id, v_inv.invited_by_member_id, v_inv.workspace_role, v_inv.email) then
      raise exception using errcode = '42501', message = 'The invitation must be reissued by an authorized workspace administrator.';
    end if;
    update public.workspace_members set auth_user_id = v_user, workspace_role = v_inv.workspace_role,
      email = v_email, updated_at = now() where id = v_member.id;
  else
    insert into public.workspace_members(workspace_id, auth_user_id, email, display_name, workspace_role, is_demo)
      values(v_inv.workspace_id, v_user, v_email, v_display, v_inv.workspace_role, false);
  end if;
  update public.workspace_invitations set status = 'accepted', updated_at = now() where id = p_invitation_id;
  return v_inv.workspace_id;
end;
$$;

create or replace function public.cadence_update_planning_member(
  p_member_id uuid,
  p_display_name text,
  p_title text,
  p_workspace_role text
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_target public.workspace_members%rowtype;
begin
  select * into v_target from public.workspace_members where id = p_member_id for update;
  if not found then
    raise exception using errcode = '22023', message = 'Member not found.';
  end if;
  if not cadence_internal.is_workspace_admin_or_lead(v_target.workspace_id) then
    raise exception using errcode = '42501', message = 'Only workspace Admins or Leads can edit member profiles.';
  end if;
  if not cadence_internal.can_manage_workspace_role(v_target.workspace_id, v_target.workspace_role)
    or not cadence_internal.can_manage_workspace_role(v_target.workspace_id, coalesce(p_workspace_role, v_target.workspace_role)) then
    raise exception using errcode = '42501', message = 'Only workspace Admins can manage Admin or Lead profiles.';
  end if;
  if v_target.auth_user_id is not null then
    raise exception using errcode = '42501', message = 'Linked user accounts cannot be edited here.';
  end if;
  if p_workspace_role is not null and p_workspace_role not in ('admin', 'lead', 'member', 'viewer') then
    raise exception using errcode = '22023', message = 'Invalid workspace role.';
  end if;
  if p_display_name is not null and char_length(btrim(p_display_name)) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Display name must be 2 to 80 characters.';
  end if;

  update public.workspace_members
  set
    display_name = coalesce(nullif(btrim(p_display_name), ''), display_name),
    title = coalesce(btrim(p_title), title),
    workspace_role = coalesce(p_workspace_role, workspace_role),
    updated_at = now()
  where id = p_member_id;

  return p_member_id;
end;
$$;

revoke all on function public.cadence_my_workspace_invitations() from public, anon, authenticated;
grant execute on function public.cadence_my_workspace_invitations() to authenticated;
revoke all on function public.cadence_accept_workspace_invitation(uuid,text) from public, anon, authenticated;
grant execute on function public.cadence_accept_workspace_invitation(uuid,text) to authenticated;
revoke all on function public.cadence_update_planning_member(uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.cadence_update_planning_member(uuid,text,text,text) to authenticated;

commit;
