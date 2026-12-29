'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import {
  WORKSPACE_ROLE_LABELS,
  type OnboardingStep,
  type Project,
  type ProjectRoleSlot,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
} from '@/domain/types';
import { apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { CheckIcon, ChevronDownIcon } from '@/components/ui/Icons';
import { WorkspaceOnboarding } from '@/features/onboarding/WorkspaceOnboarding';
import { ProjectResponsibilitiesBoard } from '@/features/responsibilities/ProjectResponsibilitiesBoard';

const STEPS: ReadonlyArray<{ id: Exclude<OnboardingStep, 'completed'>; code: string; label: string }> = [
  { id: 'workspace', code: '01', label: 'Workspace' },
  { id: 'team', code: '02', label: 'Team' },
  { id: 'project', code: '03', label: 'Project' },
  { id: 'responsibilities', code: '04', label: 'Responsibilities' },
];

interface SetupWizardProps {
  /** Provided only when an authenticated Supabase user has no workspace yet. */
  authEmail?: string;
  authEmailVerified?: boolean;
  /** True when launched from Settings to revisit setup. */
  revisit?: boolean;
  onFinished?: () => void;
}

export function SetupWizard({
  authEmail,
  authEmailVerified = false,
  revisit = false,
  onFinished,
}: SetupWizardProps) {
  const router = useRouter();
  const { session, refreshSession, notifyDataChanged } = useSession();

  const workspace = session?.workspace ?? null;
  const hasWorkspace = Boolean(workspace);
  const canManage =
    !hasWorkspace ||
    session?.actor?.workspaceRole === 'admin' ||
    session?.actor?.workspaceRole === 'lead';

  const initialStep: Exclude<OnboardingStep, 'completed'> = !hasWorkspace
    ? 'workspace'
    : revisit || workspace?.onboardingStep === 'completed'
      ? 'team'
      : workspace?.onboardingStep === 'workspace'
        ? 'team'
        : (workspace?.onboardingStep ?? 'team');

  const [activeStep, setActiveStep] = useState<Exclude<OnboardingStep, 'completed'>>(initialStep);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Step 2: Team state
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [invitations, setInvitations] = useState<WorkspaceInvitation[]>([]);
  const [teamTab, setTeamTab] = useState<'profile' | 'invite'>('profile');
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newRole, setNewRole] = useState<WorkspaceRole>('member');
  const [editingMemberId, setEditingMemberId] = useState<string | null>(null);
  const [editMemberName, setEditMemberName] = useState('');
  const [editMemberTitle, setEditMemberTitle] = useState('');
  const [editMemberRole, setEditMemberRole] = useState<WorkspaceRole>('member');

  // Step 3: Project state
  const [projectId, setProjectId] = useState<string | null>(workspace?.onboardingProjectId ?? null);
  const [projectName, setProjectName] = useState('');
  const [projectKey, setProjectKey] = useState('');
  const [projectSummary, setProjectSummary] = useState('');
  const [projectTargetDate, setProjectTargetDate] = useState('');
  const [advancedProjectOpen, setAdvancedProjectOpen] = useState(false);
  const [savedProject, setSavedProject] = useState<Project | null>(null);

  // Step 4: Responsibilities summary
  const [roleSlots, setRoleSlots] = useState<ProjectRoleSlot[]>([]);

  const loadTeam = useCallback(async () => {
    if (!hasWorkspace) return;
    try {
      const data = await apiRequest<{ members: WorkspaceMember[]; invitations: WorkspaceInvitation[] }>('/api/team');
      setMembers(data.members);
      setInvitations(data.invitations);
    } catch {
      // Errors surfaced on actions
    }
  }, [hasWorkspace]);

  const loadExistingProject = useCallback(async (id: string) => {
    try {
      const ws = await apiRequest<{ project: Project; roleSlots: ProjectRoleSlot[] }>(`/api/projects/${id}`);
      setSavedProject(ws.project);
      setProjectId(ws.project.id);
      setProjectName(ws.project.name);
      setProjectKey(ws.project.key);
      setProjectSummary(ws.project.summary);
      setProjectTargetDate(ws.project.targetDate ?? '');
      setRoleSlots(ws.roleSlots);
    } catch {
      // Project may have been deleted; allow creating a new one
      setProjectId(null);
      setSavedProject(null);
    }
  }, []);

  useEffect(() => {
    if (!hasWorkspace) return;
    void Promise.resolve().then(() => loadTeam());
    const existingPid = workspace?.onboardingProjectId;
    if (existingPid) {
      void Promise.resolve().then(() => loadExistingProject(existingPid));
    } else {
      apiRequest<Project[]>('/api/projects')
        .then((list) => {
          const first = list[0];
          if (first) {
            setProjectId(first.id);
            return loadExistingProject(first.id);
          }
          return undefined;
        })
        .catch(() => undefined);
    }
  }, [hasWorkspace, workspace?.onboardingProjectId, loadTeam, loadExistingProject]);

  const persistStep = async (next: Exclude<OnboardingStep, 'completed'>, nextProjectId?: string | null) => {
    if (!hasWorkspace || !canManage) return;
    try {
      await apiRequest('/api/workspace/onboarding/progress', {
        method: 'PATCH',
        body: JSON.stringify({
          step: next,
          ...(nextProjectId !== undefined ? { projectId: nextProjectId } : {}),
        }),
      });
    } catch {
      // Non-blocking step persistence fallback
    }
  };

  const goToStep = async (next: Exclude<OnboardingStep, 'completed'>) => {
    setError(null);
    setNotice(null);
    if (next === 'workspace' && !hasWorkspace) {
      setActiveStep('workspace');
      return;
    }
    setActiveStep(next);
    await persistStep(next);
  };

  const handleAddProfile = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/members', {
        method: 'POST',
        body: JSON.stringify({
          displayName: newName.trim(),
          email: newEmail.trim(),
          title: newTitle.trim(),
          workspaceRole: newRole,
        }),
      });
      setNotice(`Added planning profile for ${newName.trim()}.`);
      setNewName('');
      setNewEmail('');
      setNewTitle('');
      setNewRole('member');
      await loadTeam();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to add teammate.');
    } finally {
      setBusy(false);
    }
  };

  const handleSendInvite = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/workspace/invitations', {
        method: 'POST',
        body: JSON.stringify({
          email: newEmail.trim(),
          workspaceRole: newRole,
        }),
      });
      setNotice(
        `Invitation recorded for ${newEmail.trim()} (${WORKSPACE_ROLE_LABELS[newRole]}). No email was sent automatically. Share the sign-in link directly so they can verify their email and join.`
      );
      setNewEmail('');
      setNewRole('member');
      await loadTeam();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send invitation.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveMemberEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingMemberId) return;
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/members/${editingMemberId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          displayName: editMemberName.trim(),
          title: editMemberTitle.trim(),
          workspaceRole: editMemberRole,
        }),
      });
      setEditingMemberId(null);
      await loadTeam();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update teammate.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteMember = async (memberId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/members/${memberId}`, { method: 'DELETE' });
      await loadTeam();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove planning profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyInviteInstructions = async (email: string) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const text = `You have a pending Cadence invitation for ${email}. Sign up or sign in with this verified email at ${origin}/login to join the workspace.`;
    try {
      await navigator.clipboard.writeText(text);
      setNotice(`Copied sign-in instructions for ${email}.`);
    } catch {
      setError('Unable to copy automatically. Share the /login URL with the teammate directly.');
    }
  };

  const handleRevokeInvite = async (inviteId: string) => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest(`/api/workspace/invitations/${inviteId}`, { method: 'DELETE' });
      await loadTeam();
      notifyDataChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke invitation.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveProject = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      let targetProject: Project;
      if (projectId && savedProject) {
        targetProject = await apiRequest<Project>(`/api/projects/${projectId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: projectName.trim(),
            summary: projectSummary.trim(),
            targetDate: projectTargetDate || null,
          }),
        });
      } else {
        targetProject = await apiRequest<Project>('/api/projects', {
          method: 'POST',
          body: JSON.stringify({
            key: projectKey.trim().toUpperCase(),
            name: projectName.trim(),
            summary: projectSummary.trim(),
            targetDate: projectTargetDate || null,
          }),
        });
      }
      setSavedProject(targetProject);
      setProjectId(targetProject.id);
      await persistStep('responsibilities', targetProject.id);
      await refreshSession();
      notifyDataChanged();
      setActiveStep('responsibilities');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save project.');
    } finally {
      setBusy(false);
    }
  };

  const handleFinishSetup = async () => {
    setBusy(true);
    setError(null);
    try {
      await apiRequest('/api/workspace/onboarding/progress', {
        method: 'PATCH',
        body: JSON.stringify({
          step: 'completed',
          projectId,
          complete: true,
        }),
      });
      await refreshSession();
      notifyDataChanged();
      if (onFinished) {
        onFinished();
      } else {
        router.replace('/');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete setup.');
    } finally {
      setBusy(false);
    }
  };

  const currentIdx = STEPS.findIndex((s) => s.id === activeStep);
  const filledRolesCount = roleSlots.filter((s) => s.assignees.length > 0).length;
  const vacantRolesCount = roleSlots.filter((s) => s.assignees.length === 0).length;

  return (
    <div className="max-w-4xl mx-auto py-4 px-2 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-editorial text-3xl font-medium leading-tight" style={{ color: 'var(--ink-primary)' }}>
            {revisit ? 'Workspace Setup' : 'Set up your Cadence workspace'}
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
            Four quiet steps to get ready. Progress saves automatically so you can resume anytime.
          </p>
        </div>
        {revisit && hasWorkspace ? (
          <Link href="/" className="cadence-btn-secondary text-xs">
            Back to Overview
          </Link>
        ) : null}
      </div>

      {/* Persistent visual 4-step indicator */}
      <ol
        className="cadence-surface p-3 grid grid-cols-2 sm:grid-cols-4 gap-2"
        aria-label="Setup steps"
      >
        {STEPS.map((step, idx) => {
          const isCompleted =
            (step.id === 'workspace' && hasWorkspace) ||
            (step.id === 'team' && (members.length > 1 || invitations.some((i) => i.status === 'pending')) && idx < currentIdx) ||
            (step.id === 'project' && Boolean(savedProject)) ||
            (idx < currentIdx && hasWorkspace);
          const isActive = step.id === activeStep;
          const clickable = hasWorkspace && (idx <= currentIdx || isCompleted || Boolean(savedProject));

          return (
            <li key={step.id}>
              <button
                type="button"
                disabled={!clickable}
                onClick={() => void goToStep(step.id)}
                className="w-full text-left px-3 py-2 rounded flex items-center gap-2.5 text-xs transition-colors disabled:opacity-75"
                style={{
                  backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                  border: `1px solid ${isActive ? 'var(--accent-fill)' : 'transparent'}`,
                  color: isActive
                    ? 'var(--accent-text)'
                    : isCompleted
                      ? 'var(--ink-primary)'
                      : 'var(--ink-muted)',
                }}
                aria-current={isActive ? 'step' : undefined}
              >
                <span
                  className="w-6 h-6 rounded inline-flex items-center justify-center shrink-0 font-mono-tabular text-[11px] font-semibold"
                  style={{
                    backgroundColor: isCompleted
                      ? 'var(--status-ok-bg)'
                      : isActive
                        ? 'var(--accent-fill)'
                        : 'var(--bg-subtle)',
                    color: isCompleted
                      ? 'var(--status-ok-text)'
                      : isActive
                        ? 'var(--accent-on-fill)'
                        : 'var(--ink-secondary)',
                    border: `1px solid ${isCompleted ? 'var(--status-ok-border)' : isActive ? 'var(--accent-fill)' : 'var(--border-default)'}`,
                  }}
                  aria-hidden="true"
                >
                  {isCompleted ? <CheckIcon className="w-3.5 h-3.5" /> : step.code}
                </span>
                <span className="font-medium truncate">{step.label}</span>
              </button>
            </li>
          );
        })}
      </ol>

      {error ? (
        <p className="p-3 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="p-3 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}>
          {notice}
        </p>
      ) : null}

      {/* STEP 01: WORKSPACE */}
      {activeStep === 'workspace' ? (
        !hasWorkspace && authEmail ? (
          <div className="max-w-lg mx-auto">
            <WorkspaceOnboarding email={authEmail} verified={authEmailVerified} />
          </div>
        ) : (
          <section className="cadence-surface p-6 space-y-4">
            <div className="flex items-start gap-3">
              <span
                className="w-7 h-7 rounded inline-flex items-center justify-center shrink-0"
                style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}
              >
                <CheckIcon className="w-4 h-4" />
              </span>
              <div>
                <h2 className="text-base font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  Workspace ready
                </h2>
                <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>
                  <strong>{workspace?.name}</strong> is created and linked to your account. Existing workspaces are reused so you never create duplicates.
                </p>
              </div>
            </div>
            <div className="flex justify-end pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
              <button type="button" onClick={() => void goToStep('team')} className="cadence-btn-primary text-xs">
                Next: Team
              </button>
            </div>
          </section>
        )
      ) : null}

      {/* STEP 02: TEAM */}
      {activeStep === 'team' ? (
        <section className="cadence-surface p-6 space-y-5">
          <div>
            <h2 className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
              Add or invite teammates
            </h2>
            <p className="text-xs mt-1 max-w-2xl" style={{ color: 'var(--ink-secondary)' }}>
              A <strong>planning profile</strong> lets you assign tasks and roles right away before someone joins.
              A <strong>pending invitation</strong> authorizes their verified email to join when they sign in (no email is sent automatically until a mail provider is connected).
            </p>
          </div>

          <div className="inline-flex rounded overflow-hidden" style={{ border: '1px solid var(--border-strong)' }} role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={teamTab === 'profile'}
              onClick={() => setTeamTab('profile')}
              className="px-3 py-1.5 text-xs font-medium cadence-tap-target"
              style={{
                backgroundColor: teamTab === 'profile' ? 'var(--accent-fill)' : 'var(--bg-surface)',
                color: teamTab === 'profile' ? 'var(--accent-on-fill)' : 'var(--ink-secondary)',
              }}
            >
              Add planning profile
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={teamTab === 'invite'}
              onClick={() => setTeamTab('invite')}
              className="px-3 py-1.5 text-xs font-medium cadence-tap-target"
              style={{
                backgroundColor: teamTab === 'invite' ? 'var(--accent-fill)' : 'var(--bg-surface)',
                color: teamTab === 'invite' ? 'var(--accent-on-fill)' : 'var(--ink-secondary)',
              }}
            >
              Invite account
            </button>
          </div>

          {teamTab === 'profile' ? (
            <form onSubmit={(e) => void handleAddProfile(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 items-end">
              <div>
                <label htmlFor="sw-m-name" className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                  Name *
                </label>
                <input id="sw-m-name" required minLength={2} value={newName} onChange={(e) => setNewName(e.target.value)} className="cadence-input w-full text-xs" placeholder="Teammate name" />
              </div>
              <div>
                <label htmlFor="sw-m-email" className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                  Email *
                </label>
                <input id="sw-m-email" type="email" required value={newEmail} onChange={(e) => setNewEmail(e.target.value)} className="cadence-input w-full text-xs" placeholder="name@team.org" />
              </div>
              <div>
                <label htmlFor="sw-m-title" className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                  Title
                </label>
                <input id="sw-m-title" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} className="cadence-input w-full text-xs" placeholder="Developer, Intern..." />
              </div>
              <div className="flex gap-2">
                <select aria-label="Workspace access" value={newRole} onChange={(e) => setNewRole(e.target.value as WorkspaceRole)} className="cadence-input text-xs flex-1 min-w-0">
                  <option value="member">Member</option>
                  <option value="lead">Lead</option>
                  <option value="admin">Admin</option>
                  <option value="viewer">Viewer</option>
                </select>
                <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
                  Add
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={(e) => void handleSendInvite(e)} className="flex flex-wrap gap-2.5 items-end">
              <div className="flex-1 min-w-52">
                <label htmlFor="sw-i-email" className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                  Email to invite *
                </label>
                <input id="sw-i-email" type="email" required value={newEmail} onChange={(e) => setNewEmail(e.target.value)} className="cadence-input w-full text-xs" placeholder="teammate@company.org" />
              </div>
              <div>
                <label htmlFor="sw-i-role" className="block text-[11px] font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                  Workspace access
                </label>
                <select id="sw-i-role" value={newRole} onChange={(e) => setNewRole(e.target.value as WorkspaceRole)} className="cadence-input text-xs">
                  <option value="member">Member</option>
                  <option value="lead">Lead</option>
                  <option value="admin">Admin</option>
                  <option value="viewer">Viewer</option>
                </select>
              </div>
              <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
                Record Invitation
              </button>
            </form>
          )}

          {/* Added teammates list */}
          <div className="space-y-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
              Teammates ({members.length}) {invitations.filter((i) => i.status === 'pending').length > 0 ? `· Pending invitations (${invitations.filter((i) => i.status === 'pending').length})` : ''}
            </h3>
            <ul className="divide-y divide-(--border-default)">
              {members.map((m) => (
                <li key={m.id} className="py-2.5 text-xs">
                  {editingMemberId === m.id ? (
                    <form onSubmit={(e) => void handleSaveMemberEdit(e)} className="flex flex-wrap gap-2 items-center">
                      <input required value={editMemberName} onChange={(e) => setEditMemberName(e.target.value)} className="cadence-input text-xs py-1 min-h-8.5" aria-label="Edit name" />
                      <input value={editMemberTitle} onChange={(e) => setEditMemberTitle(e.target.value)} className="cadence-input text-xs py-1 min-h-8.5" placeholder="Title" aria-label="Edit title" />
                      <select value={editMemberRole} onChange={(e) => setEditMemberRole(e.target.value as WorkspaceRole)} className="cadence-input text-xs py-1 min-h-8.5" aria-label="Edit role">
                        <option value="member">Member</option>
                        <option value="lead">Lead</option>
                        <option value="admin">Admin</option>
                        <option value="viewer">Viewer</option>
                      </select>
                      <button type="submit" disabled={busy} className="cadence-btn-primary text-xs py-1 min-h-8.5">Save</button>
                      <button type="button" onClick={() => setEditingMemberId(null)} className="cadence-btn-secondary text-xs py-1 min-h-8.5">Cancel</button>
                    </form>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>{m.displayName}</span>
                        <span className="ml-2 font-mono-tabular text-[11px]" style={{ color: 'var(--ink-muted)' }}>{m.email}</span>
                        <span className="ml-2 px-1.5 py-0.5 text-[11px] rounded" style={{ backgroundColor: m.authUserId ? 'var(--status-ok-bg)' : 'var(--bg-subtle)', color: m.authUserId ? 'var(--status-ok-text)' : 'var(--ink-secondary)', border: `1px solid ${m.authUserId ? 'var(--status-ok-border)' : 'var(--border-default)'}` }}>
                          {m.authUserId ? 'Active account' : 'Planning profile'}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span style={{ color: 'var(--ink-secondary)' }}>{WORKSPACE_ROLE_LABELS[m.workspaceRole]}</span>
                        {!m.authUserId && m.id !== session?.actor?.id ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingMemberId(m.id);
                                setEditMemberName(m.displayName);
                                setEditMemberTitle(m.title);
                                setEditMemberRole(m.workspaceRole);
                              }}
                              className="text-xs underline"
                              style={{ color: 'var(--accent-text)' }}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleDeleteMember(m.id)}
                              className="text-xs underline"
                              style={{ color: 'var(--status-danger-text)' }}
                            >
                              Remove
                            </button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  )}
                </li>
              ))}
              {invitations
                .filter((i) => i.status === 'pending')
                .map((inv) => (
                  <li key={inv.id} className="py-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono-tabular">{inv.email}</span>
                      <span
                        className="ml-2 px-1.5 py-0.5 text-[11px] rounded"
                        style={{ backgroundColor: 'var(--status-info-bg)', color: 'var(--status-info-text)', border: '1px solid var(--status-info-border)' }}
                      >
                        Pending invitation · no email sent
                      </span>
                    </div>
                    <div className="flex items-center gap-3">
                      <span style={{ color: 'var(--ink-secondary)' }}>{WORKSPACE_ROLE_LABELS[inv.workspaceRole]}</span>
                      <button type="button" onClick={() => void handleCopyInviteInstructions(inv.email)} className="text-xs underline" style={{ color: 'var(--accent-text)' }}>
                        Copy instructions
                      </button>
                      <button type="button" disabled={busy} onClick={() => void handleRevokeInvite(inv.id)} className="text-xs underline" style={{ color: 'var(--status-danger-text)' }}>
                        Revoke
                      </button>
                    </div>
                  </li>
                ))}
            </ul>
          </div>

          <div className="flex items-center justify-between pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => void goToStep('workspace')} className="cadence-btn-secondary text-xs">
              Back
            </button>
            <button type="button" onClick={() => void goToStep('project')} className="cadence-btn-primary text-xs">
              Next: Project
            </button>
          </div>
        </section>
      ) : null}

      {/* STEP 03: PROJECT */}
      {activeStep === 'project' ? (
        <form onSubmit={(e) => void handleSaveProject(e)} className="cadence-surface p-6 space-y-4">
          <div>
            <h2 className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
              {savedProject ? `Update ${savedProject.key}: ${savedProject.name}` : 'Create your first project'}
            </h2>
            <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>
              Define the core goal now. Phases, milestones, and tasks can be added right after setup.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="sw-p-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Project name *
              </label>
              <input
                id="sw-p-name"
                required
                minLength={2}
                maxLength={80}
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="e.g. Engineering Remediation"
                className="cadence-input w-full"
              />
            </div>
            <div>
              <label htmlFor="sw-p-key" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Project key *
              </label>
              <input
                id="sw-p-key"
                required
                minLength={2}
                maxLength={8}
                disabled={Boolean(savedProject)}
                value={projectKey}
                onChange={(e) => setProjectKey(e.target.value.toUpperCase())}
                placeholder="CORE"
                className="cadence-input w-full font-mono-tabular uppercase"
              />
            </div>
          </div>

          <div>
            <label htmlFor="sw-p-summary" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Objective / summary *
            </label>
            <textarea
              id="sw-p-summary"
              required
              minLength={4}
              maxLength={400}
              rows={3}
              value={projectSummary}
              onChange={(e) => setProjectSummary(e.target.value)}
              placeholder="What outcome should this project deliver?"
              className="cadence-input w-full"
            />
          </div>

          <div className="rounded" style={{ border: '1px solid var(--border-default)' }}>
            <button
              type="button"
              onClick={() => setAdvancedProjectOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--ink-secondary)' }}
              aria-expanded={advancedProjectOpen}
            >
              <span>Optional details</span>
              <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${advancedProjectOpen ? 'rotate-180' : ''}`} />
            </button>
            {advancedProjectOpen ? (
              <div className="p-3" style={{ borderTop: '1px solid var(--border-default)' }}>
                <label htmlFor="sw-p-date" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                  Target date
                </label>
                <input
                  id="sw-p-date"
                  type="date"
                  value={projectTargetDate}
                  onChange={(e) => setProjectTargetDate(e.target.value)}
                  className="cadence-input w-full sm:w-56 text-xs"
                />
              </div>
            ) : null}
          </div>

          <div className="flex items-center justify-between pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => void goToStep('team')} className="cadence-btn-secondary text-xs">
              Back
            </button>
            <button type="submit" disabled={busy} className="cadence-btn-primary text-xs">
              {busy ? 'Saving...' : savedProject ? 'Save & Next: Responsibilities' : 'Create Project & Next'}
            </button>
          </div>
        </form>
      ) : null}

      {/* STEP 04: RESPONSIBILITIES */}
      {activeStep === 'responsibilities' ? (
        <section className="cadence-surface p-6 space-y-5">
          <div>
            <h2 className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
              Define and assign project responsibilities
            </h2>
            <p className="text-xs mt-1" style={{ color: 'var(--ink-secondary)' }}>
              {savedProject
                ? `Configure roles for ${savedProject.key}: ${savedProject.name}. Vacant roles are allowed and can be filled later.`
                : 'Create your project in Step 03 before assigning responsibilities.'}
            </p>
          </div>

          {projectId ? (
            <ProjectResponsibilitiesBoard
              projectId={projectId}
              canManage={canManage}
              onChange={setRoleSlots}
            />
          ) : (
            <button type="button" onClick={() => void goToStep('project')} className="cadence-btn-primary text-xs">
              Go to Step 03: Create Project
            </button>
          )}

          {/* Concise readiness summary */}
          <div className="p-4 rounded grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs" style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}>
            <div>
              <p style={{ color: 'var(--ink-muted)' }}>Workspace</p>
              <p className="font-semibold mt-0.5">{workspace?.name ?? 'Ready'}</p>
            </div>
            <div>
              <p style={{ color: 'var(--ink-muted)' }}>Team</p>
              <p className="font-semibold mt-0.5">
                {members.length} profile{members.length === 1 ? '' : 's'}
                {invitations.filter((i) => i.status === 'pending').length > 0
                  ? ` · ${invitations.filter((i) => i.status === 'pending').length} invited`
                  : ''}
              </p>
            </div>
            <div>
              <p style={{ color: 'var(--ink-muted)' }}>Project</p>
              <p className="font-semibold mt-0.5">{savedProject ? savedProject.key : 'Pending'}</p>
            </div>
            <div>
              <p style={{ color: 'var(--ink-muted)' }}>Roles</p>
              <p className="font-semibold mt-0.5">
                {filledRolesCount} filled · {vacantRolesCount} vacant
              </p>
            </div>
          </div>

          <div className="flex items-center justify-between pt-3" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => void goToStep('project')} className="cadence-btn-secondary text-xs">
              Back
            </button>
            <button
              type="button"
              disabled={busy || !projectId}
              onClick={() => void handleFinishSetup()}
              className="cadence-btn-primary text-xs"
            >
              {busy ? 'Finishing...' : 'Finish Setup'}
            </button>
          </div>
        </section>
      ) : null}

      {session?.mode === 'demo' && canManage ? (
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          Exploring locally? You can load optional sample projects and tasks in{' '}
          <Link href="/settings?tab=demo" className="underline" style={{ color: 'var(--accent-text)' }}>
            Settings
          </Link>
          .
        </p>
      ) : null}
    </div>
  );
}
