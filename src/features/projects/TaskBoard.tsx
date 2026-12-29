'use client';

import { formatEstimate } from '@/domain/phases';
import { TASK_STATUS_LABELS, TASK_STATUS_ORDER, type TaskListItem } from '@/domain/types';
import { formatShortDate } from '@/lib/api-client';
import { BlockedBadge, PriorityBadge } from '@/components/ui/Badges';
import { MemberAvatar } from '@/components/ui/MemberAvatar';

export function TaskBoard({ tasks, onOpenTask }: { tasks: TaskListItem[]; onOpenTask: (id: string) => void }) {
  return (
    <div className="cadence-task-board" role="region" aria-label="Task board columns" tabIndex={0}>
      <div className="cadence-task-board-grid">
        {TASK_STATUS_ORDER.map((status) => {
          const columnTasks = tasks.filter((t) => t.status === status);
          return (
            <div
              key={status}
              className="cadence-task-column rounded-md"
              style={{ backgroundColor: 'var(--bg-subtle)', border: '1px solid var(--border-default)' }}
            >
              <div
                className="px-3 py-2 flex items-center justify-between shrink-0"
                style={{ borderBottom: '1px solid var(--border-default)' }}
              >
                <span className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
                  {TASK_STATUS_LABELS[status]}
                </span>
                <span
                  className="text-[11px] tabular-nums px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: 'var(--bg-surface)', color: 'var(--ink-secondary)' }}
                >
                  {columnTasks.length}
                </span>
              </div>
              <div className="cadence-task-column-scroll p-2 space-y-2" role="region" aria-label={`${TASK_STATUS_LABELS[status]} tasks (${columnTasks.length})`} tabIndex={0}>
                {columnTasks.length === 0 ? (
                  <p className="text-[11px] p-2 text-center" style={{ color: 'var(--ink-muted)' }}>
                    Empty
                  </p>
                ) : (
                  columnTasks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => onOpenTask(t.id)}
                      className="w-full text-left p-2.5 rounded transition-colors hover:bg-(--bg-hover) focus-visible:outline-offset-0"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        border: t.isBlocked
                          ? '1px solid var(--status-danger-border)'
                          : '1px solid var(--border-default)',
                      }}
                    >
                      <div className="flex items-center justify-between gap-1 mb-1">
                        <span className="tabular-nums text-[11px] font-semibold" style={{ color: 'var(--accent-text)' }}>
                          {t.key}
                        </span>
                        <PriorityBadge priority={t.priority} />
                      </div>
                      <p className="text-xs font-medium leading-snug line-clamp-2" style={{ color: 'var(--ink-primary)' }}>
                        {t.title}
                      </p>
                      {t.responsibleRoleName ? (
                        <p className="text-[10px] mt-1" style={{ color: t.responsibleRoleVacant ? 'var(--status-warn-text)' : 'var(--ink-muted)' }}>
                          {t.responsibleRoleName}{t.responsibleRoleVacant ? ' (vacant)' : ''}
                        </p>
                      ) : null}
                      <div className="mt-1.5 flex flex-wrap gap-1">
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
                      <div className="mt-2 pt-2 flex items-center justify-between gap-2 text-[11px]" style={{ borderTop: '1px solid var(--border-default)', color: 'var(--ink-muted)' }}>
                        <div className="flex items-center gap-1.5 min-w-0">
                          {t.primaryOwner ? (
                            <>
                              <MemberAvatar name={t.primaryOwner.displayName} size="xs" />
                              <span className="truncate">{t.primaryOwner.displayName.replace(/^Demo\s+/i, '')}</span>
                            </>
                          ) : (
                            <span>Unassigned</span>
                          )}
                        </div>
                        <span className="tabular-nums shrink-0">
                          {t.estimatedHours !== null ? formatEstimate(t.estimatedHours, t.estimateUnit) : 'Unest.'}
                        </span>
                      </div>
                      {t.dueDate || t.unresolvedDependencyCount > 0 ? (
                        <div className="mt-1 flex items-center justify-between text-[10px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
                          <span>{t.dueDate ? formatShortDate(t.dueDate) : ''}</span>
                          {t.unresolvedDependencyCount > 0 ? <span>{t.unresolvedDependencyCount} prereq</span> : null}
                        </div>
                      ) : null}
                    </button>
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
