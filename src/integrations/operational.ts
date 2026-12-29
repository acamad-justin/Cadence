import type { ExecutiveDashboardData } from '@/domain/types';

export interface IntegrationAvailability { github:boolean; digest:boolean; digestProvider:'Slack'|'Discord'|null; }
export interface GitHubPullStatus {
  repository:string; number:number; state:'open'|'draft'|'closed'|'merged'; sha:string;
  checks:{total:number; successful:number; failed:number; pending:number; other:number; incomplete:boolean};
  reviews:{approved:number; changesRequested:number; requested:number; incomplete:boolean};
  syncedAt:string;
}

export function parseGitHubPull(url:string) {
  try {
    const u=new URL(url);
    if(u.protocol!=='https:' || u.hostname!=='github.com' || u.port || u.username || u.password) return null;
    const match=u.pathname.match(/^\/([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+)\/pull\/([1-9][0-9]{0,9})(?:\/(?:files|commits|checks))?\/?$/);
    if(!match) return null;
    return {repository:match[1]+'/'+match[2],number:Number(match[3])};
  } catch {return null;}
}
export function webhookProvider(url:string): 'Slack'|'Discord'|null {
  try {
    const u=new URL(url);
    if(u.protocol!=='https:' || u.port || u.username || u.password || u.search || u.hash) return null;
    if(u.hostname==='hooks.slack.com' && /^\/services\/[A-Za-z0-9]+\/[A-Za-z0-9]+\/[A-Za-z0-9_-]+$/.test(u.pathname)) return 'Slack';
    if(u.hostname==='discord.com' && /^\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/.test(u.pathname)) return 'Discord';
    return null;
  } catch {return null;}
}
export function makeDigest(totals: ExecutiveDashboardData['totals']) {
  // Aggregate work counts only; no private names, task titles, credentials, or links.
  return 'Cadence delivery digest\nProjects: '+totals.projectCount+'\nOpen tasks: '+totals.openTaskCount+'\nBlocked: '+totals.blockedTaskCount+'\nOverdue: '+totals.overdueTaskCount+'\nAwaiting review: '+totals.reviewQueueCount+'\nAwaiting QA: '+totals.qaQueueCount;
}
