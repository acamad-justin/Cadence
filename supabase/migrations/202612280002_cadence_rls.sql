-- Cadence MVP Row-Level Security Policies
-- Enforces invitation-only workspace membership, workspace roles, and project-scoped writes.
-- Uses a private schema for SECURITY DEFINER lookup helpers with explicit search_path = ''.

create schema if not exists cadence_internal;
revoke all on schema cadence_internal from public;
grant usage on schema cadence_internal to authenticated;

create or replace function cadence_internal.current_member_id(p_workspace_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select wm.id
  from public.workspace_members wm
  where wm.workspace_id = p_workspace_id
    and wm.auth_user_id = (select auth.uid())
  limit 1;
$$;

create or replace function cadence_internal.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.auth_user_id = (select auth.uid())
  );
$$;

create or replace function cadence_internal.is_workspace_admin_or_lead(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.auth_user_id = (select auth.uid())
      and wm.workspace_role in ('admin', 'lead')
  );
$$;

create or replace function cadence_internal.can_manage_project(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.projects p
    join public.workspace_members wm on wm.workspace_id = p.workspace_id
    left join public.project_members pm on pm.project_id = p.id and pm.member_id = wm.id
    where p.id = p_project_id
      and wm.auth_user_id = (select auth.uid())
      and wm.workspace_role <> 'viewer'
      and (
        wm.workspace_role in ('admin', 'lead')
        or pm.project_role = 'project_lead'
      )
  );
$$;

create or replace function cadence_internal.can_mutate_project_tasks(p_project_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.projects p
    join public.workspace_members wm on wm.workspace_id = p.workspace_id
    left join public.project_members pm on pm.project_id = p.id and pm.member_id = wm.id
    where p.id = p_project_id
      and wm.auth_user_id = (select auth.uid())
      and wm.workspace_role <> 'viewer'
      and (
        wm.workspace_role in ('admin', 'lead')
        or pm.member_id is not null
      )
  );
$$;

revoke execute on function cadence_internal.current_member_id(uuid) from public, anon;
revoke execute on function cadence_internal.is_workspace_member(uuid) from public, anon;
revoke execute on function cadence_internal.is_workspace_admin_or_lead(uuid) from public, anon;
revoke execute on function cadence_internal.can_manage_project(uuid) from public, anon;
revoke execute on function cadence_internal.can_mutate_project_tasks(uuid) from public, anon;

grant execute on function cadence_internal.current_member_id(uuid) to authenticated;
grant execute on function cadence_internal.is_workspace_member(uuid) to authenticated;
grant execute on function cadence_internal.is_workspace_admin_or_lead(uuid) to authenticated;
grant execute on function cadence_internal.can_manage_project(uuid) to authenticated;
grant execute on function cadence_internal.can_mutate_project_tasks(uuid) to authenticated;

-- Enable RLS on every table in public
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.workspace_invitations enable row level security;
alter table public.projects enable row level security;
alter table public.project_members enable row level security;
alter table public.milestones enable row level security;
alter table public.tasks enable row level security;
alter table public.task_supporters enable row level security;
alter table public.task_dependencies enable row level security;
alter table public.task_links enable row level security;
alter table public.task_checkins enable row level security;
alter table public.activity_events enable row level security;

-- workspaces
create policy workspaces_select on public.workspaces
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(id)));

-- workspace_members
create policy workspace_members_select on public.workspace_members
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(workspace_id)));

create policy workspace_members_update_self_or_lead on public.workspace_members
  for update to authenticated
  using (
    (select cadence_internal.is_workspace_admin_or_lead(workspace_id))
    or (auth_user_id = (select auth.uid()) and workspace_role <> 'viewer')
  )
  with check (
    (select cadence_internal.is_workspace_admin_or_lead(workspace_id))
    or (auth_user_id = (select auth.uid()) and workspace_role <> 'viewer')
  );

-- workspace_invitations (admin/lead only)
create policy workspace_invitations_select on public.workspace_invitations
  for select to authenticated
  using ((select cadence_internal.is_workspace_admin_or_lead(workspace_id)));

create policy workspace_invitations_insert on public.workspace_invitations
  for insert to authenticated
  with check ((select cadence_internal.is_workspace_admin_or_lead(workspace_id)));

create policy workspace_invitations_update on public.workspace_invitations
  for update to authenticated
  using ((select cadence_internal.is_workspace_admin_or_lead(workspace_id)))
  with check ((select cadence_internal.is_workspace_admin_or_lead(workspace_id)));

-- projects
create policy projects_select on public.projects
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(workspace_id)));

create policy projects_insert on public.projects
  for insert to authenticated
  with check ((select cadence_internal.is_workspace_admin_or_lead(workspace_id)));

