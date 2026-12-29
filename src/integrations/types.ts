import type { EvidenceKind } from '../domain/types';

export type IntegrationProvider = 'github' | 'figma' | 'google_calendar' | 'discord_slack';

export interface IntegrationAdapterDescriptor {
  id: IntegrationProvider;
  name: string;
  purpose: string;
  status: 'planned' | 'active';
  requiredScopes: string[];
  manualFallback: string;
  direction: 'inbound' | 'outbound' | 'bidirectional';
}

export interface EvidenceSyncResult {
  externalId: string;
  url: string;
  kind: EvidenceKind;
  title: string;
  state: string;
  syncedAt: string;
}

export interface IntegrationAdapter {
  descriptor: IntegrationAdapterDescriptor;
  validateConfiguration(): { configured: boolean; missingKeys: string[] };
}
