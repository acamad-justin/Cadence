'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  AVAILABILITY_LABELS,
  PROJECT_LIFECYCLE_LABELS,
  PROJECT_ROLE_LABELS,
  type DashboardSignal,
  type ExecutiveDashboardData,
} from '@/domain/types';
import { apiRequest, formatRelativeTime, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { DemoTag, HealthBadge, LoadBandBadge } from '@/components/ui/Badges';
import { CadenceProgressRail } from '@/components/ui/CadenceMark';
import { ChevronDownIcon, PlusIcon } from '@/components/ui/Icons';
import { MemberAvatar } from '@/components/ui/MemberAvatar';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';
import { SetupWizard } from '@/features/onboarding/SetupWizard';

type SignalFilter = 'all' | 'blocker' | 'ownership' | 'approval' | 'overdue';

function categoryMatches(category: DashboardSignal['category'], filter: SignalFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'blocker') return category === 'blocker';
  if (filter === 'ownership') return category === 'vacant_role' || category === 'unowned' || category === 'coverage_request';
  if (filter === 'approval') return category === 'approval' || category === 'extension';
  if (filter === 'overdue') return category === 'overdue';
  return true;
}

function categoryTone(category: DashboardSignal['category']): 'danger' | 'warn' | 'info' | 'neutral' {
  if (category === 'blocker') return 'danger';
  if (
    category === 'extension' ||
    category === 'coverage_request' ||
    category === 'vacant_role' ||
    category === 'unowned' ||
    category === 'overdue'
  ) {
    return 'warn';
  }
  if (category === 'approval') return 'info';
  return 'neutral';
}

function categoryLabel(category: DashboardSignal['category']): string {
  switch (category) {
    case 'blocker':
      return 'Blocker';
    case 'extension':
      return 'Extension';
    case 'coverage_request':
      return 'Coverage';
    case 'vacant_role':
      return 'Vacant role';
    case 'unowned':
      return 'Needs owner';
    case 'approval':
      return 'Approval';
    case 'overdue':
      return 'Overdue';
    case 'readiness':
      return 'Setup';
  }
}

