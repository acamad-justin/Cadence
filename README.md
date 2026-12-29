# Cadence

Cadence is a private team operations platform for project leads, executives, developers, interns, and designers. It keeps ownership, progress, blockers, dependencies, review/QA queues, and capacity visible without ranking people by activity counts or hours online.

## Local Development Quickstart (Synthetic Demo Mode)

No live database or external credentials are required for local development.

1. Install dependencies:
   ```bash
   pnpm install
   ```
2. Verify `.env.local` (already configured locally, or copy `.env.example`):
   ```env
   CADENCE_DEMO_MODE=true
   CADENCE_SQLITE_PATH=.data/cadence-local.sqlite
   ```
3. Run the development server:
   ```bash
   pnpm dev
   ```
   Open `http://localhost:3000`.

Local synthetic demo mode uses Node 24's built-in `node:sqlite` driver persisted to `.data/cadence-local.sqlite`. On first boot of a fresh database, it seeds 3 example projects, 10 fictional delivery team records (5 developers including 1 lead developer, 4 interns, 1 designer), and 1 read-only Stakeholder Viewer account for permission testing. Every seeded record is explicitly labeled `Demo Data`.

Authorized Admin and Lead personas in local synthetic demo mode can manage sample records from the **Demo Data** section on the Executive Dashboard and Team & Access page:
- **Load sample data**: idempotently inserts synthetic projects, milestones, team members, assignments, tasks, dependencies, check-ins, links, reviews, and QA results without creating duplicates.
- **Clear sample data**: removes only seeded sample records (and associated links/activity) after explicit confirmation, preserves all user-created records plus the base workspace and `Demo Lead Developer` account, and never auto-reseeds on refresh or restart.

Both controls and their API endpoints (`/api/demo/status`, `/api/demo/load`, `/api/demo/clear`) are disabled when connected to Supabase.

## Setting Up a Private Team Workspace (Supabase Auth + PostgreSQL RLS)

When ready to run a real private workspace:

1. Create a Supabase project (do not use demo seed records for real teams).
2. Apply every unapplied SQL migration in `supabase/migrations/` in filename order (001 through 020 in this revision). Verify migration history and test in staging; never rerun an applied migration.
3. Enable email/password signup and email confirmation for self-service workspace setup. Existing workspace membership remains invitation-only. Add the Cadence `/auth/callback` URL to Supabase Auth's allowed redirects.
4. Configure environment variables (never commit `.env.local` or expose secret keys to the browser):
   ```env
   NEXT_PUBLIC_SUPABASE_URL=https://your-project-ref.supabase.co
   NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_key_here
   # Optional server-only key for future invitation email dispatch:
   # SUPABASE_SECRET_KEY=
   ```
5. Setting `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` automatically switches Cadence into `supabase` mode and disables synthetic demo mode and persona switching completely. If neither Supabase credentials nor `CADENCE_DEMO_MODE=true` are configured, Cadence fails closed with HTTP `503` on API routes and a setup message in the UI.
6. Open Cadence, create and verify your account, then choose Create a workspace or accept an invitation. See [workspace onboarding](docs/WORKSPACE_ONBOARDING.md).

## Commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start Next.js development server |
| `pnpm typecheck` | Run strict TypeScript checking (`tsc --noEmit`) |
| `pnpm lint` | Run ESLint across the repository |
| `pnpm test` | Run Vitest unit and SQLite persistence integration tests |
| `pnpm build` | Build production Next.js bundle |
| `pnpm start` | Serve production Next.js build |

## Architecture Overview

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the domain model, permission matrix, RLS architecture, capacity formula, integration adapter contracts, and design decision log.

## Intentionally Deferred (Post-MVP)

- Figma handoff webhooks, Google Calendar milestone sync, and automatic scheduled external digests. Optional manual GitHub status checks and Admin-confirmed aggregate Slack/Discord digests are implemented.
- Email invitation dispatch and automated signup token acceptance UI (MVP records invitation state in the database and enforces invitation-only lookup).
- Advanced multi-sprint forecasting, burndown charts, and automated AI summaries.
- File attachments (MVP uses linked evidence URLs for GitHub, Figma, Google Docs/Drive, and generic URLs).

## Known Limitations

- Local demo mode uses Node 24's built-in `node:sqlite` (experimental module warning may appear in server logs). Production should use Supabase PostgreSQL via `supabase/migrations/`.
- Demo persona switching relies on an HttpOnly cookie and is strictly disabled whenever Supabase environment variables are present.
- Next.js ESLint config currently emits no blocking issues; `eslint` v9 shows an upstream npm deprecation notice during install.

