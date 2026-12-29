# Workspace onboarding (Supabase)

1. Apply migrations in filename order. On a database where 001–004 are already applied, run only `supabase/migrations/202612280005_workspace_onboarding.sql`. Do not rerun previous migrations or seed demo data.
2. Enable email/password signup and email confirmation in Supabase Auth if self-service workspace creation is wanted. Configure Site URL, email delivery, and allow the Cadence auth callback URL (for local development: `http://localhost:3000/auth/callback`; use the actual deployed origin in production).
3. Configure the Supabase URL and publishable/anon key in Cadence, never a service-role key in client configuration. Restart the dev server after changing configuration.
4. Open Cadence, create an account and verify the email, or sign in with an existing verified account without membership.
5. Choose Create a workspace, enter the workspace and display names, and submit. The database creates a new workspace and initial admin membership atomically. The guided setup runs next.
6. As admin, add team profiles and issue invitations from Settings > Access. Teammates sign up/sign in using the invited email and accept that invitation. The invited role is determined by the database; no email is automatically dispatched by the invitation record.

The MVP supports one workspace per account; an already-linked account continues to its existing workspace. Workspace switching is not part of this feature. Verified email is required; invitation-only access to existing workspaces remains. The migration prevents direct membership privilege escalation, lets admins/leads create unlinked profiles, and checks cross-workspace references. Test hosted auth and email delivery in staging before real team use. No service-role key is required.
