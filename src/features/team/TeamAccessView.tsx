'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { useEffect, useState, type FormEvent } from 'react';

import {
  AVAILABILITY_LABELS,
  PROJECT_ROLE_LABELS,
  WORKSPACE_ROLE_LABELS,
  type AvailabilityStatus,
  type MemberCapacitySummary,
  type ProjectRole,
  type TaskListItem,
  type Workspace,
  type WorkspaceInvitation,
  type WorkspaceMember,
  type WorkspaceRole,
} from '@/domain/types';
import { allowedWorkspaceRoles, canManageWorkspaceRole } from '@/domain/permissions';
import { NEAR_TERM_DAYS, QUEUE_ITEM_HOURS, READY_NEAR_TERM_FACTOR, SUPPORTING_IN_PROGRESS_FACTOR, WAITING_REVIEW_QA_RESERVE_FACTOR } from '@/domain/capacity';
import { apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { useWorkspaceResource } from '@/lib/use-workspace-resource';
import { LoadBandBadge, StatusBadge } from '@/components/ui/Badges';
import { PlusIcon } from '@/components/ui/Icons';
import { MemberAvatar } from '@/components/ui/MemberAvatar';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { SlideOverDrawer } from '@/components/ui/SlideOverDrawer';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';

interface TeamPayload {
  workspace: Workspace;
  members: WorkspaceMember[];
  rolesByMember: Record<
    string,
    Array<{ projectId: string; projectKey: string; projectName: string; role: ProjectRole; roleNames?: string[] }>
  >;
  projects: Array<{ id: string; key: string; name: string; canManage: boolean }>;
  capacityByMember: Record<string, MemberCapacitySummary>;
  activeTasksByMember: Record<string, TaskListItem[]>;
  nextAssignmentsByMember?: Record<string, TaskListItem[]>;
  invitations?: WorkspaceInvitation[];
  canManageInvitations: boolean;
}

function formatRoleNames(r: { role: ProjectRole; roleNames?: string[] }): string {
  return r.roleNames && r.roleNames.length > 0 ? r.roleNames.join(', ') : PROJECT_ROLE_LABELS[r.role];
}

export function TeamAccessView() {
  const router = useRouter();
  const { session, notifyDataChanged, refreshSession, openTask } = useSession();
  const { data, loading, error, load } = useWorkspaceResource<TeamPayload>('/api/team');

  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [assignProjectId, setAssignProjectId] = useState('');
  const [assignBusy, setAssignBusy] = useState(false);
  const [assignError, setAssignError] = useState<string | null>(null);
  const [assignMsg, setAssignMsg] = useState<string | null>(null);

  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [returnProjectId, setReturnProjectId] = useState<string | null>(null);
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberTitle, setMemberTitle] = useState('');
  const [memberRole, setMemberRole] = useState<WorkspaceRole>('member');
  const [inviteNow, setInviteNow] = useState(false);
  const [search, setSearch] = useState('');
  const [availability, setAvailability] = useState('all');
  const [capacity, setCapacity] = useState('all');
  const availableRoles = session?.actor ? allowedWorkspaceRoles(session.actor) : [];
  const [memberAvailability, setMemberAvailability] = useState<AvailabilityStatus>('available');
  const [memberCapacity, setMemberCapacity] = useState('32');
  const [memberBusy, setMemberBusy] = useState(false);
  const [memberError, setMemberError] = useState<string | null>(null);
  const [memberSuccess, setMemberSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('add') === '1') {
      Promise.resolve().then(() => {
        setReturnProjectId(params.get('project'));
        setAddMemberOpen(true);
      });
    }
  }, []);



  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    setMemberBusy(true);
    setMemberError(null);
    setMemberSuccess(null);
    try {
      const addedMember = await apiRequest<WorkspaceMember>('/api/members', {
        method: 'POST',
        body: JSON.stringify({
          displayName: memberName,
          email: memberEmail,
          title: memberTitle,
          workspaceRole: memberRole,
          availabilityStatus: memberAvailability,
          weeklyCapacityHours: Number(memberCapacity),
        }),
      });
      let invitationFailed = false;
      let result = `Added ${memberName} to the team.`;
      if (inviteNow) {
        try {
          await apiRequest('/api/workspace/invitations', { method: 'POST', body: JSON.stringify({ email: memberEmail, workspaceRole: memberRole }) });
          result += ' Invitation recorded (no email sent). Copy sign-in instructions in Settings.';
        } catch (err) {
          invitationFailed = true;
          result += ` Invitation was not recorded: ${err instanceof Error ? err.message : 'Try again under Settings.'}`;
        }
      }
      setMemberSuccess(result);
      setInviteNow(false);
      setMemberName('');
      setMemberEmail('');
      setMemberTitle('');
      setMemberRole('member');
      setMemberAvailability('available');
      setMemberCapacity('32');
      setAddMemberOpen(false);
      await refreshSession();
      notifyDataChanged();
      const returnProject = data?.projects.find((project) => project.id === returnProjectId && project.canManage);
      if (returnProject && !invitationFailed) {
        router.push('/projects/' + encodeURIComponent(returnProject.id) + '?tab=members&member=' + encodeURIComponent(addedMember.id));
      } else {
        await load();
      }
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : 'Unable to add member.');
    } finally {
      setMemberBusy(false);
    }
  };

  const handleRecordInvitation = async (member: WorkspaceMember) => {
    if (!session?.actor || !canManageWorkspaceRole(session.actor, member.workspaceRole) || member.authUserId) return;
    setAssignBusy(true);
    setAssignError(null);
    setAssignMsg(null);
    try {
      await apiRequest('/api/workspace/invitations', { method: 'POST', body: JSON.stringify({ email: member.email, workspaceRole: member.workspaceRole }) });
      setAssignMsg('Invitation recorded. No email was sent; copy sign-in instructions in Settings.');
      notifyDataChanged();
      await load();
    } catch (err) { setAssignError(err instanceof Error ? err.message : 'Unable to record invitation.'); }
    finally { setAssignBusy(false); }
  };

  const handleRemoveFromProject = async (projectId: string, memberId: string) => {
    setAssignBusy(true);
    setAssignError(null);
    setAssignMsg(null);
    try {
      await apiRequest(`/api/projects/${projectId}/members/${memberId}`, { method: 'DELETE' });
      setAssignMsg('Removed from project.');
      notifyDataChanged();
      await load();
    } catch (err) {
      setAssignError(err instanceof Error ? err.message : 'Unable to remove member from project.');
    } finally {
      setAssignBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading team..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return null;

  const filteredMembers = data.members.filter(m => {
    const cap = data.capacityByMember[m.id];
    const query = search.trim().toLowerCase();
    return (!query || [m.displayName, m.title, m.email, ...(data.rolesByMember[m.id] ?? []).map(formatRoleNames)].some(text => text.toLowerCase().includes(query))) &&
      (availability === 'all' || m.availabilityStatus === availability) &&
      (capacity === 'all' || (capacity === 'unknown' ? Boolean(cap?.unestimatedActiveCount) : capacity === 'waiting' ? Boolean(cap?.waitingReviewQaCount) : cap?.loadBand === capacity && (capacity !== 'has_bandwidth' || !cap.unestimatedActiveCount)));
  });
  const returnProject = data.projects.find((project) => project.id === returnProjectId && project.canManage);
  const selectedMember = selectedMemberId ? data.members.find((m) => m.id === selectedMemberId) ?? null : null;
  const selectedRoles = selectedMember ? data.rolesByMember[selectedMember.id] ?? [] : [];
  const selectedCapacity = selectedMember ? data.capacityByMember[selectedMember.id] ?? null : null;
  const selectedTasks = selectedMember ? data.activeTasksByMember[selectedMember.id] ?? [] : [];
  const suggestedTasks = selectedMember ? data.nextAssignmentsByMember?.[selectedMember.id] ?? [] : [];
  const manageableUnassignedProjects = selectedMember
    ? data.projects.filter((p) => p.canManage && !selectedRoles.some((r) => r.projectId === p.id))
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight leading-tight" style={{ color: 'var(--ink-primary)' }}>
            Team
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
            Compare planned weekly capacity and project responsibilities. Select a person to see the breakdown.
          </p>
        </div>
        {data.canManageInvitations ? (
          <button
            type="button"
            onClick={() => {
              setMemberError(null);
              setAddMemberOpen(true);
            }}
            className="cadence-btn-primary text-xs"
          >
            <PlusIcon className="w-3.5 h-3.5" />
            <span>Add Member</span>
          </button>
        ) : null}
      </div>

      {returnProject ? (
        <Link
          href={'/projects/' + encodeURIComponent(returnProject.id) + '?tab=members'}
          className="text-xs underline"
          style={{ color: 'var(--accent-text)' }}
        >
          Back to {returnProject.name} members
        </Link>
      ) : null}

      {memberSuccess ? (
        <p className="p-2.5 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)', border: '1px solid var(--status-ok-border)' }}>
          {memberSuccess}
        </p>
      ) : null}

      {data.members.length === 0 ? (
        <EmptyState
          title="No team members yet"
          description="Add team members so you can assign project responsibilities and tasks."
        />
      ) : (
        <div className="cadence-surface overflow-hidden min-w-0 @container">
          <div className="grid grid-cols-2 @min-[680px]:flex @min-[680px]:flex-wrap items-end gap-2 p-3 min-w-0" style={{ borderBottom: '1px solid var(--border-default)' }}>
            <label className="text-xs col-span-2 @min-[680px]:grow min-w-0 @min-[680px]:min-w-40">Search people<input type="search" className="cadence-input cadence-tap-target w-full mt-1" placeholder="Name or project responsibility" value={search} onChange={e => setSearch(e.target.value)} /></label>
            <label className="text-xs min-w-0">Availability<select className="cadence-input cadence-tap-target block mt-1 w-full" value={availability} onChange={e => setAvailability(e.target.value)}><option value="all">All availability</option>{Object.entries(AVAILABILITY_LABELS).map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select></label>
            <label className="text-xs min-w-0">Workload<select className="cadence-input cadence-tap-target block mt-1 w-full" value={capacity} onChange={e => setCapacity(e.target.value)}><option value="all">All workload</option><option value="has_bandwidth">Has bandwidth (estimated)</option><option value="overloaded">Overloaded</option><option value="full">Full</option><option value="balanced">Balanced</option><option value="waiting">Waiting review/QA</option><option value="unknown">Unknown estimates</option><option value="out_of_office">Out of office</option></select></label>
            <button type="button" className="cadence-btn-secondary col-span-2 @min-[680px]:col-auto" onClick={() => { setSearch(''); setAvailability('all'); setCapacity('all'); }}>Clear</button>
          </div>
          <p className="px-3 pt-2 text-xs" style={{ color: 'var(--ink-muted)' }}>Capacity estimates include active commitments, reserved review/QA rework and Ready work due within the next {NEAR_TERM_DAYS} days (including overdue items). They are not time-tracking figures.</p>
          <p className="px-3 pt-2 text-xs" style={{ color: 'var(--ink-muted)' }} aria-live="polite">{filteredMembers.length} of {data.members.length} teammates</p>
          {filteredMembers.length === 0 && <p className="p-4 text-sm">No matching teammates. Try adjusting the filters.</p>}
          <div className="hidden @min-[960px]:block overflow-x-auto">
            <table className="cadence-table">
              <thead>
                <tr>
                  <th>Person</th>
                  <th>Projects & Roles</th>
                  <th>Current Work</th>
                  <th>Availability</th>
                  <th>Weekly capacity (est.)</th>
                </tr>
              </thead>
              <tbody>
                {filteredMembers.map((m) => {
                  const roles = data.rolesByMember[m.id] ?? [];
                  const cap = data.capacityByMember[m.id];
                  return (
                    <tr
                      key={m.id}
                      onClick={() => {
                        setSelectedMemberId(m.id);
                        setAssignError(null);
                        setAssignMsg(null);
                      }}
                      className="cursor-pointer"
                    >
                      <td>
                        <div className="flex items-center gap-2.5">
                          <MemberAvatar name={m.displayName} size="sm" />
                          <div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedMemberId(m.id);
                                setAssignError(null);
                                setAssignMsg(null);
                              }}
                              className="text-xs font-semibold hover:underline text-left"
                              style={{ color: 'var(--ink-primary)' }}
                            >
                              {m.displayName}
                            </button>
                            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                              {m.title ? `${m.title} · ` : ''}{WORKSPACE_ROLE_LABELS[m.workspaceRole]}
                              {' · '}
                              {m.authUserId ? 'Active account' : 'Planning profile'}
                            </p>
                          </div>
                        </div>
                      </td>
                      <td className="text-xs max-w-72" style={{ color: 'var(--ink-secondary)' }}>
                        {roles.length === 0 ? (
                          <span style={{ color: 'var(--ink-muted)' }}>No project assigned</span>
                        ) : (
                          roles.map((r) => `${r.projectKey}: ${formatRoleNames(r)}`).join(' · ')
                        )}
                      </td>
                      <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                        {cap ? (
                          <span>
                            {cap.activeInProgressCount} active · {cap.waitingReviewQaCount} waiting · {cap.reviewQueueCount + cap.qaQueueCount} queue
                            {cap.upcomingDeadlineCount > 0 ? ` · ${cap.upcomingDeadlineCount} due soon` : ''}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>Read-only viewer</span>
                        )}
                      </td>
                      <td className="text-xs whitespace-nowrap">{AVAILABILITY_LABELS[m.availabilityStatus]}</td>
                      <td className="whitespace-nowrap">
                        {cap ? (
                          <div className="space-y-0.5">
                            <div className="flex items-center gap-2">
                              <LoadBandBadge band={cap.loadBand} />
                              <span className="tabular-nums text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                                {cap.committedHours}h / {cap.effectiveCapacityHours}h
                              </span>
                            </div>
                            <p className="tabular-nums text-[11px]" style={{ color: cap.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-muted)' }}>
                              {cap.remainingCapacityHours >= 0
                                ? cap.unestimatedActiveCount > 0 ? `~${cap.remainingCapacityHours}h before unknown work` : `~${cap.remainingCapacityHours}h free`
                                : `${Math.abs(cap.remainingCapacityHours)}h over`}
                              {cap.unestimatedActiveCount > 0 ? ` · +${cap.unestimatedActiveCount} unestimated` : ''}
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs" style={{ color: 'var(--ink-muted)' }}>-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="min-w-0 @min-[960px]:hidden divide-y divide-(--border-default)" aria-label="Team members">
            {filteredMembers.map((m) => {
              const roles = data.rolesByMember[m.id] ?? [];
              const cap = data.capacityByMember[m.id];
              const nameId = `team-card-name-${m.id}`;
              const detailsId = `team-card-details-${m.id}`;
              const identityId = `team-card-identity-${m.id}`;
              const loadId = `team-card-load-${m.id}`;
              return (
                <li key={m.id} className="min-w-0">
                  <button
                    type="button"
                    aria-labelledby={nameId}
                    aria-describedby={`${identityId} ${cap ? `${loadId} ` : ''}${detailsId}`}
                    onClick={() => {
                      setSelectedMemberId(m.id);
                      setAssignError(null);
                      setAssignMsg(null);
                    }}
                    className="block w-full min-w-0 text-left p-3.5 space-y-3 hover:bg-(--bg-hover) focus-visible:outline-2 focus-visible:-outline-offset-2"
                    style={{ outlineColor: 'var(--accent-fill)' }}
                  >
                    <span className="flex flex-wrap items-start justify-between gap-2 min-w-0">
                      <span className="flex flex-1 min-w-0 items-start gap-2.5">
                        <MemberAvatar name={m.displayName} size="md" />
                        <span className="min-w-0 flex-1 space-y-0.5">
                          <span id={nameId} className="block text-sm font-semibold [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{m.displayName}<span className="sr-only">, open teammate details</span></span>
                          <span id={identityId} className="block space-y-0.5">
                            <span className="block text-xs [overflow-wrap:anywhere]" style={{ color: 'var(--ink-secondary)' }}>{m.title ? `${m.title} · ` : ''}{WORKSPACE_ROLE_LABELS[m.workspaceRole]}</span>
                            <span className="block text-xs" style={{ color: 'var(--ink-muted)' }}>{m.authUserId ? 'Active account' : 'Planning profile'}</span>
                          </span>
                        </span>
                      </span>
                      {cap ? <span id={loadId}><LoadBandBadge band={cap.loadBand} /></span> : null}
                    </span>
                    <span id={detailsId} className="block space-y-2.5 text-xs min-w-0">
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1" style={{ color: 'var(--ink-secondary)' }}>
                        <span><span className="font-medium">Availability:</span> {AVAILABILITY_LABELS[m.availabilityStatus]}</span>
                        {!cap && <span>Read-only viewer</span>}
                      </span>
                      <span className="block min-w-0">
                        <span className="block mb-0.5 font-medium" style={{ color: 'var(--ink-muted)' }}>Projects & roles</span>
                        <span className="block [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>
                          {roles.length === 0 ? 'No project assigned' : roles.map((r) => `${r.projectKey}: ${formatRoleNames(r)}`).join(' · ')}
                        </span>
                      </span>
                      {cap ? (
                        <span className="block pt-2 space-y-2" style={{ borderTop: '1px solid var(--border-default)' }}>
                          <span className="block min-w-0">
                            <span className="block font-medium mb-0.5" style={{ color: 'var(--ink-muted)' }}>Current work</span>
                            <span className="flex flex-wrap gap-x-3 gap-y-1 tabular-nums" style={{ color: 'var(--ink-primary)' }}>
                              <span>{cap.activeInProgressCount} active</span>
                              <span>{cap.waitingReviewQaCount} waiting</span>
                              <span>{cap.reviewQueueCount + cap.qaQueueCount} queue</span>
                              {cap.upcomingDeadlineCount > 0 ? <span>{cap.upcomingDeadlineCount} due soon</span> : null}
                            </span>
                          </span>
                          <span className="block min-w-0">
                            <span className="block font-medium mb-0.5" style={{ color: 'var(--ink-muted)' }}>Weekly capacity (est.)</span>
                            <span className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
                              <span className="font-semibold" style={{ color: 'var(--ink-primary)' }}>{cap.committedHours}h / {cap.effectiveCapacityHours}h</span>
                              <span style={{ color: cap.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-secondary)' }}>
                                {cap.remainingCapacityHours >= 0
                                  ? cap.unestimatedActiveCount > 0 ? `~${cap.remainingCapacityHours}h before unknown work` : `~${cap.remainingCapacityHours}h free`
                                  : `${Math.abs(cap.remainingCapacityHours)}h over`}
                              </span>
                            </span>
                            {cap.unestimatedActiveCount > 0 ? (
                              <span className="block mt-1" style={{ color: 'var(--status-warn-text)' }}>+{cap.unestimatedActiveCount} unestimated {cap.unestimatedActiveCount === 1 ? 'task' : 'tasks'}</span>
                            ) : null}
                          </span>
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Person Detail Slide-Over Drawer */}
      <SlideOverDrawer
        open={Boolean(selectedMember)}
        onClose={() => setSelectedMemberId(null)}
        title={selectedMember?.displayName ?? 'Team Member'}
        subtitle={selectedMember ? `${selectedMember.title || 'Team Member'} · ${selectedMember.email}` : undefined}
        headerBadge={selectedCapacity ? <LoadBandBadge band={selectedCapacity.loadBand} /> : undefined}
      >
        {selectedMember ? (
          <div className="space-y-5">
            {assignError ? (
              <p className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
                {assignError}
              </p>
            ) : null}
            {assignMsg ? (
              <p className="p-2.5 rounded text-xs" role="status" style={{ backgroundColor: 'var(--status-ok-bg)', color: 'var(--status-ok-text)' }}>
                {assignMsg}
              </p>
            ) : null}

            <div className="grid grid-cols-2 gap-3 text-xs p-3.5 rounded" style={{ border: '1px solid var(--border-default)' }}>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Workspace Access</p>
                <p className="font-semibold mt-0.5">{WORKSPACE_ROLE_LABELS[selectedMember.workspaceRole]}</p>
                <p className="mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                  {selectedMember.authUserId ? 'Active account' : 'Planning profile (not linked to sign-in)'}
                </p>
              </div>
              <div>
                <p style={{ color: 'var(--ink-muted)' }}>Availability</p>
                <p className="font-semibold mt-0.5">{AVAILABILITY_LABELS[selectedMember.availabilityStatus]}</p>
              </div>
              {selectedCapacity ? (
                <>
                  <div>
                    <p style={{ color: 'var(--ink-muted)' }}>Committed / effective weekly hours (est.)</p>
                    <p className="tabular-nums font-medium mt-0.5">
                      {selectedCapacity.committedHours}h / {selectedCapacity.effectiveCapacityHours}h
                    </p>
                    <p className="tabular-nums mt-0.5" style={{ color: selectedCapacity.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-muted)' }}>
                      {selectedCapacity.remainingCapacityHours >= 0
                        ? selectedCapacity.unestimatedActiveCount > 0 ? `~${selectedCapacity.remainingCapacityHours}h before unknown work` : `~${selectedCapacity.remainingCapacityHours}h free`
                        : `${Math.abs(selectedCapacity.remainingCapacityHours)}h over`}
                    </p>
                  </div>
                  <div>
                    <p style={{ color: 'var(--ink-muted)' }}>Waiting for review/QA</p>
                    <p className="tabular-nums font-medium mt-0.5">
                      {selectedCapacity.waitingReviewQaCount} task(s) ({selectedCapacity.waitingReviewQaReserveHours}h reserve)
                    </p>
                    {selectedCapacity.unestimatedActiveCount > 0 ? (
                      <p className="mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        +{selectedCapacity.unestimatedActiveCount} unestimated active task(s)
                      </p>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>

            {selectedCapacity && (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Weekly workload breakdown</h3>
                <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>Estimated current commitments and Ready tasks due within {NEAR_TERM_DAYS} days, including overdue Ready tasks. Available hours are adjusted for each teammate based on availability; these are planning estimates, not actual time worked.</p>
                <dl className="divide-y divide-(--border-default) rounded text-xs" style={{ border: '1px solid var(--border-default)' }}>
                  {[
                    { label: 'Owned work in progress', hours: selectedCapacity.activeInProgressHours, note: `${selectedCapacity.activeInProgressCount} task(s), full estimated effort` },
                    { label: 'Owned work waiting for Review/QA', hours: selectedCapacity.waitingReviewQaReserveHours, note: `${selectedCapacity.waitingReviewQaCount} task(s), ${WAITING_REVIEW_QA_RESERVE_FACTOR * 100}% reserved for changes and follow-up` },
                    { label: 'Owned near-term Ready work', hours: selectedCapacity.plannedNearTermHours, note: `${selectedCapacity.readyNearTermCount} task(s), ${READY_NEAR_TERM_FACTOR * 100}% planned effort` },
                    { label: 'Supporting work', hours: selectedCapacity.supportingHours, note: `${SUPPORTING_IN_PROGRESS_FACTOR * 100}% of estimated in-progress tasks supported` },
                    { label: 'Review queue', hours: selectedCapacity.reviewQueueCount * QUEUE_ITEM_HOURS, note: `${selectedCapacity.reviewQueueCount} task(s), ${QUEUE_ITEM_HOURS}h each` },
                    { label: 'QA queue', hours: selectedCapacity.qaQueueCount * QUEUE_ITEM_HOURS, note: `${selectedCapacity.qaQueueCount} task(s), ${QUEUE_ITEM_HOURS}h each` },
                  ].map(row => <div key={row.label} className="px-3 py-2 flex items-start justify-between gap-3">
                    <dt><span className="font-medium">{row.label}</span><span className="block mt-0.5" style={{ color: 'var(--ink-muted)' }}>{row.note}</span></dt>
                    <dd className="font-medium tabular-nums whitespace-nowrap">{row.hours}h</dd>
                  </div>)}
                  <div className="px-3 py-2 flex items-center justify-between gap-3"><dt className="font-semibold">Total committed (estimated)</dt><dd className="font-semibold tabular-nums">{selectedCapacity.committedHours}h</dd></div>
                </dl>
                {selectedCapacity.unestimatedActiveCount > 0 && <p className="text-xs" style={{ color: 'var(--status-warn-text)' }}>There are {selectedCapacity.unestimatedActiveCount} unestimated active task(s). Remaining hours may overstate actual capacity.</p>}
              </section>
            )}

            {!selectedMember.authUserId && session?.actor && canManageWorkspaceRole(session.actor, selectedMember.workspaceRole) && (
              (data.invitations ?? []).some(inv => inv.status === 'pending' && inv.email.toLowerCase() === selectedMember.email.toLowerCase())
                ? <Link href="/settings?tab=access" className="cadence-btn-secondary text-xs">Pending invitation: manage in Settings</Link>
                : <button type="button" disabled={assignBusy} onClick={() => void handleRecordInvitation(selectedMember)} className="cadence-btn-secondary text-xs">Record invitation for this profile</button>
            )}

            {/* Project Responsibilities */}
            <section className="space-y-2.5">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                Project Responsibilities
              </h3>
              {selectedRoles.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Not assigned to any project yet.</p>
              ) : (
                <ul className="space-y-2">
                  {selectedRoles.map((r) => {
                    const projectMeta = data.projects.find((p) => p.id === r.projectId);
                    const canManage = Boolean(projectMeta?.canManage);
                    return (
                      <li key={r.projectId} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded text-xs" style={{ border: '1px solid var(--border-default)' }}>
                        <div className="min-w-0">
                          <span className="font-medium">
                            <span className="tabular-nums mr-1" style={{ color: 'var(--accent-text)' }}>{r.projectKey}</span>
                            {r.projectName}
                          </span>
                          <p className="text-[11px] mt-0.5" style={{ color: 'var(--ink-secondary)' }}>
                            Assigned role(s): <strong style={{ color: 'var(--ink-primary)' }}>{formatRoleNames(r)}</strong>
                            {' · '}
                            <Link
                              href={`/projects/${r.projectId}?tab=responsibilities`}
                              onClick={() => setSelectedMemberId(null)}
                              className="underline"
                              style={{ color: 'var(--accent-text)' }}
                            >
                              Edit role slots
                            </Link>
                          </p>
                        </div>
                        {canManage ? (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={assignBusy}
                              onClick={() => void handleRemoveFromProject(r.projectId, selectedMember.id)}
                              className="cadence-btn-secondary text-xs py-1 min-h-8.5"
                            >
                              Remove project access
                            </button>
                          </div>
                        ) : (
                          <span style={{ color: 'var(--ink-secondary)' }}>{formatRoleNames(r)}</span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}

              {manageableUnassignedProjects.length > 0 ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (assignProjectId) router.push(`/projects/${encodeURIComponent(assignProjectId)}?tab=responsibilities`);
                  }}
                  className="flex flex-wrap gap-2 pt-2"
                  style={{ borderTop: '1px solid var(--border-default)' }}
                >
                  <select
                    aria-label="Assign to project"
                    value={assignProjectId}
                    onChange={(e) => setAssignProjectId(e.target.value)}
                    className="cadence-input text-xs flex-1 min-w-44"
                  >
                    <option value="">Assign to project...</option>
                    {manageableUnassignedProjects.map((p) => (
                      <option key={p.id} value={p.id}>{p.key}: {p.name}</option>
                    ))}
                  </select>
                  <button type="submit" disabled={assignBusy || !assignProjectId} className="cadence-btn-primary text-xs">
                    Open staffing plan
                  </button>
                </form>
              ) : null}
            </section>

            {suggestedTasks.length > 0 ? (
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">Suggested next assignments</h3>
                <p className="text-xs" style={{color:'var(--ink-secondary)'}}>Unassigned work matching the staffed role of this teammate, estimated capacity and resolved dependencies. Review before assigning.</p>
                <ul className="space-y-2">{suggestedTasks.map(t=><li key={t.id} className="cadence-surface p-2.5 flex flex-wrap items-center justify-between gap-2">
                  <button type="button" className="text-xs text-left font-medium hover:underline" onClick={()=>{setSelectedMemberId(null);openTask(t.id);}}>{t.key} · {t.title}</button>
                  <span className="text-xs tabular-nums" style={{color:'var(--ink-muted)'}}>{t.responsibleRoleName} · {t.estimatedHours}h</span>
                </li>)}</ul>
              </section>
            ) : null}
            {/* Current Open Tasks */}
            <section className="space-y-2">
              <h3 className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                Current work and responsibilities ({selectedTasks.length})
              </h3>
              {selectedTasks.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>No open tasks assigned right now.</p>
              ) : (
                <ul className="space-y-1.5">
                  {selectedTasks.map((t) => (
                    <li key={t.id} className="p-2.5 rounded text-xs flex items-center justify-between gap-2" style={{ border: '1px solid var(--border-default)' }}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedMemberId(null);
                          openTask(t.id);
                        }}
                        className="text-left hover:underline min-w-0 truncate"
                      >
                        <span className="tabular-nums font-semibold mr-1.5" style={{ color: 'var(--accent-text)' }}>{t.key}</span>
                        <span>{t.title}</span>
                      </button>
                      <div className="flex items-center flex-wrap justify-end gap-1 shrink-0">
                        {t.primaryOwnerId === selectedMember.id && <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>Owner</span>}
                        {t.supporters.some(s => s.id === selectedMember.id) && <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>Support</span>}
                        {t.status === 'review' && t.reviewerId === selectedMember.id && <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>Reviewer</span>}
                        {t.status === 'qa' && t.qaOwnerId === selectedMember.id && <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>QA</span>}
                        <StatusBadge status={t.status} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        ) : null}
      </SlideOverDrawer>

      {/* Add Member Modal */}
      <ModalDialog
        open={addMemberOpen && data.canManageInvitations}
        onClose={() => setAddMemberOpen(false)}
        title="Add Member"
        description={returnProject ? "Add a workspace member, then choose their responsibility in the project. Email invitations are managed in Settings." : "Creates a member record in the workspace directory. Use Settings > Access to issue email invitations."}
      >
        <form onSubmit={(e) => void handleAddMember(e)} className="space-y-3">
          {memberError ? (
            <p className="p-2.5 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
              {memberError}
            </p>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="am-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Display Name *
              </label>
              <input
                id="am-name"
                type="text"
                required
                minLength={2}
                maxLength={80}
                value={memberName}
                onChange={(e) => setMemberName(e.target.value)}
                placeholder="Alex Rivera"
                className="cadence-input w-full text-xs"
              />
            </div>
            <div>
              <label htmlFor="am-email" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Email *
              </label>
              <input
                id="am-email"
                type="email"
                required
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                placeholder="alex@example.org"
                className="cadence-input w-full text-xs"
              />
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="am-title" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Title
              </label>
              <input
                id="am-title"
                type="text"
                maxLength={80}
                value={memberTitle}
                onChange={(e) => setMemberTitle(e.target.value)}
                placeholder="Developer"
                className="cadence-input w-full text-xs"
              />
            </div>
            <div>
              <label htmlFor="am-role" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Workspace Access
              </label>
              <select
                id="am-role"
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value as WorkspaceRole)}
                className="cadence-input w-full text-xs"
              >
                {availableRoles.map(role => <option key={role} value={role}>{WORKSPACE_ROLE_LABELS[role]}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="am-capacity" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Weekly Hours
              </label>
              <input
                id="am-capacity"
                type="number"
                min={0}
                max={60}
                step={1}
                value={memberCapacity}
                onChange={(e) => setMemberCapacity(e.target.value)}
                className="cadence-input w-full text-xs tabular-nums"
              />
            </div>
          </div>
          <div>
            <label htmlFor="am-availability" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Availability
            </label>
            <select
              id="am-availability"
              value={memberAvailability}
              onChange={(e) => setMemberAvailability(e.target.value as AvailabilityStatus)}
              className="cadence-input w-full sm:w-56 text-xs"
            >
              {(['available', 'focused', 'limited', 'out_of_office'] as const).map((st) => (
                <option key={st} value={st}>{AVAILABILITY_LABELS[st]}</option>
              ))}
            </select>
          </div>
          <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>Admin includes Lead capabilities. Project responsibilities are separate and can include multiple or custom roles.</p>
          <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={inviteNow} onChange={e => setInviteNow(e.target.checked)} /> Record invitation now (no email sent). You can invite later.</label>
          <div className="flex justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => setAddMemberOpen(false)} className="cadence-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={memberBusy} className="cadence-btn-primary">
              {memberBusy ? 'Adding...' : 'Add Member'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
