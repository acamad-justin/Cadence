'use client';

import { roleReadinessBreakdown } from '@/domain/readiness';
import type { ProjectRoleSlot } from '@/domain/types';

export function RoleReadinessSummary({ slots }: { slots: ProjectRoleSlot[] }) {
  const summary = roleReadinessBreakdown(slots);
  const entries = [
    { label: 'Configured', value: summary.configured },
    { label: 'Staffed', value: summary.staffed.length },
    { label: 'Required, unstaffed', value: summary.incomplete.length },
    { label: 'Optional, unstaffed', value: summary.optional.length },
    { label: 'Observer roles', value: summary.observers.length }
  ];
  return (
    <section aria-label="Role staffing summary" className="space-y-2 p-3 rounded" style={{ border: '1px solid var(--border-default)', backgroundColor: 'var(--bg-subtle)' }}>
      <dl className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
        {entries.map(entry => <div key={entry.label}>
          <dt style={{ color: 'var(--ink-secondary)' }}>{entry.label}</dt>
          <dd className="font-semibold tabular-nums mt-1" style={{ color: entry.label === 'Required, unstaffed' && entry.value > 0 ? 'var(--status-warn-text)' : 'var(--ink-primary)' }}>{entry.value}</dd>
        </div>)}
      </dl>
      <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
        Optional roles have no open work requiring them. Observer roles do not count as delivery staffing.
        {summary.incomplete.length > 0 ? ' ' + summary.incomplete.map(s => s.name).join(', ') + ' need eligible teammates before launch.' : ''}
        {!summary.staffed.length ? ' Assign at least one eligible delivery teammate before launch.' : ''}
      </p>
    </section>
  );
}
