-- New projects require evidence; existing settings stay unchanged.
begin;
alter table public.projects alter column require_review_evidence set default true;
create or replace function public.cadence_create_project(
  p_key text,
  p_name text,
  p_summary text,
  p_target_date date default null
)
returns public.projects
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_workspace_id uuid;
  v_member_id uuid;
  v_key text := upper(btrim(coalesce(p_key, '')));
  v_name text := btrim(coalesce(p_name, ''));
  v_summary text := btrim(coalesce(p_summary, ''));
  v_project public.projects%rowtype;
  v_lead_slot_id uuid;
begin
  select wm.workspace_id, wm.id into v_workspace_id, v_member_id
  from public.workspace_members wm
  where wm.auth_user_id = (select auth.uid())
  limit 1;

  if v_workspace_id is null or v_member_id is null then
    raise exception 'No accessible workspace found for your account.' using errcode = '42501';
  end if;

  if not cadence_internal.is_workspace_admin_or_lead(v_workspace_id) then
    raise exception 'Only workspace Admins or Leads can create projects.' using errcode = '42501';
  end if;

  if v_key !~ '^[A-Z0-9]{2,8}$' then
    raise exception 'Project key must be 2 to 8 letters or numbers.' using errcode = '22023';
  end if;

  if char_length(v_name) not between 2 and 80 then
    raise exception 'Project name must be 2 to 80 characters.' using errcode = '22023';
  end if;

  if char_length(v_summary) not between 4 and 400 then
    raise exception 'Project summary must be 4 to 400 characters.' using errcode = '22023';
  end if;

  insert into public.projects (
    workspace_id,
    key,
    name,
    summary,
    status,
    target_date,
    lifecycle_stage,
    setup_step,
    setup_completed_at,
    require_review_evidence,
    is_demo
  )
  values (
    v_workspace_id,
    v_key,
    v_name,
    v_summary,
    'active',
    p_target_date,
    'planning',
    'details',
    null,
    true,
    false
  )
  returning * into v_project;

  insert into public.project_members (project_id, member_id, project_role)
  values (v_project.id, v_member_id, 'project_lead');

  insert into public.project_role_slots (workspace_id, project_id, name, slug, display_order, is_default_slot)
  values
    (v_workspace_id, v_project.id, 'Project Lead', 'project_lead', 0, true),
    (v_workspace_id, v_project.id, 'Frontend', 'frontend', 1, true),
    (v_workspace_id, v_project.id, 'Backend', 'backend', 2, true),
    (v_workspace_id, v_project.id, 'Database', 'database', 3, true),
    (v_workspace_id, v_project.id, 'QA', 'qa', 4, true),
    (v_workspace_id, v_project.id, 'Flexible', 'flexible', 5, true),
    (v_workspace_id, v_project.id, 'Designer', 'designer', 6, true);

  select id into v_lead_slot_id
  from public.project_role_slots
  where project_id = v_project.id and slug = 'project_lead'
  limit 1;

  if v_lead_slot_id is not null then
    insert into public.project_role_assignments (role_slot_id, project_id, member_id)
    values (v_lead_slot_id, v_project.id, v_member_id);
  end if;

  insert into public.activity_events (workspace_id, project_id, actor_member_id, action, summary, metadata)
  values (
    v_workspace_id,
    v_project.id,
    v_member_id,
    'project_created',
    format('Created project %s: %s.', v_project.key, v_project.name),
    '{}'::jsonb
  );

  return v_project;
end;
$$;
commit;
