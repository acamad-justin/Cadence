-- Workspace onboarding: one linked workspace per verified account.
-- Run after migrations 001 through 004. All operations use the caller's auth identity.
begin;

create or replace function cadence_internal.verified_onboarding_email()
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_email text;
begin
  if auth.uid() is null then
    raise exception using errcode = '42501', message = 'Sign in before setting up a workspace.';
  end if;
  select lower(btrim(u.email)) into v_email from auth.users u
    where u.id = auth.uid() and u.email_confirmed_at is not null;
  if v_email is null or v_email = '' then
    raise exception using errcode = '42501', message = 'Verify your email before setting up a workspace.';
  end if;
  return v_email;
end;
$$;
revoke all on function cadence_internal.verified_onboarding_email() from public, anon, authenticated;

create or replace function public.cadence_create_workspace(p_name text, p_display_name text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_email text := cadence_internal.verified_onboarding_email();
  v_id uuid := gen_random_uuid();
  v_name text := btrim(p_name);
  v_display text := btrim(p_display_name);
  v_slug text;
begin
  if v_name is null or char_length(v_name) not between 2 and 80
    or v_display is null or char_length(v_display) not between 2 and 80 then
    raise exception using errcode = '22023', message = 'Workspace name and your name must be 2 to 80 characters.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 0));
  if exists (select 1 from public.workspace_members where auth_user_id = v_user) then
    raise exception using errcode = '23505', message = 'Your account already belongs to a workspace.';
  end if;
  v_slug := trim(both '-' from regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'));
  v_slug := coalesce(nullif(left(v_slug, 60), ''), 'workspace') || '-' || v_id::text;
  insert into public.workspaces(id, name, slug, is_demo) values(v_id, v_name, v_slug, false);
  insert into public.workspace_members(workspace_id, auth_user_id, email, display_name, title, workspace_role, is_demo)
    values(v_id, v_user, v_email, v_display, 'Workspace owner', 'admin', false);
  return v_id;
end;
$$;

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
  if (select count(*) from public.workspace_members m where m.workspace_id = v_inv.workspace_id and lower(btrim(m.email)) = v_email) > 1 then
    raise exception using errcode = '23505', message = 'Ask the workspace administrator to resolve duplicate member records.';
  end if;
  select m.* into v_member from public.workspace_members m
    where m.workspace_id = v_inv.workspace_id and lower(btrim(m.email)) = v_email for update;
  if found then
    if v_member.auth_user_id is not null then
      raise exception using errcode = '23505', message = 'This member is already linked to an account.';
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

revoke all on function public.cadence_create_workspace(text,text) from public, anon, authenticated;
revoke all on function public.cadence_my_workspace_invitations() from public, anon, authenticated;
revoke all on function public.cadence_accept_workspace_invitation(uuid,text) from public, anon, authenticated;
grant execute on function public.cadence_create_workspace(text,text) to authenticated;
grant execute on function public.cadence_my_workspace_invitations() to authenticated;
grant execute on function public.cadence_accept_workspace_invitation(uuid,text) to authenticated;

-- Member profiles are not authentication grants. Only a verified invitation can link one.
drop policy if exists workspace_members_insert_lead on public.workspace_members;
create policy workspace_members_insert_lead on public.workspace_members for insert to authenticated
  with check (cadence_internal.is_workspace_admin_or_lead(workspace_id) and auth_user_id is null and not is_demo);
revoke update on public.workspace_members from public, anon, authenticated;
grant update(availability_status, availability_note, weekly_capacity_hours, updated_at) on public.workspace_members to authenticated;

-- Freeze tenancy keys for client updates. Identity linking occurs only through the RPC.
revoke update on public.projects from public, anon, authenticated;
grant update(name, summary, status, target_date, updated_at) on public.projects to authenticated;
revoke update on public.project_members from public, anon, authenticated;
grant update(project_id, member_id, project_role) on public.project_members to authenticated;
revoke update on public.milestones from public, anon, authenticated;
grant update(title, description, target_date, status, updated_at) on public.milestones to authenticated;
revoke update on public.tasks from public, anon, authenticated;
grant update(milestone_id, title, description, acceptance_criteria, status, priority,
  primary_owner_id, reviewer_id, qa_owner_id, estimated_hours, due_date,
  is_blocked, blocker_reason, blocker_owner_id, blocker_next_action, blocked_since,
  status_changed_at, completed_at, updated_at) on public.tasks to authenticated;

revoke update on public.workspace_invitations from public, anon, authenticated;
grant update(status, updated_at) on public.workspace_invitations to authenticated;
drop policy if exists workspace_invitations_update on public.workspace_invitations;
create policy workspace_invitations_update on public.workspace_invitations for update to authenticated
  using (cadence_internal.is_workspace_admin_or_lead(workspace_id))
  with check (cadence_internal.is_workspace_admin_or_lead(workspace_id) and status = 'revoked');

-- References must stay inside the same workspace, even when a client knows a foreign UUID.
create or replace function cadence_internal.enforce_workspace_boundary()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_workspace uuid;
  v_other uuid;
  v_member uuid;
begin
  if TG_TABLE_NAME = 'project_members' then
    if TG_OP = 'UPDATE' and (new.project_id is distinct from old.project_id or new.member_id is distinct from old.member_id) then
      raise exception using errcode = '23514', message = 'Project member identity cannot be changed.';
    end if;
    select workspace_id into v_workspace from public.projects where id = new.project_id;
    select workspace_id into v_other from public.workspace_members where id = new.member_id;
    if v_workspace is distinct from v_other then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
  elsif TG_TABLE_NAME = 'tasks' then
    select workspace_id into v_workspace from public.projects where id = new.project_id;
    if v_workspace is distinct from new.workspace_id then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
    foreach v_member in array array[new.primary_owner_id, new.reviewer_id, new.qa_owner_id, new.blocker_owner_id] loop
      if v_member is not null and not exists(select 1 from public.workspace_members where id = v_member and workspace_id = v_workspace) then
        raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.';
      end if;
    end loop;
    if new.milestone_id is not null and not exists(select 1 from public.milestones where id = new.milestone_id and project_id = new.project_id) then
      raise exception using errcode = '23514', message = 'Milestone must belong to the same project.';
    end if;
  elsif TG_TABLE_NAME in ('task_supporters','task_dependencies','task_links','task_checkins') then
    select workspace_id into v_workspace from public.tasks where id = new.task_id;
    if TG_TABLE_NAME = 'task_dependencies' then
      select workspace_id into v_other from public.tasks where id = new.depends_on_task_id;
    else
      if TG_TABLE_NAME = 'task_supporters' then v_member := new.member_id;
      elsif TG_TABLE_NAME = 'task_links' then v_member := new.added_by_member_id;
      else v_member := new.author_member_id;
      end if;
      select workspace_id into v_other from public.workspace_members where id = v_member;
    end if;
    if v_workspace is distinct from v_other then raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.'; end if;
  elsif TG_TABLE_NAME = 'workspace_invitations' then
    if not exists(select 1 from public.workspace_members where id = new.invited_by_member_id and workspace_id = new.workspace_id) then
      raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.';
    end if;
  elsif TG_TABLE_NAME = 'activity_events' then
    if not exists(select 1 from public.workspace_members where id = new.actor_member_id and workspace_id = new.workspace_id)
      or (new.project_id is not null and not exists(select 1 from public.projects where id = new.project_id and workspace_id = new.workspace_id))
      or (new.task_id is not null and not exists(select 1 from public.tasks where id = new.task_id and workspace_id = new.workspace_id)) then
      raise exception using errcode = '23514', message = 'Cross-workspace reference is not allowed.';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function cadence_internal.enforce_workspace_boundary() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['project_members','tasks','task_supporters','task_dependencies','task_links','task_checkins','workspace_invitations','activity_events'] loop
    execute format('drop trigger if exists cadence_workspace_boundary on public.%I', t);
    execute format('create trigger cadence_workspace_boundary before insert or update on public.%I for each row execute function cadence_internal.enforce_workspace_boundary()', t);
  end loop;
end;
$$;
commit;