create policy projects_update on public.projects
  for update to authenticated
  using ((select cadence_internal.can_manage_project(id)))
  with check ((select cadence_internal.can_manage_project(id)));

create policy projects_delete on public.projects
  for delete to authenticated
  using ((select cadence_internal.is_workspace_admin_or_lead(workspace_id)));

-- project_members
create policy project_members_select on public.project_members
  for select to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = project_members.project_id
        and (select cadence_internal.is_workspace_member(p.workspace_id))
    )
  );

create policy project_members_insert on public.project_members
  for insert to authenticated
  with check ((select cadence_internal.can_manage_project(project_id)));

create policy project_members_update on public.project_members
  for update to authenticated
  using ((select cadence_internal.can_manage_project(project_id)))
  with check ((select cadence_internal.can_manage_project(project_id)));

create policy project_members_delete on public.project_members
  for delete to authenticated
  using ((select cadence_internal.can_manage_project(project_id)));

-- milestones
create policy milestones_select on public.milestones
  for select to authenticated
  using (
    exists (
      select 1 from public.projects p
      where p.id = milestones.project_id
        and (select cadence_internal.is_workspace_member(p.workspace_id))
    )
  );

create policy milestones_insert on public.milestones
  for insert to authenticated
  with check ((select cadence_internal.can_manage_project(project_id)));

create policy milestones_update on public.milestones
  for update to authenticated
  using ((select cadence_internal.can_manage_project(project_id)))
  with check ((select cadence_internal.can_manage_project(project_id)));

create policy milestones_delete on public.milestones
  for delete to authenticated
  using ((select cadence_internal.can_manage_project(project_id)));

-- tasks
create policy tasks_select on public.tasks
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(workspace_id)));

create policy tasks_insert on public.tasks
  for insert to authenticated
  with check ((select cadence_internal.can_mutate_project_tasks(project_id)));

create policy tasks_update on public.tasks
  for update to authenticated
  using ((select cadence_internal.can_mutate_project_tasks(project_id)))
  with check ((select cadence_internal.can_mutate_project_tasks(project_id)));

create policy tasks_delete on public.tasks
  for delete to authenticated
  using ((select cadence_internal.can_manage_project(project_id)));

-- task_supporters
create policy task_supporters_select on public.task_supporters
  for select to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_supporters.task_id
        and (select cadence_internal.is_workspace_member(t.workspace_id))
    )
  );

create policy task_supporters_insert on public.task_supporters
  for insert to authenticated
  with check (
    exists (
      select 1 from public.tasks t
      where t.id = task_supporters.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

create policy task_supporters_delete on public.task_supporters
  for delete to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_supporters.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

-- task_dependencies
create policy task_dependencies_select on public.task_dependencies
  for select to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_dependencies.task_id
        and (select cadence_internal.is_workspace_member(t.workspace_id))
    )
  );

create policy task_dependencies_insert on public.task_dependencies
  for insert to authenticated
  with check (
    exists (
      select 1 from public.tasks t
      where t.id = task_dependencies.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

create policy task_dependencies_delete on public.task_dependencies
  for delete to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_dependencies.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

-- task_links
create policy task_links_select on public.task_links
  for select to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_links.task_id
        and (select cadence_internal.is_workspace_member(t.workspace_id))
    )
  );

create policy task_links_insert on public.task_links
  for insert to authenticated
  with check (
    exists (
      select 1 from public.tasks t
      where t.id = task_links.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

create policy task_links_delete on public.task_links
  for delete to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_links.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

-- task_checkins
create policy task_checkins_select on public.task_checkins
  for select to authenticated
  using (
    exists (
      select 1 from public.tasks t
      where t.id = task_checkins.task_id
        and (select cadence_internal.is_workspace_member(t.workspace_id))
    )
  );

create policy task_checkins_insert on public.task_checkins
  for insert to authenticated
  with check (
    exists (
      select 1 from public.tasks t
      where t.id = task_checkins.task_id
        and (select cadence_internal.can_mutate_project_tasks(t.project_id))
    )
  );

-- activity_events (append-only log for non-viewers)
create policy activity_events_select on public.activity_events
  for select to authenticated
  using ((select cadence_internal.is_workspace_member(workspace_id)));

create policy activity_events_insert on public.activity_events
  for insert to authenticated
  with check (
    (select cadence_internal.is_workspace_member(workspace_id))
    and actor_member_id = (select cadence_internal.current_member_id(workspace_id))
    and exists (
      select 1 from public.workspace_members wm
      where wm.id = actor_member_id and wm.workspace_role <> 'viewer'
    )
  );
