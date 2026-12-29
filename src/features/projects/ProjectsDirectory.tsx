'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';

import { PROJECT_ROLE_LABELS, PROJECT_LIFECYCLE_LABELS, PROJECT_HEALTH_LABELS, type ProjectSummary } from '@/domain/types';
import { apiRequest, formatShortDate } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { DemoTag, HealthBadge } from '@/components/ui/Badges';
import { CadenceProgressRail } from '@/components/ui/CadenceMark';
import { PlusIcon } from '@/components/ui/Icons';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/ui/StateViews';

const initialFilters = { search: '', lifecycle: 'all', health: 'all', sort: 'name', page: 1, size: 10 };
function roleLabel(project: ProjectSummary) {
  return project.actorRoleNames?.length ? project.actorRoleNames.join(', ') :
    project.actorProjectRole ? PROJECT_ROLE_LABELS[project.actorProjectRole] : 'Workspace member';
}

export function ProjectsDirectory() {
  const router = useRouter();
  const { session, dataVersion, notifyDataChanged } = useSession();
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const canCreate =
    session?.actor?.workspaceRole === 'admin' || session?.actor?.workspaceRole === 'lead';

  const [createOpen, setCreateOpen] = useState(false);
  const [filters, setFilters] = useState(initialFilters);
  const [loadedKey, setLoadedKey] = useState('');
  const storageKey = 'cadence-project-directory-' + (session?.workspace?.id ?? 'none') + '-' + (session?.actor?.id ?? 'anonymous');
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) return;
      try {
        const saved = JSON.parse(window.localStorage.getItem(storageKey) || '{}');
        setFilters({ ...initialFilters, ...saved, page: Number.isInteger(saved.page) && saved.page > 0 ? saved.page : 1,
          size: [10, 25, 50].includes(saved.size) ? saved.size : 10 });
      } catch { setFilters(initialFilters); }
      setLoadedKey(storageKey);
    });
    return () => { active = false; };
  }, [storageKey]);
  useEffect(() => {
    if (loadedKey !== storageKey) return;
    try { window.localStorage.setItem(storageKey, JSON.stringify(filters)); } catch { /* Storage may be unavailable. */ }
  }, [filters, storageKey, loadedKey]);
  const updateFilters = (next: Partial<typeof initialFilters>) => setFilters(previous => ({ ...previous, page: 1, ...next }));
  const filteredProjects = useMemo(() => {
    const query = filters.search.toLowerCase().trim();
    return projects.filter(p => (!query || [p.name, p.key, p.summary, roleLabel(p)].some(s => s.toLowerCase().includes(query))) &&
      (filters.lifecycle === 'all' || p.lifecycleStage === filters.lifecycle) &&
      (filters.health === 'all' || p.healthSummary.health === filters.health))
      .sort((a, b) => filters.sort === 'date' ? (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999') :
        filters.sort === 'attention' ? b.healthSummary.blockedCount + b.healthSummary.overdueCount - a.healthSummary.blockedCount - a.healthSummary.overdueCount :
        a.name.localeCompare(b.name));
  }, [projects, filters]);
  const pageCount = Math.max(1, Math.ceil(filteredProjects.length / filters.size));
  const page = Math.min(filters.page, pageCount);
  const visibleProjects = filteredProjects.slice((page - 1) * filters.size, page * filters.size);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('create') === '1' && canCreate) {
      Promise.resolve().then(() => setCreateOpen(true));
    }
  }, [canCreate]);

  const [key, setKey] = useState('');
  const [name, setName] = useState('');
  const [summary, setSummary] = useState('');
  const [targetDate, setTargetDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const list = await apiRequest<ProjectSummary[]>('/api/projects');
      setProjects(list);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load projects.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest<ProjectSummary[]>('/api/projects')
      .then((list) => {
        if (!active) return;
        setError(null);
        setProjects(list);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load projects.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [dataVersion]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSubmitting(true);
    try {
      const created = await apiRequest<{ id: string }>('/api/projects', {
        method: 'POST',
        body: JSON.stringify({
          key: key.toUpperCase(),
          name,
          summary,
          targetDate: targetDate || null,
        }),
      });
      setKey('');
      setName('');
      setSummary('');
      setTargetDate('');
      setCreateOpen(false);
      // Details have already been saved by creation. Persist the next step without making creation fail.
      try {
        await apiRequest(`/api/projects/${created.id}`, { method: 'PATCH', body: JSON.stringify({ setupStep: 'responsibilities' }) });
      } catch { /* The URL still opens Responsibilities; Details remains editable. */ }
      notifyDataChanged();
      router.push(`/projects/${created.id}/setup?step=responsibilities`);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to create project.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) return <LoadingState label="Loading projects..." />;
  if (error) return <ErrorState message={error} onRetry={() => void load()} />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight leading-tight" style={{ color: 'var(--ink-primary)' }}>
            Projects
          </h1>
          <p className="text-sm mt-1" style={{ color: 'var(--ink-secondary)' }}>
            Find a project, check progress, or start a new plan.
          </p>
        </div>
        {canCreate ? (
          <button type="button" onClick={() => setCreateOpen(true)} className="cadence-btn-primary">
            <PlusIcon className="w-3.5 h-3.5" />
            <span>New Project</span>
          </button>
        ) : null}
      </div>

      {projects.length === 0 ? (
        <EmptyState
          title="No projects yet"
          description="Create your first project to organize milestones, team responsibilities, and tasks."
          action={
            canCreate ? (
              <button type="button" onClick={() => setCreateOpen(true)} className="cadence-btn-primary text-xs">
                <PlusIcon className="w-3.5 h-3.5" />
                <span>Create Project</span>
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="cadence-surface overflow-hidden">
          <div className="p-3 flex flex-wrap items-end gap-2" style={{ borderBottom: '1px solid var(--border-default)' }}>
            <label className="grow min-w-40 text-xs">Search projects<input className="cadence-input w-full mt-1" type="search" placeholder="Name, key, or responsibility" value={filters.search} onChange={e => updateFilters({ search: e.target.value })} /></label>
            <label className="text-xs">Lifecycle<select className="cadence-input block mt-1" value={filters.lifecycle} onChange={e => updateFilters({ lifecycle: e.target.value })}><option value="all">All stages</option>{Object.entries(PROJECT_LIFECYCLE_LABELS).map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select></label>
            <label className="text-xs">Health<select className="cadence-input block mt-1" value={filters.health} onChange={e => updateFilters({ health: e.target.value })}><option value="all">All health</option>{Object.entries(PROJECT_HEALTH_LABELS).map(([value, title]) => <option key={value} value={value}>{title}</option>)}</select></label>
            <label className="text-xs">Sort by<select className="cadence-input block mt-1" value={filters.sort} onChange={e => updateFilters({ sort: e.target.value })}><option value="name">Name</option><option value="date">Target date</option><option value="attention">Needs attention</option></select></label>
            <button className="cadence-btn-secondary" onClick={() => setFilters(initialFilters)}>Clear</button>
          </div>
          {visibleProjects.length === 0 && <div className="p-5 text-sm">No matching projects. Try adjusting the filters.</div>}
          <div className="hidden md:block overflow-x-auto">
            <table className="cadence-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Health</th>
                  <th>Your Role</th>
                  <th>Progress</th>
                  <th>Target Date</th>
                  <th>Next Milestone</th>
                  <th className="text-right">Blocked</th>
                  <th className="text-right">Overdue</th>
                </tr>
              </thead>
              <tbody>
                {visibleProjects.map((p) => {
                  const hs = p.healthSummary;
                  return (
                    <tr key={p.id}>
                      <td>
                        <div className="flex items-center gap-2">
                          <Link href={`/projects/${p.id}`} className="font-semibold hover:underline" style={{ color: 'var(--ink-primary)' }}>
                            <span className="tabular-nums text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>
                              {p.key}
                            </span>
                            {p.name}
                          </Link>
                          {p.isDemo ? <DemoTag /> : null}
                        </div>
                        <p className="text-[11px] mt-0.5 max-w-85" style={{ color: 'var(--ink-secondary)' }}>
                          {p.summary}
                        </p>
                      </td>
                      <td><HealthBadge health={hs.health} /><div className="text-[11px] mt-1" style={{ color: 'var(--ink-muted)' }}>{PROJECT_LIFECYCLE_LABELS[p.lifecycleStage]}</div></td>
                      <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                        {roleLabel(p)}
                      </td>
                      <td>
                        <CadenceProgressRail done={hs.doneTasks} total={hs.totalTasks} blocked={hs.blockedCount} compact />
                      </td>
                      <td className="tabular-nums text-xs whitespace-nowrap">{formatShortDate(p.targetDate)}</td>
                      <td className="text-xs whitespace-nowrap">
                        {p.nextMilestone ? `${p.nextMilestone.title} (${formatShortDate(p.nextMilestone.targetDate)})` : 'None'}
                      </td>
                      <td className="text-right tabular-nums text-xs" style={{ color: hs.blockedCount > 0 ? 'var(--status-danger-text)' : 'var(--ink-secondary)' }}>
                        {hs.blockedCount}
                      </td>
                      <td className="text-right tabular-nums text-xs" style={{ color: hs.overdueCount > 0 ? 'var(--status-warn-text)' : 'var(--ink-secondary)' }}>
                        {hs.overdueCount}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <ul className="md:hidden divide-y divide-(--border-default)">
            {visibleProjects.map((p) => {
              const hs = p.healthSummary;
              return (
                <li key={p.id} className="p-3.5 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <Link href={`/projects/${p.id}`} className="text-sm font-semibold hover:underline" style={{ color: 'var(--ink-primary)' }}>
                      <span className="tabular-nums text-xs mr-1.5" style={{ color: 'var(--accent-text)' }}>
                        {p.key}
                      </span>
                      {p.name}
                    </Link>
                    <HealthBadge health={hs.health} />
                  </div>
                  <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>{p.summary}</p>
                  <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    <span>{PROJECT_LIFECYCLE_LABELS[p.lifecycleStage]}</span>
                    <span>{hs.totalTasks === 0 ? 'No tasks yet' : `${hs.doneTasks}/${hs.totalTasks} done`}</span>
                    <span>{roleLabel(p)}</span>
                    {hs.blockedCount > 0 ? <span style={{ color: 'var(--status-danger-text)' }}>{hs.blockedCount} blocked</span> : null}
                    {hs.overdueCount > 0 ? <span style={{ color: 'var(--status-warn-text)' }}>{hs.overdueCount} overdue</span> : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="p-3 flex flex-wrap items-center justify-between gap-3" style={{ borderTop: '1px solid var(--border-default)' }}>
            <span className="text-xs" aria-live="polite">{filteredProjects.length ? (page - 1) * filters.size + 1 : 0}–{Math.min(page * filters.size, filteredProjects.length)} of {filteredProjects.length} projects</span>
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs flex items-center gap-1">Per page<select className="cadence-input" value={filters.size} onChange={e => updateFilters({ size: Number(e.target.value) })}>{[10, 25, 50].map(size => <option key={size}>{size}</option>)}</select></label>
              <button className="cadence-btn-secondary" disabled={page <= 1} onClick={() => updateFilters({ page: page - 1 })}>Previous</button>
              <span className="text-xs">Page {page} of {pageCount}</span>
              <button className="cadence-btn-secondary" disabled={page >= pageCount} onClick={() => updateFilters({ page: page + 1 })}>Next</button>
            </div>
          </div>
        </div>
      )}

      <ModalDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Project"
        description="Only workspace Admins and Leads can create new projects."
      >
        <form onSubmit={(e) => void handleCreate(e)} className="space-y-4">
          {formError ? (
            <div className="p-3 rounded text-xs" role="alert" style={{ backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)', border: '1px solid var(--status-danger-border)' }}>
              {formError}
            </div>
          ) : null}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label htmlFor="cp-key" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Key (2-8 chars) *
              </label>
              <input
                id="cp-key"
                required
                minLength={2}
                maxLength={8}
                placeholder="OPS"
                value={key}
                onChange={(e) => setKey(e.target.value.toUpperCase())}
                className="cadence-input w-full tabular-nums uppercase"
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor="cp-name" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
                Project Name *
              </label>
              <input
                id="cp-name"
                required
                minLength={2}
                maxLength={80}
                placeholder="Billing Reconciliation"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="cadence-input w-full"
              />
            </div>
          </div>
          <div>
            <label htmlFor="cp-summary" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Summary *
            </label>
            <textarea
              id="cp-summary"
              required
              minLength={4}
              maxLength={400}
              rows={3}
              placeholder="Scope and delivery outcome"
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              className="cadence-input w-full"
            />
          </div>
          <div>
            <label htmlFor="cp-date" className="block text-xs font-medium mb-1" style={{ color: 'var(--ink-secondary)' }}>
              Target Date
            </label>
            <input
              id="cp-date"
              type="date"
              value={targetDate}
              onChange={(e) => setTargetDate(e.target.value)}
              className="cadence-input w-full sm:w-56"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2" style={{ borderTop: '1px solid var(--border-default)' }}>
            <button type="button" onClick={() => setCreateOpen(false)} className="cadence-btn-secondary">
              Cancel
            </button>
            <button type="submit" disabled={submitting} className="cadence-btn-primary">
              {submitting ? 'Creating...' : 'Create Project'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </div>
  );
}