## Workspace privileges and optional integrations

Workspace access is hierarchical: Admin includes Lead capabilities, and Admins alone may grant or revoke privileged Admin/Lead access. Workspace owner/creator identity and project role assignments remain separate. One teammate can hold multiple project responsibilities, even as workspace Admin.

New projects require a review evidence link by default; a project manager may explicitly turn this off. Existing project settings are preserved. The inbox provides personalized action items and recent extension decisions, with account-scoped read receipts in Supabase (demo read state stays in the browser).

Optional integrations are disabled until configured for a specific Supabase workspace. Set these **server-only** values in Vercel project settings; never prefix them with NEXT_PUBLIC or commit secrets.

- CADENCE_INTEGRATION_WORKSPACE_ID: the exact workspace UUID.
- CADENCE_GITHUB_TOKEN: fine-grained read-only token for approved repositories (Pull requests, Checks, Metadata read permissions).
- CADENCE_GITHUB_ALLOWED_REPOSITORIES: comma-separated owner/repo allowlist. Checks only linked PRs, never changes GitHub or automatically approves work.
- CADENCE_DIGEST_WEBHOOK_URL: optional Slack incoming webhook or Discord webhook URL. Only an Admin can preview and explicitly send aggregate delivery counts; no task titles or member names are included and no scheduled posts are enabled.

GitHub access: https://docs.github.com/en/rest/pulls/pulls and https://docs.github.com/en/rest/checks/runs. Discord webhook: https://docs.discord.com/developers/resources/webhook.

### Responsive navigation and realtime refresh

Cadence keeps the latest successful page response in a bounded, in-memory cache tied to the signed-in workspace, member, and workspace role. Cached navigation renders immediately while data older than 15 seconds can be refreshed. The current page and inbox revalidate on focus and every 30 seconds while visible. Changes invalidate affected read models; security and writes remain server-confirmed. No private page data is persisted in browser storage or shared across accounts.

Sidebar and project links prefetch their data on hover, focus, or touch. Common pages warm sequentially once per session. The server returns an authenticated scope header; a mismatched response is discarded, and account/session changes purge the cache.

Migration 019 (`202612290019_realtime_workspace_refresh.sql`) is optional for the latency improvements, but enables workspace-filtered Supabase realtime refresh for projects, tasks, activity, and member changes. It adds only RLS-enabled tables to the existing realtime publication, without changing grants or policies. Apply after 001–018 if real-time events are wanted. The client continues working with periodic refresh when realtime is unavailable.

To diagnose uncached loads on Vercel, inspect the `Server-Timing` header for authentication and data duration. Keep Vercel's function region close to the actual Supabase database region; do not assume the user's geographic location determines the database region. Browser cache timings do not establish production API latency.

### Canvas foundation (migration 020)

Canvas adds shared workspace boards and one dedicated board per task. Open **Canvas** in the sidebar or select **Canvas** inside a task drawer to create/open its board. Use the editor toolbar for sticky notes, text, rectangles, ellipses, frames and connections. The inspector supports text, position, size, color, layering, duplicate and remove; the editor supports pan, zoom, fit, minimap and undo/redo.

Apply `202612290020_canvas_workspaces.sql` after migrations 001–019 in hosted Supabase. The local SQLite repository creates its canvas tables automatically. All boards are visible only within their workspace. General boards can be edited by workspace members; task boards can be edited by project members or workspace Admin/Lead. Viewers and unassigned project teammates are read-only. Deleting a task detaches its canvas rather than discarding the board.

Changes autosave after a brief pause. Saves use an authenticated, atomic compare-and-set revision; if another person saves first, the editor preserves the unsaved in-memory draft and offers reload, save a separate copy, or export draft JSON. Pending drafts are isolated to the current session; save before signing out or refreshing. Comments can target a saved object. Clean views refresh on Realtime events and periodic focus checks. This is not a CRDT editor: simultaneous changes to the same board are not automatically merged. Live cursors, image uploads, reusable components, private per-board collaborator invitations, and full version history are future phases.

No actual hosted database is altered by a local build.

See [Hosted acceptance gate](docs/HOSTED_ACCEPTANCE.md) for staging authentication, isolation, Canvas synchronization, and measured latency checks before release.
