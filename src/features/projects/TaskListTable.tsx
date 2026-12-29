'use client';

import { formatEstimate } from '@/domain/phases';
import type { TaskListItem } from '@/domain/types';
import { formatShortDate } from '@/lib/api-client';
import { BlockedBadge, PriorityBadge, StatusBadge } from '@/components/ui/Badges';

export function TaskListTable({ tasks, onOpenTask }: { tasks: TaskListItem[]; onOpenTask: (id: string) => void }) {
  return (
    <div className="cadence-task-list cadence-surface">
      <div className="cadence-task-list-scroll hidden md:block" role="region" aria-label="Task list table" tabIndex={0}>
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

      <ul className="cadence-task-list-scroll md:hidden divide-y divide-(--border-default)" aria-label="Task list" tabIndex={0}>
        {tasks.map((t) => (
          <li key={t.id} className="p-3.5 space-y-1.5">
            <div className="flex items-start justify-between gap-2">
              <button
                type="button"
                onClick={() => onOpenTask(t.id)}
                className="text-left text-xs font-medium hover:underline"
                style={{ color: 'var(--ink-primary)' }}
              >
                <span className="tabular-nums mr-1" style={{ color: 'var(--accent-text)' }}>
                  {t.key}
                </span>
                {t.title}
              </button>
              <StatusBadge status={t.status} />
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
            <div className="flex flex-wrap justify-between gap-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              <span>{t.phaseTitle ?? 'Unplanned'} · {t.primaryOwner?.displayName ?? 'Unassigned'}</span>
              <span className="tabular-nums">
                {t.estimatedHours !== null ? formatEstimate(t.estimatedHours, t.estimateUnit) : 'Not set'}
                {t.dueDate ? ` · ${formatShortDate(t.dueDate)}` : ''}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
