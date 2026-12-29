-- Cadence MVP Schema (PostgreSQL / Supabase)
-- Run as migration 1 before 202612280002_cadence_rls.sql

create extension if not exists pgcrypto;

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 2 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9-]+$'),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  auth_user_id uuid unique,
  email text not null,
  display_name text not null check (char_length(display_name) between 2 and 80),
  title text not null default '',
  workspace_role text not null check (workspace_role in ('admin', 'lead', 'member', 'viewer')),
  availability_status text not null default 'available'
    check (availability_status in ('available', 'focused', 'limited', 'out_of_office')),
  weekly_capacity_hours numeric(5,2) not null default 32
    check (weekly_capacity_hours >= 0 and weekly_capacity_hours <= 60),
  availability_note text not null default '',
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, email)
);

create table if not exists public.workspace_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null,
  workspace_role text not null check (workspace_role in ('admin', 'lead', 'member', 'viewer')),
  status text not null default 'pending' check (status in ('pending', 'accepted', 'revoked')),
  invited_by_member_id uuid not null references public.workspace_members(id) on delete restrict,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  key text not null check (key ~ '^[A-Z0-9]{2,8}$'),
  name text not null check (char_length(name) between 2 and 80),
  summary text not null default '',
  status text not null default 'active' check (status in ('active', 'on_hold', 'completed', 'archived')),
  target_date date,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, key)
);

create table if not exists public.project_members (
  project_id uuid not null references public.projects(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  project_role text not null check (
    project_role in ('project_lead', 'developer', 'intern', 'designer', 'qa_lead', 'reviewer', 'stakeholder')
  ),
  created_at timestamptz not null default now(),
  primary key (project_id, member_id)
);

create table if not exists public.milestones (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  title text not null check (char_length(title) between 2 and 100),
  description text not null default '',
  target_date date not null,
  status text not null default 'planned' check (status in ('planned', 'active', 'completed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  key text not null,
  milestone_id uuid references public.milestones(id) on delete set null,
  title text not null check (char_length(title) between 3 and 140),
  description text not null default '',
  acceptance_criteria text not null default '',
  status text not null default 'backlog'
    check (status in ('backlog', 'ready', 'in_progress', 'review', 'qa', 'done')),
  priority text not null default 'medium'
    check (priority in ('urgent', 'high', 'medium', 'low')),
  primary_owner_id uuid references public.workspace_members(id) on delete set null,
  reviewer_id uuid references public.workspace_members(id) on delete set null,
  qa_owner_id uuid references public.workspace_members(id) on delete set null,
  estimated_hours numeric(6,2) not null default 4 check (estimated_hours >= 0.5 and estimated_hours <= 160),
  due_date date,
  is_blocked boolean not null default false,
  blocker_reason text,
  blocker_owner_id uuid references public.workspace_members(id) on delete set null,
  blocker_next_action text,
  blocked_since timestamptz,
  status_changed_at timestamptz not null default now(),
  completed_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, key),
  constraint tasks_blocker_integrity check (
    (is_blocked = false and blocker_reason is null and blocker_next_action is null)
    or (
      is_blocked = true
      and blocker_reason is not null
      and char_length(btrim(blocker_reason)) >= 4
      and blocker_owner_id is not null
      and blocker_next_action is not null
      and char_length(btrim(blocker_next_action)) >= 4
    )
  )
);

create table if not exists public.task_supporters (
  task_id uuid not null references public.tasks(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, member_id)
);

create table if not exists public.task_dependencies (
  task_id uuid not null references public.tasks(id) on delete cascade,
  depends_on_task_id uuid not null references public.tasks(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (task_id, depends_on_task_id),
  constraint task_dependencies_no_self check (task_id <> depends_on_task_id)
);

create table if not exists public.task_links (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  kind text not null check (kind in ('github_pr', 'github_issue', 'figma', 'google_doc', 'url')),
  label text not null check (char_length(label) between 2 and 100),
  url text not null check (url ~ '^https?://'),
  added_by_member_id uuid not null references public.workspace_members(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table if not exists public.task_checkins (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  author_member_id uuid not null references public.workspace_members(id) on delete restrict,
  summary text not null check (char_length(summary) between 4 and 800),
  next_action text not null check (char_length(next_action) between 3 and 400),
  evidence_url text check (evidence_url is null or evidence_url ~ '^https?://'),
  flagged_blocker boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.activity_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  task_id uuid references public.tasks(id) on delete set null,
  actor_member_id uuid not null references public.workspace_members(id) on delete restrict,
  action text not null,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- Explicit indexes on all foreign key columns and hot query paths
create index if not exists workspace_members_workspace_id_idx on public.workspace_members (workspace_id);
create index if not exists workspace_members_auth_user_id_idx on public.workspace_members (auth_user_id);

create index if not exists workspace_invitations_workspace_id_idx on public.workspace_invitations (workspace_id);
create index if not exists workspace_invitations_invited_by_idx on public.workspace_invitations (invited_by_member_id);
create index if not exists workspace_invitations_email_status_idx on public.workspace_invitations (email, status);

create index if not exists projects_workspace_id_idx on public.projects (workspace_id);

create index if not exists project_members_project_id_idx on public.project_members (project_id);
create index if not exists project_members_member_id_idx on public.project_members (member_id);

create index if not exists milestones_project_id_idx on public.milestones (project_id);

create index if not exists tasks_workspace_id_idx on public.tasks (workspace_id);
create index if not exists tasks_project_status_idx on public.tasks (project_id, status);
create index if not exists tasks_milestone_id_idx on public.tasks (milestone_id);
create index if not exists tasks_primary_owner_id_idx on public.tasks (primary_owner_id);
create index if not exists tasks_reviewer_id_idx on public.tasks (reviewer_id);
create index if not exists tasks_qa_owner_id_idx on public.tasks (qa_owner_id);
create index if not exists tasks_blocker_owner_id_idx on public.tasks (blocker_owner_id);
create index if not exists tasks_due_date_idx on public.tasks (due_date) where status <> 'done';
create index if not exists tasks_is_blocked_idx on public.tasks (workspace_id) where is_blocked = true and status <> 'done';

create index if not exists task_supporters_task_id_idx on public.task_supporters (task_id);
create index if not exists task_supporters_member_id_idx on public.task_supporters (member_id);

create index if not exists task_dependencies_task_id_idx on public.task_dependencies (task_id);
create index if not exists task_dependencies_depends_on_idx on public.task_dependencies (depends_on_task_id);

create index if not exists task_links_task_id_idx on public.task_links (task_id);
create index if not exists task_links_added_by_idx on public.task_links (added_by_member_id);

create index if not exists task_checkins_task_id_idx on public.task_checkins (task_id);
create index if not exists task_checkins_author_id_idx on public.task_checkins (author_member_id);

create index if not exists activity_events_workspace_created_idx on public.activity_events (workspace_id, created_at desc);
create index if not exists activity_events_project_id_idx on public.activity_events (project_id);
create index if not exists activity_events_task_id_idx on public.activity_events (task_id);
create index if not exists activity_events_actor_id_idx on public.activity_events (actor_member_id);
