-- Cadence Synthetic Demo Seed Data (PostgreSQL / Supabase)
-- Explicitly marked is_demo = true. Do NOT use real employee identities here.
-- Note: For production private team workspaces, skip this seed and insert your invited Admin member.

insert into public.workspaces (id, name, slug, is_demo)
values ('00000000-0000-4000-8000-000000000001', 'Cadence Demo Workspace', 'cadence-demo', true)
on conflict (id) do nothing;

-- 10 delivery team records (5 developers including lead dev, 4 interns, 1 designer)
-- plus 1 read-only Viewer record for permission verification.
insert into public.workspace_members (
  id, workspace_id, email, display_name, title, workspace_role,
  availability_status, weekly_capacity_hours, availability_note, is_demo
) values
  ('00000000-0000-4000-8001-000000000001', '00000000-0000-4000-8000-000000000001', 'lead-dev@demo.cadence.local', 'Demo Lead Developer', 'Lead Developer', 'admin', 'available', 32, 'Demo profile: architecture and review triage.', true),
  ('00000000-0000-4000-8001-000000000002', '00000000-0000-4000-8000-000000000001', 'dev-1@demo.cadence.local', 'Demo Developer 1', 'Backend Developer', 'lead', 'focused', 36, 'Demo profile: API v2 data layer.', true),
  ('00000000-0000-4000-8001-000000000003', '00000000-0000-4000-8000-000000000001', 'dev-2@demo.cadence.local', 'Demo Developer 2', 'Full-Stack Developer', 'member', 'available', 34, 'Demo profile: portal workflow screens.', true),
  ('00000000-0000-4000-8001-000000000004', '00000000-0000-4000-8000-000000000001', 'dev-3@demo.cadence.local', 'Demo Developer 3', 'Platform Developer', 'member', 'limited', 24, 'Demo profile: reduced hours for on-call rotation.', true),
  ('00000000-0000-4000-8001-000000000005', '00000000-0000-4000-8000-000000000001', 'dev-4@demo.cadence.local', 'Demo Developer 4', 'QA & Systems Developer', 'member', 'available', 34, 'Demo profile: regression checks and release pipelines.', true),
  ('00000000-0000-4000-8001-000000000006', '00000000-0000-4000-8000-000000000001', 'intern-1@demo.cadence.local', 'Demo Intern 1', 'Engineering Intern', 'member', 'available', 24, 'Demo profile: part-time cohort schedule.', true),
  ('00000000-0000-4000-8001-000000000007', '00000000-0000-4000-8000-000000000001', 'intern-2@demo.cadence.local', 'Demo Intern 2', 'Engineering Intern', 'member', 'available', 24, 'Demo profile: frontend table polish and tests.', true),
  ('00000000-0000-4000-8001-000000000008', '00000000-0000-4000-8000-000000000001', 'intern-3@demo.cadence.local', 'Demo Intern 3', 'Engineering Intern', 'member', 'limited', 16, 'Demo profile: exam week availability cap.', true),
  ('00000000-0000-4000-8001-000000000009', '00000000-0000-4000-8000-000000000001', 'intern-4@demo.cadence.local', 'Demo Intern 4', 'Engineering Intern', 'member', 'out_of_office', 24, 'Demo profile: scheduled leave.', true),
  ('00000000-0000-4000-8001-000000000010', '00000000-0000-4000-8000-000000000001', 'designer-1@demo.cadence.local', 'Demo Designer', 'Product Designer', 'member', 'available', 32, 'Demo profile: interaction flows and QA visual check.', true),
  ('00000000-0000-4000-8001-000000000011', '00000000-0000-4000-8000-000000000001', 'viewer-1@demo.cadence.local', 'Demo Stakeholder Viewer', 'Executive Observer', 'viewer', 'available', 0, 'Demo profile: read-only executive observer.', true)
on conflict (id) do nothing;

insert into public.projects (id, workspace_id, key, name, summary, status, target_date, is_demo) values
  ('00000000-0000-4000-8002-000000000001', '00000000-0000-4000-8000-000000000001', 'API', 'Core API v2', 'Schema hardening, pagination consistency, and webhook retry guarantees for internal clients.', 'active', current_date + 21, true),
  ('00000000-0000-4000-8002-000000000002', '00000000-0000-4000-8000-000000000001', 'PORT', 'Customer Portal Refresh', 'Keyboard-accessible status views, role-filtered exports, and responsive approval queues.', 'active', current_date + 35, true),
  ('00000000-0000-4000-8002-000000000003', '00000000-0000-4000-8000-000000000001', 'REL', 'Release Automation', 'Reproducible staging checks, rollback runbooks, and release evidence checklists.', 'active', current_date + 14, true)
on conflict (id) do nothing;
