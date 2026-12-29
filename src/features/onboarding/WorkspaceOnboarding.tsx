'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useSession } from '@/components/shell/SessionProvider';
import { WORKSPACE_ROLE_LABELS, type WorkspaceRole } from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';

interface Invitation {
  invitation_id: string;
  workspace_name: string;
  workspace_role: WorkspaceRole;
}

export function WorkspaceOnboarding({ email, verified }: { email: string; verified: boolean }) {
  const { refreshSession, notifyDataChanged } = useSession();
  const router = useRouter();
  const [name, setName] = useState('');
  const [workspaceName, setWorkspaceName] = useState('');
  const [invites, setInvites] = useState<Invitation[]>([]);
  const [inviteId, setInviteId] = useState('');
  const [choice, setChoice] = useState<'create' | 'join'>('create');
  const [loading, setLoading] = useState(verified);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!verified) return;
    let active = true;
    apiRequest<Invitation[]>('/api/workspace/onboarding')
      .then((rows) => {
        if (!active) return;
        setInvites(rows);
        const firstInvite = rows[0];
        if (firstInvite) {
          setInviteId(firstInvite.invitation_id);
          setChoice('join');
        }
      })
      .catch((err: unknown) => { if (active) setError(err instanceof Error ? err.message : 'Unable to check invitations.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [verified]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/workspace/onboarding', {
        method: 'POST',
        body: JSON.stringify(choice === 'create'
          ? { action: 'create', workspaceName, displayName: name }
          : { action: 'join', invitationId: inviteId, displayName: name }),
      });
      await refreshSession();
      notifyDataChanged();
      router.replace('/');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to set up workspace.');
    } finally {
      setBusy(false);
    }
  };

  const signOut = async () => {
    setBusy(true);
    try {
      const { error: signOutError } = await createSupabaseBrowserClient().auth.signOut();
      if (signOutError) throw signOutError;
      await refreshSession();
      router.replace('/login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign out.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="cadence-surface p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>Set up your workspace</h1>
        <p className="text-xs mt-1 break-all" style={{ color: 'var(--ink-secondary)' }}>Signed in as {email}</p>
      </div>
      {error ? <p role="alert" className="p-2.5 rounded text-xs" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>{error}</p> : null}
      {!verified ? (
        <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>Verify your email using the confirmation message, then sign in again.</p>
      ) : loading ? (
        <p className="text-sm" role="status" style={{ color: 'var(--ink-secondary)' }}>Checking for invitations...</p>
      ) : (
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium mb-2" style={{ color: 'var(--ink-secondary)' }}>How would you like to start?</legend>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="workspace-choice" checked={choice === 'create'} onChange={() => setChoice('create')} />
              <span>Create a workspace <span className="block text-xs" style={{ color: 'var(--ink-secondary)' }}>Become the admin of a new workspace.</span></span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="workspace-choice" checked={choice === 'join'} onChange={() => setChoice('join')} />
              <span>Join an existing workspace <span className="block text-xs" style={{ color: 'var(--ink-secondary)' }}>Accept a pending workspace invitation recorded for this verified email.</span></span>
            </label>
          </fieldset>
          {choice === 'create' ? (
            <div className="space-y-1">
              <label htmlFor="workspace-name" className="block text-xs font-medium">Workspace name</label>
              <input id="workspace-name" className="cadence-input w-full" required minLength={2} maxLength={80} value={workspaceName} onChange={(e) => setWorkspaceName(e.target.value)} placeholder="Your team or company" />
            </div>
          ) : invites.length > 0 ? (
            <div className="space-y-1">
              <label htmlFor="workspace-invitation" className="block text-xs font-medium">Invitation</label>
              <select id="workspace-invitation" className="cadence-input w-full" value={inviteId} onChange={(e) => setInviteId(e.target.value)}>
                {invites.map((invite) => <option key={invite.invitation_id} value={invite.invitation_id}>{invite.workspace_name} ({WORKSPACE_ROLE_LABELS[invite.workspace_role]})</option>)}
              </select>
            </div>
          ) : (
            <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>No pending invitations for this email. Ask your workspace admin to invite you, or create your own workspace.</p>
          )}
          <div className="space-y-1">
            <label htmlFor="workspace-owner-name" className="block text-xs font-medium">Your name</label>
            <input id="workspace-owner-name" className="cadence-input w-full" required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </div>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Cadence currently supports one workspace per account.</p>
          <button type="submit" disabled={busy || (choice === 'join' && !inviteId)} className="cadence-btn-primary w-full">
            {busy ? 'Setting up...' : choice === 'create' ? 'Create workspace' : 'Accept invitation'}
          </button>
        </form>
      )}
      <button type="button" className="cadence-btn-secondary w-full text-xs" disabled={busy} onClick={() => void signOut()}>Use another account</button>
    </div>
  );
}
