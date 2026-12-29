import type { EvidenceKind } from '../domain/types';
import type { IntegrationAdapterDescriptor } from './types';

export function detectEvidenceKind(rawUrl: string): EvidenceKind {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();

    if (host === 'github.com' || host.endsWith('.github.com')) {
      if (path.includes('/pull/')) return 'github_pr';
      if (path.includes('/issues/')) return 'github_issue';
    }
    if (host === 'figma.com' || host.endsWith('.figma.com')) {
      return 'figma';
    }
    if (host === 'docs.google.com' || host === 'drive.google.com') {
      return 'google_doc';
    }
    return 'url';
  } catch {
    return 'url';
  }
}

export const PLANNED_INTEGRATION_ADAPTERS: readonly IntegrationAdapterDescriptor[] = [
  {
    id: 'github',
    name: 'GitHub PR and Check Sync',
    purpose: 'Surface pull request status, CI check conclusions, and review state on linked tasks.',
    status: 'planned',
    requiredScopes: ['repo:read', 'pull_requests:read', 'checks:read'],
    manualFallback: 'Paste GitHub PR or issue URLs directly as task evidence links.',
    direction: 'inbound',
  },
  {
    id: 'figma',
    name: 'Figma Design Handoffs',
    purpose: 'Track frame readiness, design review sign-off, and updated handoff links.',
    status: 'planned',
    requiredScopes: ['files:read', 'file_comments:read'],
    manualFallback: 'Attach Figma frame or prototype links with acceptance criteria notes.',
    direction: 'inbound',
  },
  {
    id: 'google_calendar',
    name: 'Calendar Milestone Sync',
    purpose: 'Publish project milestone target dates and approved team out-of-office windows.',
    status: 'planned',
    requiredScopes: ['calendar.events.readonly', 'calendar.events (optional publish)'],
    manualFallback: 'Set milestone dates and personal availability status inside Cadence.',
    direction: 'bidirectional',
  },
  {
    id: 'discord_slack',
    name: 'Discord and Slack Digests',
    purpose: 'Send opt-in channel alerts for newly flagged blockers, overdue milestones, and review queues.',
    status: 'planned',
    requiredScopes: ['incoming-webhook', 'chat:write (optional)'],
    manualFallback: 'Review the Lead Operational Attention tabs and My Work queues directly.',
    direction: 'outbound',
  },
];
