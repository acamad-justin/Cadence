'use client';

import { formatEstimate } from '@/domain/phases';
import type { TaskListItem } from '@/domain/types';
import { formatShortDate } from '@/lib/api-client';
import { BlockedBadge, PriorityBadge, StatusBadge } from '@/components/ui/Badges';

export function TaskListTable({ tasks, onOpenTask }: { tasks: TaskListItem[]; onOpenTask: (id: string) => void }) {
  return (
    <div className="cadence-task-list cadence-surface min-w-0 @container">
      <div className="cadence-task-list-scroll hidden @min-[880px]:block" role="region" aria-label="Task list table" tabIndex={0}>
        <table className="cadence-table min-w-215">
          <thead>
            <tr>
              <th>Key & Task</th>
              <th>Phase</th>
              <th>Stage</th>
              <th>Priority</th>
              <th>Role / Owner</th>
              <th>Reviewer / QA</th>
              <th className="text-right">Estimate</th>
              <th>Due</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((t) => (
              <tr key={t.id}>
                <td className="max-w-75">
                  <button
                    type="button"
                    onClick={() => onOpenTask(t.id)}
                    className="text-left hover:underline block"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    <span className="tabular-nums text-xs font-semibold mr-1.5" style={{ color: 'var(--accent-text)' }}>
                      {t.key}
                    </span>
                    <span className="font-medium text-xs">{t.title}</span>
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {t.isBlocked ? <BlockedBadge /> : null}
                    {!t.primaryOwnerId && t.status !== 'done' ? (
                      <span
                        className="px-1.5 py-0.5 text-[10px] font-medium rounded"
                        style={{
                          backgroundColor: 'var(--status-warn-bg)',
                          color: 'var(--status-warn-text)',
                          border: '1px solid var(--status-warn-border)',
                        }}
                      >
                        Needs owner
                      </span>
                    ) : null}
                  </div>
                </td>
                <td className="text-xs whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                  {t.phaseTitle ?? 'Unplanned'}
                </td>
                <td><StatusBadge status={t.status} /></td>
                <td><PriorityBadge priority={t.priority} /></td>
                <td className="text-xs whitespace-nowrap">
                  <div>
                    <p>{t.primaryOwner?.displayName ?? 'Unassigned'}</p>
                    {t.responsibleRoleName ? (
                      <p className="text-[11px]" style={{ color: t.responsibleRoleVacant ? 'var(--status-warn-text)' : 'var(--ink-muted)' }}>
                        {t.responsibleRoleName}{t.responsibleRoleVacant ? ' (vacant)' : ''}
                      </p>
                    ) : null}
                  </div>
                </td>
                <td className="text-[11px] whitespace-nowrap" style={{ color: 'var(--ink-secondary)' }}>
                  <div>R: {t.reviewer?.displayName.replace(/^Demo\s+/i, '') ?? '-'}</div>
                  <div>QA: {t.qaOwner?.displayName.replace(/^Demo\s+/i, '') ?? '-'}</div>
                </td>
                <td className="text-right tabular-nums text-xs whitespace-nowrap" style={{ color: t.estimatedHours === null ? 'var(--ink-muted)' : 'var(--ink-primary)' }}>
                  {t.estimatedHours !== null ? formatEstimate(t.estimatedHours, t.estimateUnit) : 'Not set'}
                </td>
                <td className="tabular-nums text-xs whitespace-nowrap">{formatShortDate(t.dueDate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="cadence-task-list-scroll min-w-0 @min-[880px]:hidden divide-y divide-(--border-default)" aria-label="Task list" tabIndex={0}>
        {tasks.map((t) => (
          <li key={t.id} className="p-3.5 space-y-2.5 min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-2 min-w-0">
              <button
                type="button"
                onClick={() => onOpenTask(t.id)}
                className="min-w-0 basis-40 grow text-left min-h-11 text-sm font-medium hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 [overflow-wrap:anywhere]"
                style={{ color: 'var(--ink-primary)', outlineColor: 'var(--accent-fill)' }}
              >
                <span className="block tabular-nums text-xs font-semibold mb-0.5" style={{ color: 'var(--accent-text)' }}>
                  {t.key}
                </span>
                {t.title}
              </button>
              <div className="shrink-0 pt-0.5"><StatusBadge status={t.status} /></div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <PriorityBadge priority={t.priority} />
              {t.isBlocked ? <BlockedBadge /> : null}
              {!t.primaryOwnerId && t.status !== 'done' ? (
                <span
                  className="px-1.5 py-0.5 text-[10px] font-medium rounded"
                  style={{
                    backgroundColor: 'var(--status-warn-bg)',
                    color: 'var(--status-warn-text)',
                    border: '1px solid var(--status-warn-border)',
                  }}
                >
                  Needs owner
                </span>
              ) : null}
            </div>
            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 pt-2 text-xs" style={{ borderTop: '1px solid var(--border-default)' }}>
              <div className="min-w-0">
                <dt className="font-medium" style={{ color: 'var(--ink-muted)' }}>Phase</dt>
                <dd className="mt-0.5 [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{t.phaseTitle ?? 'Unplanned'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="font-medium" style={{ color: 'var(--ink-muted)' }}>Owner / role</dt>
                <dd className="mt-0.5 [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{t.primaryOwner?.displayName ?? 'Unassigned'}</dd>
                {t.responsibleRoleName ? <dd className="[overflow-wrap:anywhere]" style={{ color: t.responsibleRoleVacant ? 'var(--status-warn-text)' : 'var(--ink-secondary)' }}>{t.responsibleRoleName}{t.responsibleRoleVacant ? ' (vacant)' : ''}</dd> : null}
              </div>
              <div className="min-w-0">
                <dt className="font-medium" style={{ color: 'var(--ink-muted)' }}>Reviewer</dt>
                <dd className="mt-0.5 [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{t.reviewer?.displayName ?? 'Not assigned'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="font-medium" style={{ color: 'var(--ink-muted)' }}>QA owner</dt>
                <dd className="mt-0.5 [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{t.qaOwner?.displayName ?? 'Not assigned'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="font-medium" style={{ color: 'var(--ink-muted)' }}>Estimate</dt>
                <dd className="mt-0.5 tabular-nums [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{t.estimatedHours !== null ? formatEstimate(t.estimatedHours, t.estimateUnit) : 'Not set'}</dd>
              </div>
              <div className="min-w-0">
                <dt className="font-medium" style={{ color: 'var(--ink-muted)' }}>Due</dt>
                <dd className="mt-0.5 tabular-nums [overflow-wrap:anywhere]" style={{ color: 'var(--ink-primary)' }}>{t.dueDate ? formatShortDate(t.dueDate) : 'Not set'}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