export function ExecutiveDashboard() {
  const { session, dataVersion, openTask } = useSession();
  const [data, setData] = useState<ExecutiveDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [signalFilter, setSignalFilter] = useState<SignalFilter>('all');
  const [showAllSignals, setShowAllSignals] = useState(false);
  const [capacityExpanded, setCapacityExpanded] = useState(false);
  const [activityExpanded, setActivityExpanded] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const payload = await apiRequest<ExecutiveDashboardData>('/api/dashboard');
      setData(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load overview.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<ExecutiveDashboardData>('/api/dashboard')
      .then((payload) => {
        if (!active) return;
        setError(null);
        setData(payload);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load overview.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataVersion]);

  const signals = useMemo(() => data?.signals ?? [], [data]);
  const filteredSignals = useMemo(
    () => signals.filter((s) => categoryMatches(s.category, signalFilter)),
    [signals, signalFilter]
  );
  const visibleSignals = showAllSignals ? filteredSignals : filteredSignals.slice(0, 12);

  const actionableSignals = useMemo(
    () => visibleSignals.filter((s) => s.actionableForActor),
    [visibleSignals]
  );
  const riskSignals = useMemo(
    () => visibleSignals.filter((s) => !s.actionableForActor),
    [visibleSignals]
  );

  const groupSignals = (list: DashboardSignal[]) => {
    const groups = new Map<string, { projectId: string; projectKey: string; projectName: string; items: DashboardSignal[] }>();
    for (const sig of list) {
      const key = sig.projectId ?? 'workspace';
      let g = groups.get(key);
      if (!g) {
        g = {
          projectId: key,
          projectKey: sig.projectKey ?? 'WS',
          projectName: sig.projectName ?? 'Workspace',
          items: [],
        };
        groups.set(key, g);
      }
      g.items.push(sig);
    }
    return [...groups.values()];
  };

  const actionableGroups = useMemo(() => groupSignals(actionableSignals), [actionableSignals]);
  const riskGroups = useMemo(() => groupSignals(riskSignals), [riskSignals]);

  if (loading) return <LoadingState label="Loading project overview..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;
  if (!data) return <EmptyState title="No workspace data" description="Create a project to begin tracking work." />;

  const actorRole = session?.actor?.workspaceRole ?? 'viewer';
  const isAdminOrLead = actorRole === 'admin' || actorRole === 'lead';

  if (!data.workspace.onboardingCompletedAt && isAdminOrLead) {
    return <SetupWizard onFinished={() => void load()} />;
  }

  if (data.projects.length === 0) {
    return (
      <div className="max-w-2xl mx-auto py-12">
        <EmptyState
          title="No projects yet"
          description={
            isAdminOrLead
              ? 'Create your first project to plan phases, assign responsibilities, and track progress.'
              : 'Your workspace admin or lead has not created a project yet.'
          }
          action={
            isAdminOrLead ? (
              <Link href="/projects?create=1" className="cadence-btn-primary">
                <PlusIcon className="w-3.5 h-3.5" />
                <span>Create Project</span>
              </Link>
            ) : undefined
          }
        />
      </div>
    );
  }

  const availableMembers = data.capacity.filter(
    (c) => c.loadBand === 'has_bandwidth' || c.loadBand === 'balanced'
  );
  const bandCounts = {
    overloaded: data.capacity.filter((c) => c.loadBand === 'overloaded').length,
    full: data.capacity.filter((c) => c.loadBand === 'full').length,
    balanced: data.capacity.filter((c) => c.loadBand === 'balanced').length,
    has_bandwidth: data.capacity.filter((c) => c.loadBand === 'has_bandwidth').length,
    out_of_office: data.capacity.filter((c) => c.loadBand === 'out_of_office').length,
  };

  const tabCounts: Record<SignalFilter, number> = {
    all: signals.length,
    blocker: signals.filter((s) => categoryMatches(s.category, 'blocker')).length,
    ownership: signals.filter((s) => categoryMatches(s.category, 'ownership')).length,
    approval: signals.filter((s) => categoryMatches(s.category, 'approval')).length,
    overdue: signals.filter((s) => categoryMatches(s.category, 'overdue')).length,
  };
  const nonEmptyCategoryTabs = (['blocker', 'ownership', 'approval', 'overdue'] as const).filter(
    (k) => tabCounts[k] > 0
  );

  const primaryAction =
    actorRole === 'member' ? (
      <Link href="/my-work" className="cadence-btn-primary">
        Go to My Work
      </Link>
    ) : isAdminOrLead ? (
      <Link href="/projects?create=1" className="cadence-btn-primary">
        <PlusIcon className="w-3.5 h-3.5" />
        <span>New Project</span>
      </Link>
    ) : (
      <Link href="/projects" className="cadence-btn-secondary">
        Browse Projects
      </Link>
    );

  return (
    <div className="space-y-8">
      {/* Editorial Top Header */}
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="font-editorial text-3xl font-medium leading-tight" style={{ color: 'var(--ink-primary)' }}>
              Overview
            </h1>
            {data.workspace.isDemo ? <DemoTag /> : null}
          </div>
          <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>
            {data.totals.projectCount} tracked project{data.totals.projectCount === 1 ? '' : 's'}
            {' · '}
            {data.totals.openTaskCount} open task{data.totals.openTaskCount === 1 ? '' : 's'}
            {' · '}
            {availableMembers.length} of {data.capacity.length} teammates with open capacity
          </p>
        </div>
        {primaryAction}
      </header>

      {/* Main Focal Area: Unified, Deduplicated Needs Attention */}
      <section className="space-y-3" aria-labelledby="attention-heading">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-2" style={{ borderBottom: '1px solid var(--border-strong)' }}>
          <h2 id="attention-heading" className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
            Needs Attention
            {signals.length > 0 ? (
              <span className="font-mono-tabular text-sm font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
                {signals.length}
              </span>
            ) : null}
          </h2>

          {nonEmptyCategoryTabs.length > 1 ? (
            <div className="flex flex-wrap items-center gap-4 text-xs" role="tablist" aria-label="Filter items needing attention">
              {(['all', ...nonEmptyCategoryTabs] as const).map((key) => {
                const label =
                  key === 'all'
                    ? 'All'
                    : key === 'blocker'
                      ? 'Blockers'
                      : key === 'ownership'
                        ? 'Ownership'
                        : key === 'approval'
                          ? 'Approvals'
                          : 'Overdue';
                const active = signalFilter === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setSignalFilter(key);
                      setShowAllSignals(false);
                    }}
                    className="pb-1 transition-colors cadence-tap-target inline-flex items-center"
                    style={{
                      color: active ? 'var(--accent-text)' : 'var(--ink-muted)',
                      fontWeight: active ? 600 : 400,
                      borderBottom: active ? '2px solid var(--accent-fill)' : '2px solid transparent',
                    }}
                  >
                    {label} ({tabCounts[key]})
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        {visibleSignals.length === 0 ? (
          <p className="text-sm py-3" style={{ color: 'var(--ink-secondary)' }}>
            No blockers, vacant role bottlenecks, pending approvals, or overdue tasks require attention right now.
          </p>
        ) : (
          <div className="space-y-6">
            {([
              actionableGroups.length > 0 && riskGroups.length > 0
                ? { heading: 'Needs your decision', groups: actionableGroups }
                : actionableGroups.length > 0
                  ? { heading: null, groups: actionableGroups }
                  : null,
              actionableGroups.length > 0 && riskGroups.length > 0
                ? { heading: 'Team & project risks', groups: riskGroups }
                : riskGroups.length > 0
                  ? { heading: null, groups: riskGroups }
                  : null,
            ].filter(Boolean) as Array<{ heading: string | null; groups: typeof actionableGroups }>).map((bucket, idx) => (
              <div key={bucket.heading ?? `all-${idx}`} className="space-y-4">
                {bucket.heading ? (
                  <h3 className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--ink-muted)' }}>
                    {bucket.heading}
                  </h3>
                ) : null}
                {bucket.groups.map((group) => (
                  <div key={`${bucket.heading ?? 'all'}-${group.projectId}`} className="space-y-1">
                    {data.projects.length > 1 ? (
                      <div className="flex items-center gap-2 text-xs pb-1">
                        <span className="font-mono-tabular font-medium" style={{ color: 'var(--accent-text)' }}>
                          {group.projectKey}
                        </span>
                        <span className="font-medium" style={{ color: 'var(--ink-secondary)' }}>
                          {group.projectName}
                        </span>
                      </div>
                    ) : null}

                    <ul className="divide-y divide-(--border-default)" style={{ borderBottom: '1px solid var(--border-default)' }}>
                      {group.items.map((sig) => {
                        const tone = categoryTone(sig.category);
                        return (
                          <li
                            key={sig.id}
                            className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pl-3.5"
                            style={{ borderLeft: `2px solid var(--status-${tone}-border)` }}
                          >
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className="text-xs font-medium"
                                  style={{ color: `var(--status-${tone}-text)` }}
                                >
                                  {categoryLabel(sig.category)}
                                </span>
                                <span className="text-sm wrap-break-word" style={{ color: 'var(--ink-primary)' }}>
                                  {sig.message}
                                </span>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              {sig.secondaryActions?.map((sa) => (
                                <Link
                                  key={sa.href}
                                  href={sa.href}
                                  className="text-xs underline px-1.5 cadence-tap-target inline-flex items-center"
                                  style={{ color: 'var(--ink-secondary)' }}
                                >
                                  {sa.label}
                                </Link>
                              ))}
                              {sig.taskId ? (
                                <button
                                  type="button"
                                  onClick={() => openTask(sig.taskId!, { focusSection: sig.focusSection ?? null })}
                                  className="cadence-btn-secondary text-xs py-1 min-h-8.5"
                                >
                                  {sig.actionLabel}
                                </button>
                              ) : sig.href ? (
                                <Link
                                  href={sig.href}
                                  className="cadence-btn-secondary text-xs py-1 min-h-8.5"
                                >
                                  {sig.actionLabel}
                                </Link>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}
              </div>
            ))}

            {filteredSignals.length > 12 ? (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setShowAllSignals((v) => !v)}
                  className="text-xs font-medium underline cadence-tap-target"
                  style={{ color: 'var(--accent-text)' }}
                >
                  {showAllSignals ? 'Show fewer items' : `Show all ${filteredSignals.length} items`}
                </button>
              </div>
            ) : null}
          </div>
        )}
      </section>

      {/* Project Portfolio */}
      <section className="space-y-3" aria-labelledby="portfolio-heading">
        <div className="flex items-center justify-between gap-2 pb-2" style={{ borderBottom: '1px solid var(--border-strong)' }}>
          <h2 id="portfolio-heading" className="font-editorial text-xl font-medium" style={{ color: 'var(--ink-primary)' }}>
            Projects
          </h2>
          <Link href="/projects" className="text-xs underline" style={{ color: 'var(--accent-text)' }}>
            All projects
          </Link>
        </div>

        <div className="hidden md:block overflow-x-auto">
          <table className="cadence-table">
            <thead>
              <tr>
                <th>Project</th>
                <th>Current Phase</th>
                <th>Execution Progress</th>
                <th>Next Milestone</th>
                <th>Delivery Health</th>
              </tr>
            </thead>
            <tbody>
              {data.projects.map((p) => {
                const hs = p.healthSummary;
                const leadPhase = p.activePhases[0] ?? null;
                return (
                  <tr key={p.id}>
                    <td>
                      <Link href={`/projects/${p.id}`} className="font-medium hover:underline" style={{ color: 'var(--ink-primary)' }}>
                        <span className="font-mono-tabular text-xs mr-2" style={{ color: 'var(--accent-text)' }}>
                          {p.key}
                        </span>
                        {p.name}
                      </Link>
                      <p className="text-xs mt-0.5" style={{ color: 'var(--ink-muted)' }}>
                        {PROJECT_LIFECYCLE_LABELS[p.lifecycleStage]}
                        {' · '}
                        Readiness {p.readiness.met}/{p.readiness.total}
                        {p.readiness.readyToLaunch ? (p.lifecycleStage === 'planning' ? ' (Ready to launch)' : ' (Checks met)') : p.readiness.missingSummary ? ` · ${p.readiness.missingSummary}` : ''}
                      </p>
                    </td>
                    <td className="text-sm">
                      {leadPhase ? (
                        <Link href={`/projects/${p.id}?tab=roadmap&phase=${leadPhase.id}`} className="hover:underline">
                          {leadPhase.title}
                        </Link>
                      ) : (
                        <Link href={`/projects/${p.id}?tab=roadmap`} className="underline text-xs" style={{ color: 'var(--ink-muted)' }}>
                          Plan phases
                        </Link>
                      )}
                    </td>
                    <td>
                      <CadenceProgressRail
                        done={hs.doneTasks}
                        total={hs.totalTasks}
                        blocked={hs.blockedCount}
                      />
                    </td>
                    <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                      {p.nextMilestone ? (
                        <span>
                          {p.nextMilestone.title}{' '}
                          <span className="font-mono-tabular" style={{ color: 'var(--ink-muted)' }}>
                            ({formatShortDate(p.nextMilestone.targetDate)})
                          </span>
                        </span>
                      ) : (
                        <span style={{ color: 'var(--ink-muted)' }}>None scheduled</span>
                      )}
                    </td>
                    <td>
                      <HealthBadge health={hs.health} />
                      {hs.unownedCount > 0 ? (
                        <p className="text-xs mt-0.5" style={{ color: 'var(--status-warn-text)' }}>
                          {hs.unownedCount} unassigned
                        </p>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <ul className="md:hidden divide-y divide-(--border-default)" style={{ borderBottom: '1px solid var(--border-default)' }}>
          {data.projects.map((p) => {
            const hs = p.healthSummary;
            return (
              <li key={p.id} className="py-3.5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/projects/${p.id}`} className="text-sm font-medium hover:underline" style={{ color: 'var(--ink-primary)' }}>
                    <span className="font-mono-tabular text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>
                      {p.key}
                    </span>
                    {p.name}
                  </Link>
                  <HealthBadge health={hs.health} />
                </div>
                <CadenceProgressRail done={hs.doneTasks} total={hs.totalTasks} blocked={hs.blockedCount} compact />
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {PROJECT_LIFECYCLE_LABELS[p.lifecycleStage]}
                  {' · '}
                  Readiness {p.readiness.met}/{p.readiness.total}
                  {p.activePhases[0] ? ` · ${p.activePhases[0].title}` : ''}
                </p>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Secondary Information: Revealed on Demand */}
      <section className="cadence-section-rule divide-y divide-(--border-default)" aria-label="Secondary workspace details">
        {data.capacity.length > 0 ? (
          <div>
            <div className="py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm">
                <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                  Team Capacity
                </span>
                <span className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                  {bandCounts.overloaded > 0 ? `${bandCounts.overloaded} overloaded · ` : ''}
                  {bandCounts.full > 0 ? `${bandCounts.full} at capacity · ` : ''}
                  {bandCounts.balanced} balanced · {bandCounts.has_bandwidth} available capacity
                  {bandCounts.out_of_office > 0 ? ` · ${bandCounts.out_of_office} out of office` : ''}
                </span>
              </div>
              <div className="flex items-center gap-4">
                <Link href="/team" className="text-xs underline" style={{ color: 'var(--accent-text)' }}>
                  Open Team
                </Link>
                <button
                  type="button"
                  onClick={() => setCapacityExpanded((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-medium cadence-tap-target"
                  style={{ color: 'var(--ink-secondary)' }}
                  aria-expanded={capacityExpanded}
                >
                  <span>{capacityExpanded ? 'Hide' : 'Details'}</span>
                  <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${capacityExpanded ? 'rotate-180' : ''}`} />
                </button>
              </div>
            </div>

            {capacityExpanded ? (
              <div className="pb-4 space-y-2 overflow-x-auto">
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  Capacity values are estimates based on planned task hours and availability settings, including a 50% rework reserve for tasks waiting in review or QA.
                </p>
                <table className="cadence-table min-w-165">
                  <thead>
                    <tr>
                      <th>Person</th>
                      <th>Availability</th>
                      <th className="text-right">In progress</th>
                      <th className="text-right">Waiting for review/QA</th>
                      <th className="text-right">Queue</th>
                      <th className="text-right">Committed / Cap.</th>
                      <th className="text-right">Remaining</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.capacity.map((c) => (
                      <tr key={c.member.id}>
                        <td>
                          <div className="flex items-center gap-2.5">
                            <MemberAvatar name={c.member.displayName} size="sm" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium">{c.member.displayName}</p>
                              <p className="text-xs truncate max-w-52" style={{ color: 'var(--ink-muted)' }}>
                                {c.projectRoles.length > 0
                                  ? c.projectRoles
                                      .map((r) => `${r.projectKey}: ${r.roleNames.length > 0 ? r.roleNames.join(', ') : PROJECT_ROLE_LABELS[r.role]}`)
                                      .join(' · ')
                                  : c.member.title}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="text-xs whitespace-nowrap">{AVAILABILITY_LABELS[c.member.availabilityStatus]}</td>
                        <td className="text-right font-mono-tabular text-xs">{c.activeInProgressHours}h</td>
                        <td className="text-right font-mono-tabular text-xs">{c.waitingReviewQaReserveHours}h</td>
                        <td className="text-right font-mono-tabular text-xs">{c.reviewQueueCount + c.qaQueueCount}</td>
                        <td className="text-right font-mono-tabular text-xs font-medium">
                          {c.committedHours}h / {c.effectiveCapacityHours}h
                          {c.unestimatedActiveCount > 0 ? (
                            <span className="block text-[11px] font-normal" style={{ color: 'var(--ink-muted)' }}>
                              +{c.unestimatedActiveCount} unestimated
                            </span>
                          ) : null}
                        </td>
                        <td
                          className="text-right font-mono-tabular text-xs whitespace-nowrap"
                          style={{ color: c.remainingCapacityHours < 0 ? 'var(--status-danger-text)' : 'var(--ink-secondary)' }}
                        >
                          {c.remainingCapacityHours >= 0
                            ? `~${c.remainingCapacityHours}h free`
                            : `${Math.abs(c.remainingCapacityHours)}h over`}
                        </td>
                        <td><LoadBandBadge band={c.loadBand} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </div>
        ) : null}

        {data.recentActivity.length > 0 ? (
          <div>
            <button
              type="button"
              onClick={() => setActivityExpanded((v) => !v)}
              className="w-full py-3.5 flex items-center justify-between gap-2 text-sm cadence-tap-target"
              aria-expanded={activityExpanded}
            >
              <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                Recent Activity
                <span className="font-mono-tabular text-xs font-normal ml-2" style={{ color: 'var(--ink-muted)' }}>
                  {data.recentActivity.length}
                </span>
              </span>
              <span className="inline-flex items-center gap-1 text-xs" style={{ color: 'var(--ink-secondary)' }}>
                <span>{activityExpanded ? 'Hide' : 'Show'}</span>
                <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${activityExpanded ? 'rotate-180' : ''}`} />
              </span>
            </button>
            {activityExpanded ? (
              <ul className="pb-4 divide-y divide-(--border-default) max-h-96 overflow-y-auto">
                {data.recentActivity.map((event) => (
                  <li key={event.id} className="py-2.5 text-sm space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-xs" style={{ color: 'var(--ink-primary)' }}>
                        {event.actorName}
                      </span>
                      <span className="font-mono-tabular text-xs" style={{ color: 'var(--ink-muted)' }}>
                        {formatRelativeTime(event.createdAt)}
                      </span>
                    </div>
                    <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                      {event.taskId && event.taskKey ? (
                        <button
                          type="button"
                          onClick={() => openTask(event.taskId!)}
                          className="font-mono-tabular font-medium underline mr-1"
                          style={{ color: 'var(--accent-text)' }}
                        >
                          {event.taskKey}
                        </button>
                      ) : null}
                      {event.summary}
                    </p>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}
