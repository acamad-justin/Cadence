# Hosted acceptance gate

Run this checklist against a Vercel Preview deployment connected to a **separate Supabase staging project**. A green local build and local PostgreSQL regression suite do not certify hosted authentication, authorization, or network performance. Do not use real company or student records for these checks.

## Set up

- Deploy the exact revision being considered for release to Preview (do not promote it).
- Verify the Supabase staging project's database region and set Vercel functions to the matching supported region. The repository currently pins Singapore (`sin1`); retain it only if staging and production are in Singapore.
- Configure the Preview environment's Supabase URL and publishable key. Keep server secrets out of the browser and Git. Do not enable local demo mode in hosted staging.
- Apply the unapplied migrations in sequence through 020. Verify the Realtime publication for migrations 019 and 020.
- Add the Preview callback URL to the staging Auth redirect allowlist and enable required email verification.
- Use dedicated test accounts controlled by the test team (Admin, Lead, Member, independent Reviewer/QA, Viewer and a separate workspace outsider). No real-team invitation or mail delivery tests without permission.

## Release checks

| Check | Expected result |
| --- | --- |
| Verified account creates a fresh workspace | Only the verified creator is admin; setup starts at step 1. Unverified or unauthenticated accounts are denied. |
| Existing workspace joining | Invited verified email joins the correct workspace; expired/revoked, wrong-email and uninvited attempts are denied. Recording invitations does not send email automatically. |
| Roles | Admin can grant lead/admin; Lead cannot grant privileged access. Viewer sees read-only controls and direct mutation requests are rejected. |
| Setup | Workspace → teammates → first project → responsibilities → dashboard. Back and reload resume without duplicate records; project cannot launch until mandatory readiness is satisfied. |
| Task workflow | Staff a role, import a two-task plan, confirm auto-owner, independently review and QA, request extension, reject and resubmit. No self-approval or circular dependency. |
| Evidence | On submission failure, neither new evidence nor status advancement should persist. Retry valid submission and confirm both commit together. |
| Canvas | Create workspace and task board, edit with two authorized accounts in separate browser profiles, verify changes and comments become visible without a reload. A stale save must preserve the unsaved draft and must not overwrite the newer revision. |
| Permission isolation | A Viewer is read-only. A different-workspace account cannot fetch project/task/board IDs or receive their Realtime events. |
| Local demo | No demo persona switch or load/clear actions on hosted staging. |
| Navigation | Use six primary pages and a project dashboard, both themes and a narrow mobile viewport. Verify no unexpected JavaScript errors and no visible stale data after switching accounts. |

## Measure latency

Use browser DevTools Network with Preserve Log on the Preview deployment. Test after sign-in, without disabling normal browser caching unless taking a separate cold sample. Record at least five samples each:

- First load and first uncached navigation for Dashboard, Projects, project detail, My Work, Team, Canvas and Settings.
- Revisit the same pages with a warm client cache.
- Task mutation: Start Work or a test check-in, then verify the result and timing.
- Canvas autosave acknowledgment and delivery to a second open browser.

Capture the actual HTTP response time, time to usable content, and `Server-Timing` authentication/data durations. Record p50/p95 (with sample count), Vercel function region, Supabase region, network context, and any cold starts or 4xx/5xx. Warm navigation should show cached content without blocking on revalidation. Treat cold response times above 2 seconds or recurring warm blocking above 500ms as investigation triggers, not guaranteed service levels.

## Release decision

- [ ] All hosted acceptance checks passed.
- [ ] No data isolation, authorization or write-integrity defect.
- [ ] Latency measurements reviewed, not inferred from local timings.
- [ ] Confirm migration history and expected deployment region.
- [ ] Review rollout with the lead; deploy only with approval.
- [ ] Preserve a rollback path to the preceding application revision and a verified database backup; never reverse a migration destructively.

Record the tested commit, Preview URL, timestamp, tester, and actual findings here or in the release issue. Do not mark this checklist complete until the hosted checks have been executed.
