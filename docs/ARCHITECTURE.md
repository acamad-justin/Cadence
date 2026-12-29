# Cadence Architecture & Decisions

## 1. Stack & Runtime Modes

- **Framework**: Next.js 16.5 (App Router, TypeScript strict mode, Tailwind CSS v4)
- **Validation**: Zod schemas shared at the API boundary (`src/domain/schemas.ts`)
- **Production Auth & DB**: Supabase Auth (`@supabase/ssr`) + PostgreSQL with Row-Level Security (`supabase/migrations/`)
- **Local Demo DB**: Persistent SQLite via Node 24 `node:sqlite` (`src/db/sqlite-repository.ts`) loaded dynamically so client bundles never reference it
- **Fail-Closed Runtime Mode (`src/db/index.ts`)**:
  1. `supabase`: selected whenever `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (or legacy `ANON_KEY`) are set. Demo mode and persona switching are disabled.
  2. `demo`: selected only when Supabase credentials are absent AND `CADENCE_DEMO_MODE=true`.
  3. `unconfigured`: default fallback when neither is set; APIs return HTTP `503` and UI shows configuration guidance.

## 2. Separation of Workspace Access vs Dynamic Project Roles

Workspace permissions govern account security and administration:
- `admin`: includes Lead capabilities; exclusively manages Admin/Lead invitations and privileged planning profiles.
- `lead`: creates and manages projects, invites Members/Viewers, and manages delivery. Neither role can bypass independent Review or QA decisions.
- `member`: mutate tasks inside projects where they hold a project membership; act on assigned review/QA gates; edit their own availability.
- `viewer`: strictly read-only across all endpoints and RLS policies, even if listed as a project stakeholder.

Project responsibilities are assigned through multiple role slots per teammate; legacy primary project roles remain compatible. Workspace access and ownership are separate from delivery roles. Viewers can join observer slots but never staff delivery roles:
- Primary responsibilities: `project_lead`, `backend`, `frontend`, `database`, `qa`, `designer`, `flexible`
- Legacy roles kept backward-compatible: `developer`, `intern`, `qa_lead`, `reviewer`, `stakeholder`

## 3. Task Workflow & Integrity Rules (`src/domain/workflow.ts`)

Stages: `backlog`, `ready`, `in_progress`, `review`, `qa`, `done`.
`isBlocked` is an independent flag requiring `reason`, `ownerId`, and `nextAction`.

Key server-enforced rules:
- Review approval (`review -> qa`) and review change requests (`review -> in_progress | ready`) require `canReviewTask` (assigned reviewer, project `reviewer`/`project_lead`, or workspace `lead`/`admin`). Change requests require a note (>= 4 chars) and record `review_changes_requested`.
- Submitting `in_progress -> review` requires an assigned eligible independent reviewer; approving `review -> qa` requires an assigned eligible independent QA owner (HTTP `400`, `PREREQUISITE_MISSING`, also enforced in Postgres trigger `202612280004_redesign_roles_and_estimates.sql`).
- QA pass (`qa -> done`) and QA rejection (`qa -> in_progress | review`) require `canQaTask`. QA rejection requires a note and records `qa_rejected`.
- Transitioning to `done` fails with HTTP `409` if `isBlocked` is true OR any prerequisite task is not `done`.
- Adding a prerequisite task runs DFS cycle detection and rejects self/transitive cycles with HTTP `409`.

## 4. Capacity Formula (`src/domain/capacity.ts`)

Waiting in Review or QA does **not** free up capacity immediately because rework and follow-up still require effort:
- Primary owner `in_progress`: 100% of `estimatedHours`
- Primary owner `review` or `qa`: 50% of `estimatedHours` (rework reserve)
- Primary owner `ready` due within 7 days: 35% of `estimatedHours`
- Supporting member on `in_progress` task: 25% of `estimatedHours`
- Assigned reviewer on `review` task or QA owner on `qa` task: +2.0h per item
- Effective capacity: `weeklyCapacityHours * availabilityFactor` (`available: 1.0`, `focused: 0.85`, `limited: 0.5`, `out_of_office: 0.0`)
- Effort estimates (`estimatedHours`) are nullable so quick-created tasks never masquerade as estimated hours; unestimated active tasks increment `unestimatedActiveCount` and are disclosed transparently.

No activity-count leaderboards or online-hour surveillance metrics exist anywhere in the domain or UI.

## 5. Supabase PostgreSQL Migrations & RLS (`supabase/migrations/`)

- `202612280001_cadence_schema.sql`: base schema and foreign-key indexes.
- `202612280002_cadence_rls.sql`: RLS policies across all 12 tables.
- `202612280003_approval_integrity.sql`: independent approval constraints and triggers.
- `202612280004_redesign_roles_and_estimates.sql`: additive, idempotent migration expanding `project_members.project_role` to dynamic responsibilities (`backend`, `frontend`, `database`, `qa`, `flexible` alongside legacy roles), making `tasks.estimated_hours` nullable (no silent default of 4h), updating `cadence_internal.is_eligible_project_approver`, and enforcing reviewer/QA assignment before entering Review/QA.
- `202612280005_workspace_onboarding.sql`: workspace creation RPC, invitation acceptance RPC, tenancy column protection, and cross-workspace boundary triggers.
- `202612280006_guided_setup_roles_phases.sql`: additive, idempotent migration adding persisted workspace onboarding progress (`onboarding_step`, `onboarding_completed_at`, `onboarding_project_id`), flexible project responsibility tables (`project_role_slots`, `project_role_assignments`), custom project roadmap tables (`project_phases`, `project_phase_dependencies`), task extensions (`phase_id`, `responsible_role_id`, `estimate_unit`, `task_supporting_roles`), safe planning-profile edit/delete controls, `primary_owner_id` prerequisite when moving to `in_progress`, extended cross-workspace/cross-project boundary triggers, and safe backfills for existing workspaces and projects.
- `202612290007_workflow_integrity_and_atomic_ops.sql`: additive, idempotent migration hardening direct PostgreSQL writes and replacing multi-write client mutations with atomic RPCs. Adds full task workflow transition and actor-gate validation inside `cadence_internal.enforce_task_approval_integrity()` (preventing skipped stages, self-approval, and simultaneous swap-and-approve tampering), phase and project completion integrity triggers (`enforce_phase_completion_integrity`, `enforce_project_completion_integrity`, `sync_phase_and_project_on_task_change`), advisory-locked recursive phase cycle prevention (`enforce_phase_dependency_integrity` using `pg_advisory_xact_lock` and `WITH RECURSIVE`), and 6 atomic `SECURITY INVOKER` RPCs (`cadence_create_project`, `cadence_assign_member_to_role_slot`, `cadence_assign_role_slot_tasks`, `cadence_save_project_phase`, `cadence_reorder_project_phases`, `cadence_transition_task`).
- `202612290008_task_owner_and_overrides.sql`: additive migration revoking direct authenticated writes to `status`, `status_changed_at`, and `completed_at`, enforcing owner-only work progression (with audited manager override), reviewer-only Review, and QA-only QA.
- `202612290009_task_due_date_extensions.sql`: additive migration adding `public.task_extension_requests` with RLS and atomic request/decision RPCs.
- `202612290010_guided_execution_and_templates.sql`: additive, idempotent migration adding project launch lifecycle columns (`lifecycle_stage`, `setup_step`, `setup_completed_at`, `require_review_evidence`) with safe backfill, updating `cadence_internal.enforce_task_approval_integrity()` and replacing `public.cadence_transition_task` (dropping 3-arg overload and creating 5-arg signature) to enforce prerequisite dependencies across `backlog/ready -> in_progress`, `in_progress -> review`, `review -> qa`, and `qa -> done` (with transaction-local `cadence.dependency_override` GUC for audited manager parallel-prep overrides on `in_progress`/`review` only), requiring a submission summary and optional project-enforced evidence link on `Submit for Review`, adding `public.project_templates` with RLS and boundary triggers, and adding `public.cadence_apply_project_plan`.
- `202612290011_dependency_integrity.sql`: validates task and phase import graphs before creating records; database graph guards reject self-links and cycles, including concurrent attempts.
- `202612290012_atomic_review_evidence.sql`: commits optional submission evidence, status, check-in and activity history together; unsuccessful transitions do not leave orphan evidence links.
- `202612290013_launch_readiness.sql`: enforces the launch readiness gate at the database boundary; preserves existing projects.
- SQLite mirrors the same backward-compatible upgrade non-destructively via `ensureRedesignSchemaMigrations()`, `ensureGuidedWorkflowSchemaMigrations()`, and `ensureGuidedExecutionSchemaMigrations()` without dropping existing rows.

### Manual Supabase Apply Order

Apply migrations in order on Supabase SQL Editor or CLI when approved:
1. `202612280001_cadence_schema.sql`
2. `202612280002_cadence_rls.sql`
3. `202612280003_approval_integrity.sql`
4. `202612280004_redesign_roles_and_estimates.sql`
5. `202612280005_workspace_onboarding.sql`
6. `202612280006_guided_setup_roles_phases.sql`
7. `202612290007_workflow_integrity_and_atomic_ops.sql`
8. `202612290008_task_owner_and_overrides.sql`
9. `202612290009_task_due_date_extensions.sql`
10. `202612290010_guided_execution_and_templates.sql`
11. `202612290011_dependency_integrity.sql`
12. `202612290012_atomic_review_evidence.sql`
13. `202612290013_launch_readiness.sql`
14. `202612290014_import_role_owners.sql`
15. `202612290015_privileged_invitations.sql`
16. `202612290016_eligible_role_staffing.sql`
17. `202612290017_review_evidence_default.sql`
18. `202612290018_inbox_read_receipts.sql`

### Dependency preflight for existing workspaces

Migration 011 rejects new invalid edges. It does not silently change existing records. Before rollout, run this read-only query in the approved database to identify tasks already caught in a cycle:

```sql
WITH RECURSIVE reach(source, target) AS (
  SELECT task_id, depends_on_task_id FROM public.task_dependencies
  UNION
  SELECT r.source, d.depends_on_task_id
  FROM reach r JOIN public.task_dependencies d ON d.task_id = r.target
)
SELECT t.workspace_id, t.project_id, t.id, t.key, t.title
FROM reach r JOIN public.tasks t ON t.id = r.source
WHERE r.source = r.target;
```

For phase cycles, use the corresponding query:

```sql
WITH RECURSIVE reach(source, target) AS (
  SELECT phase_id, depends_on_phase_id FROM public.project_phase_dependencies
  UNION
  SELECT r.source, d.depends_on_phase_id
  FROM reach r JOIN public.project_phase_dependencies d ON d.phase_id = r.target
)
SELECT p.project_id, p.id, p.title
FROM reach r JOIN public.project_phases p ON p.id = r.source
WHERE r.source = r.target;
```

Any returned rows require a project manager to identify and remove the incorrect dependency link, after confirming the intended execution order. Do not automatically delete tasks, phases or evidence.


### Production Verification Checklist (Post-Migration)

- Verify an existing workspace with projects has `onboarding_step = 'completed'` and `onboarding_completed_at IS NOT NULL`.
- Verify a newly created workspace via `cadence_create_workspace` starts at `onboarding_step = 'team'`.
- Verify invited users see `cadence_my_workspace_invitations()` and join without creating a workspace.
- Verify custom/renamed `project_role_slots` never grant `project_lead` or workspace admin permissions.
- Verify cross-workspace and cross-project references on `tasks`, `project_role_assignments`, `project_phase_dependencies`, and `task_supporting_roles` fail with SQLSTATE `23514`.
- Verify starting work (`in_progress`) without `primary_owner_id` fails with SQLSTATE `23514`.
- Verify a direct `UPDATE public.tasks SET status = 'done'` from `ready` fails with SQLSTATE `23514`.
- Verify marking a phase or project `completed` with open tasks or incomplete prerequisites fails with SQLSTATE `23514`, and reopening a task inside a `completed` phase/project reopens it to `active`.
- Verify inserting self, direct, or indirect circular rows into `project_phase_dependencies` fails with SQLSTATE `23514` even under concurrent transactions.
- Verify `cadence_create_project`, `cadence_assign_member_to_role_slot`, `cadence_assign_role_slot_tasks`, `cadence_save_project_phase`, `cadence_reorder_project_phases`, and `cadence_transition_task` succeed atomically for authorized callers and reject unauthorized callers with `42501`.

- RLS enabled on all 12 tables in `public`.
- Internal `SECURITY DEFINER` helpers live inside private schema `cadence_internal`, set `search_path = ''`, check `(select auth.uid())`, and revoke execution from `public` and `anon`.
- All policies specify `TO authenticated` (never deprecated `auth.role()`).
- Every `UPDATE` policy includes both `USING` and `WITH CHECK`.
- Every foreign key column is explicitly indexed in `202612280001_cadence_schema.sql`.

## 6. Integration Adapters (`src/integrations/`)

MVP implements automatic URL classification and manual linked evidence for:
- `github_pr`, `github_issue`, `figma`, `google_doc`, `url`

Future adapter descriptors (status `planned`) define required OAuth/webhook scopes and manual fallbacks for GitHub PR/check sync, Figma handoffs, Calendar milestones, and Discord/Slack digests.

## 7. Design Decision Log (R-31)

See `DESIGN.md` at the repository root for the full token system, typography pairing (`Newsreader` + `IBM Plex Sans` + `IBM Plex Mono`), custom wordmark and progress rail motif, light/dark palette specs, and anti-card-grid composition rules.

- **Dial & Read**: `ENERGY 2 / RHYTHM 2 / MOTION 1`, quiet editorial operations workspace built around actual work rather than decorative KPI cards.
- **Color**: Warm editorial paper light canvas (`#f6f4ef`) and deep slate-basalt dark canvas (`#121514`) with one restrained pine-teal accent (`#155e4f` / `#6fd4bc`) plus accessible glyph-paired status colors.
- **Typography**: `Newsreader` for the custom wordmark and page/section headings, `IBM Plex Sans` for UI prose and tables, and `IBM Plex Mono` (`tabular-nums`) for keys, dates, phase indices, estimates, and progress ratios.
- **Layout**: Left rail collapsing to a mobile slide-out drawer; vertical phase spine, staffing plan rows, and hairline-divided tables instead of repetitive bordered card grids.
- **Motion**: Crisp hover transitions only; `prefers-reduced-motion: reduce` disables transitions cleanly.
