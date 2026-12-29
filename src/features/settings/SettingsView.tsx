'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';

import {
  WORKSPACE_ROLE_LABELS,
  type WorkspaceInvitation,
  type WorkspaceRole,
} from '@/domain/types';
import type { IntegrationAdapterDescriptor } from '@/integrations/types';
import { allowedWorkspaceRoles, canManageWorkspaceRole } from '@/domain/permissions';
import { IntegrationControls } from '@/features/integrations/IntegrationControls';
import { apiRequest, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { DemoDataSection } from '@/features/demo/DemoDataSection';

type SettingsTab = 'access' | 'integrations' | 'demo' | 'preferences';

interface SettingsPayload {
  invitations: WorkspaceInvitation[];
  canManageInvitations: boolean;
  integrations: IntegrationAdapterDescriptor[];
}

function subscribeTheme(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  return () => observer.disconnect();
}

function getThemeSnapshot(): 'light' | 'dark' {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

function applyTheme(next: 'light' | 'dark') {
  document.documentElement.setAttribute('data-theme', next);
  try {
    window.localStorage.setItem('cadence_theme', next);
  } catch {
    // Storage may be unavailable.
  }
}

export function SettingsView() {
  const { session, dataVersion, notifyDataChanged } = useSession();
  const isDemoAdminOrLead =
    session?.mode === 'demo' &&
    (session.actor?.workspaceRole === 'admin' || session.actor?.workspaceRole === 'lead');

  const [activeTab, setActiveTab] = useState<SettingsTab>('access');
  const [data, setData] = useState<SettingsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<WorkspaceRole>('member');
  const roleChoices = session?.actor ? allowedWorkspaceRoles(session.actor) : [];
  const effectiveInviteRole = roleChoices.includes(inviteRole) ? inviteRole : 'member';
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccess, setInviteSuccess] = useState<string | null>(null);

  const theme = useSyncExternalStore<'light' | 'dark'>(
    subscribeTheme,
    getThemeSnapshot,
    () => 'light'
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const tabParam = new URLSearchParams(window.location.search).get('tab');
    Promise.resolve().then(() => {
      if (tabParam === 'access' || tabParam === 'integrations' || tabParam === 'preferences') {
        setActiveTab(tabParam);
      } else if (tabParam === 'demo' && isDemoAdminOrLead) {
        setActiveTab('demo');
      }
    });
  }, [isDemoAdminOrLead]);

  const load = useCallback(async () => {
    setError(null);
    try {
      const payload = await apiRequest<SettingsPayload>('/api/team');
      setData({
        invitations: payload.invitations,
        canManageInvitations: payload.canManageInvitations,
        integrations: payload.integrations,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load settings.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<SettingsPayload>('/api/team')
      .then((payload) => {
        if (!active) return;
        setError(null);
        setData({
          invitations: payload.invitations,
          canManageInvitations: payload.canManageInvitations,
          integrations: payload.integrations,
        });
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load settings.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataVersion]);

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    setInviteBusy(true);
    setInviteError(null);
    setInviteSuccess(null);
    try {
      await apiRequest('/api/workspace/invitations', {
        method: 'POST',
        body: JSON.stringify({ email: inviteEmail, workspaceRole: effectiveInviteRole }),
      });
      setInviteSuccess(
        `Invitation recorded for ${inviteEmail} (${WORKSPACE_ROLE_LABELS[effectiveInviteRole]}). No email was sent automatically because no mail provider is connected. Share the sign-in link with this person directly.`
      );
      setInviteEmail('');
      notifyDataChanged();
      await load();
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Unable to issue invitation.');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRevoke = async (id: string) => {
    setInviteBusy(true);
    setInviteError(null);
    setInviteSuccess(null);
    try {
      await apiRequest(`/api/workspace/invitations/${id}`, { method: 'DELETE' });
      setInviteSuccess('Invitation revoked.');
      notifyDataChanged();
      await load();
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : 'Unable to revoke invitation.');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleCopyInviteInstructions = async (email: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const text = `You have a pending Cadence invitation for ${email}. Sign up or sign in with this verified email at ${origin}/login to join the workspace.`;
    try {
      await navigator.clipboard.writeText(text);
      setInviteSuccess(`Copied sign-in instructions for ${email}.`);
    } catch {
      setInviteError('Unable to copy automatically. Share the /login URL with the teammate directly.');
    }
  };

  const tabs: Array<[SettingsTab, string]> = [
    ['access', 'Access'],
    ['integrations', 'Integrations'],
    ...(isDemoAdminOrLead ? ([['demo', 'Demo Data']] as Array<[SettingsTab, string]>) : []),
    ['preferences', 'Preferences'],
  ];

  const effectiveTab: SettingsTab = activeTab === 'demo' && !isDemoAdminOrLead ? 'access' : activeTab;

  if (loading) return <LoadingState label="Loading settings..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight leading-tight" style={{ color: 'var(--ink-primary)' }}>
          Settings
        </h1>
        <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
          Workspace permissions, invitations, integration plans, local sample data, and theme preferences.
        </p>
      </div>

      <nav
        className="flex gap-1 overflow-x-auto pb-px"
        style={{ borderBottom: '1px solid var(--border-default)' }}
        role="tablist"
        aria-label="Settings sections"
      >
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={effectiveTab === key}
            onClick={() => setActiveTab(key)}
            className="px-3.5 py-2 text-xs font-medium whitespace-nowrap cadence-tap-target transition-colors"
            style={{
              color: effectiveTab === key ? 'var(--accent-text)' : 'var(--ink-secondary)',
              borderBottom: effectiveTab === key ? '2px solid var(--accent-fill)' : '2px solid transparent',
            }}
          >
            {label}
          </button>
        ))}
      </nav>

      {/* ACCESS TAB */}
      {effectiveTab === 'access' ? (
        <div className="space-y-5">
          {data.canManageInvitations ? (
            <section className="cadence-surface p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  Guided Workspace Setup
                </h2>
                <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                  Revisit the 4-step setup wizard to review your team, first project, or responsibility slots.
                </p>
              </div>
              <Link href="/setup" className="cadence-btn-secondary text-xs">
                Revisit setup wizard
              </Link>
            </section>
          ) : null}

          <section className="cadence-surface p-4 space-y-2.5 text-xs">
            <h2 className="text-sm font-semibold" style={{ color: 'var(--ink-primary)' }}>
              Planning profiles, pending invitations, and active accounts
            </h2>
            <p style={{ color: 'var(--ink-secondary)' }}>
              A <strong>planning profile</strong> lets you assign tasks and roles before someone creates an account.
              A <strong>pending invitation</strong> authorizes a specific verified email address to join when they sign in.
              An <strong>active account</strong> is linked to a verified signed-in user.
            </p>
          </section>

          <section className="cadence-surface p-4 space-y-3">
            <div>
              <h2 className="text-sm font-semibold">Workspace Permissions</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                Admin includes Lead capabilities; one person can hold many project roles. Workspace ownership and job titles are separate from access permissions.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
              {[
                ['Admin', 'Full workspace access, including Lead capabilities. Only Admins can grant or revoke Admin and Lead access.'],
                ['Lead', 'Creates projects, manages delivery and invites Members or Viewers. Cannot grant elevated access.'],
                ['Member', 'Works on assigned projects, updates tasks, and handles assigned reviews or QA.'],
                ['Viewer', 'Read-only access to project health, risks, and progress. Cannot mutate data.'],
              ].map(([role, desc]) => (
                <div key={role} className="p-3 rounded" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
                  <p className="font-semibold" style={{ color: 'var(--ink-primary)' }}>{role}</p>
                  <p className="mt-1" style={{ color: 'var(--ink-secondary)' }}>{desc}</p>
                </div>
              ))}
            </div>
          </section>

          <section className="cadence-surface p-4 space-y-4">
            <div>
              <h2 className="text-sm font-semibold">Invitations</h2>
              <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                Admins can manage invitations at all access levels. Leads can manage Member and Viewer invitations only. Recording an invitation does <strong>not</strong> send an email automatically because no outbound mail provider is configured in this app. Share the sign-in instructions below so the teammate can verify their email and join.
              </p>
            </div>

            {!data.canManageInvitations ? (
              <div className="p-3 rounded text-xs" style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)', border: '1px solid var(--border-default)' }}>
                Your current workspace role does not have permission to view or modify workspace invitations.
              </div>
            ) : (
              <>
                {inviteError ? (
                  <p className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
                    {inviteError}
                  </p>
                ) : null}
                {inviteSuccess ? (
                  <p className="p-2.5 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)' }}>
                    {inviteSuccess}
                  </p>
                ) : null}

                <form onSubmit={(e) => void handleInvite(e)} className="flex flex-wrap gap-2 items-end">
                  <div className="flex-1 min-w-55">
                    <label htmlFor="inv-email" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Email address
                    </label>
                    <input
                      id="inv-email"
                      type="email"
                      required
                      value={inviteEmail}
                      onChange={(e) => setInviteEmail(e.target.value)}
                      placeholder="new-member@example.org"
                      className="cadence-input w-full text-xs"
                    />
                  </div>
                  <div>
                    <label htmlFor="inv-role" className="block text-xs mb-1" style={{ color: 'var(--ink-secondary)' }}>
                      Workspace Role
                    </label>
                    <select
                      id="inv-role"
                      value={effectiveInviteRole}
                      onChange={(e) => setInviteRole(e.target.value as WorkspaceRole)}
                      className="cadence-input text-xs"
                    >
                      {roleChoices.map((role) => <option key={role} value={role}>{WORKSPACE_ROLE_LABELS[role]}{role === 'viewer' ? ' (read-only)' : ''}</option>)}
                    </select>
                  </div>
                  <button type="submit" disabled={inviteBusy} className="cadence-btn-primary text-xs">
                    Record Invitation
                  </button>
                </form>

                {data.invitations.length === 0 ? (
                  <p className="text-xs py-2" style={{ color: 'var(--ink-muted)' }}>
                    No pending or past invitations yet.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="cadence-table min-w-150">
                      <thead>
                        <tr>
                          <th>Email</th>
                          <th>Role</th>
                          <th>Status</th>
                          <th>Invited By</th>
                          <th>Created</th>
                          <th className="text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.invitations.map((inv) => (
                          <tr key={inv.id}>
                            <td className="tabular-nums text-xs">{inv.email}</td>
                            <td className="text-xs">{WORKSPACE_ROLE_LABELS[inv.workspaceRole]}</td>
                            <td className="text-xs">
                              {inv.status === 'pending' ? 'Pending (no email sent)' : inv.status === 'accepted' ? 'Accepted' : 'Revoked'}
                            </td>
                            <td className="text-xs" style={{ color: 'var(--ink-secondary)' }}>{inv.invitedByName}</td>
                            <td className="tabular-nums text-xs">{formatShortDate(inv.createdAt)}</td>
                            <td className="text-right">
                              {inv.status === 'pending' && session?.actor && canManageWorkspaceRole(session.actor, inv.workspaceRole) ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <button type="button" onClick={() => void handleCopyInviteInstructions(inv.email)} className="cadence-btn-secondary text-xs py-1 min-h-8.5">
                                    Copy link
                                  </button>
                                  <button type="button" disabled={inviteBusy} onClick={() => void handleRevoke(inv.id)} className="cadence-btn-secondary text-xs py-1 min-h-8.5">
                                    Revoke
                                  </button>
                                </div>
                              ) : (
                                <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>-</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </section>
        </div>
      ) : null}

      {/* INTEGRATIONS TAB */}
      {effectiveTab === 'integrations' ? (
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold">Integrations</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
              Cadence supports linked evidence, optional workspace-bound GitHub checks, and explicit Slack or Discord digest delivery. Other integrations remain planned.
            </p>
          </div>
          <IntegrationControls />
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {data.integrations.filter(adapter => adapter.id !== 'github' && adapter.id !== 'discord_slack').map((adapter) => (
              <div key={adapter.id} className="cadence-surface p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold">{adapter.name}</h3>
                  <span
                    className="px-2 py-0.5 text-[11px] font-medium whitespace-nowrap"
                    style={{
                      backgroundColor: 'var(--status-neutral-bg)',
                      color: 'var(--status-neutral-text)',
                      border: '1px solid var(--status-neutral-border)',
                      borderRadius: '3px',
                    }}
                  >
                    Planned
                  </span>
                </div>
                <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>{adapter.purpose}</p>
                <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  <strong>Scopes:</strong> <span className="tabular-nums">{adapter.requiredScopes.join(', ')}</span>
                </p>
                <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  <strong>Current fallback:</strong> {adapter.manualFallback}
                </p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {/* DEMO DATA TAB */}
      {effectiveTab === 'demo' && isDemoAdminOrLead ? <DemoDataSection /> : null}

      {/* PREFERENCES TAB */}
      {effectiveTab === 'preferences' ? (
        <section className="cadence-surface p-4 space-y-3 max-w-xl">
          <div>
            <h2 className="text-sm font-semibold">Appearance</h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
              Choose how Cadence looks in this browser.
            </p>
          </div>
          <div className="flex gap-2" role="group" aria-label="Theme preference">
            <button
              type="button"
              aria-pressed={theme === 'light'}
              onClick={() => applyTheme('light')}
              className={theme === 'light' ? 'cadence-btn-primary text-xs' : 'cadence-btn-secondary text-xs'}
            >
              Light
            </button>
            <button
              type="button"
              aria-pressed={theme === 'dark'}
              onClick={() => applyTheme('dark')}
              className={theme === 'dark' ? 'cadence-btn-primary text-xs' : 'cadence-btn-secondary text-xs'}
            >
              Dark
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
