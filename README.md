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
2. Run all five SQL migrations in filename order. If migrations 001–004 are already applied, run only 005.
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

- Live GitHub PR/check synchronization, Figma handoff webhooks, Google Calendar milestone sync, and Discord/Slack digest notifications (contracts and manual fallback are defined in `src/integrations/`).
- Email invitation dispatch and automated signup token acceptance UI (MVP records invitation state in the database and enforces invitation-only lookup).
- Advanced multi-sprint forecasting, burndown charts, and automated AI summaries.
- File attachments (MVP uses linked evidence URLs for GitHub, Figma, Google Docs/Drive, and generic URLs).

## Known Limitations

- Local demo mode uses Node 24's built-in `node:sqlite` (experimental module warning may appear in server logs). Production should use Supabase PostgreSQL via `supabase/migrations/`.
- Demo persona switching relies on an HttpOnly cookie and is strictly disabled whenever Supabase environment variables are present.
- Next.js ESLint config currently emits no blocking issues; `eslint` v9 shows an upstream npm deprecation notice during install.
