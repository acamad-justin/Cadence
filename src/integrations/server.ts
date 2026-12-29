import 'server-only';
import { AppError } from '@/db/errors';
import { parseGitHubPull, webhookProvider, type GitHubPullStatus, type IntegrationAvailability } from './operational';

export function integrationAvailability(workspaceId:string, mode:string):IntegrationAvailability {
  const bound=mode==='supabase' && process.env.CADENCE_INTEGRATION_WORKSPACE_ID===workspaceId;
  const provider=bound ? webhookProvider(process.env.CADENCE_DIGEST_WEBHOOK_URL ?? '') : null;
  return {
    github:Boolean(bound && process.env.CADENCE_GITHUB_TOKEN && allowedRepos().size),
    digest:Boolean(provider), digestProvider:provider,
  };
}
function allowedRepos() {
  return new Set((process.env.CADENCE_GITHUB_ALLOWED_REPOSITORIES ?? '').split(',').map(v=>v.trim().toLowerCase()).filter(v=>/^[a-z0-9-]+\/[a-z0-9_.-]+$/.test(v)));
}
async function githubJson(path:string):Promise<unknown> {
  const result=await fetch('https://api.github.com'+path,{
    headers:{Authorization:'Bearer '+process.env.CADENCE_GITHUB_TOKEN,Accept:'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'Cadence-Operations'},
    method:'GET',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000),
  }).catch(()=>{throw new AppError(502,'GITHUB_UNAVAILABLE','GitHub could not be reached. Try again later.');});
  if(!result.ok) throw new AppError(502,'GITHUB_SYNC_FAILED','GitHub returned '+result.status+'. Check repository access, token permissions, and API limits.');
  return result.json();
}
export async function fetchPullStatus(rawUrl:string,workspaceId:string,mode:string):Promise<GitHubPullStatus> {
  if(!integrationAvailability(workspaceId,mode).github) throw new AppError(409,'GITHUB_NOT_CONFIGURED','GitHub sync is not configured for this workspace.');
  const parsed=parseGitHubPull(rawUrl);
  if(!parsed || !allowedRepos().has(parsed.repository.toLowerCase())) throw new AppError(403,'GITHUB_REPOSITORY_NOT_ALLOWED','This linked pull request is not in the administrator-approved repository allowlist.');
  const prefix='/repos/'+parsed.repository;
  const pr=await githubJson(prefix+'/pulls/'+parsed.number) as {state:string;draft?:boolean;merged?:boolean;head?:{sha:string};requested_reviewers?:unknown[];requested_teams?:unknown[]};
  const sha=pr.head?.sha ?? '';
  if(!/^[0-9a-f]{40}$/i.test(sha)) throw new AppError(502,'GITHUB_RESPONSE_INVALID','GitHub did not return a valid pull request commit.');
  const [checksResult, reviewsResult]=await Promise.all([
    githubJson(prefix+'/commits/'+sha+'/check-runs?per_page=100'),
    githubJson(prefix+'/pulls/'+parsed.number+'/reviews?per_page=100'),
  ]);
  const checks=checksResult as {total_count:number;check_runs:Array<{status:string;conclusion:string|null}>};
  const reviews=reviewsResult as Array<{user?:{login:string};state:string}>;
  if(!Array.isArray(checks.check_runs)||!Array.isArray(reviews)) throw new AppError(502,'GITHUB_RESPONSE_INVALID','GitHub returned an unexpected checks or reviews response.');
  const latest=new Map<string,string>();
  for(const r of reviews) if(r.user?.login && ['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(r.state)) latest.set(r.user.login,r.state);
  const successful=checks.check_runs.filter(c=>c.status==='completed'&&c.conclusion==='success').length;
  const failed=checks.check_runs.filter(c=>c.status==='completed'&&['failure','timed_out','action_required','cancelled','startup_failure','stale'].includes(c.conclusion??'')).length;
  const pending=checks.check_runs.filter(c=>c.status!=='completed').length;
  return {repository:parsed.repository, number:parsed.number, state:pr.merged?'merged':pr.state==='closed'?'closed':pr.draft?'draft':'open',sha,
    checks:{total:checks.total_count,successful,failed,pending,other:checks.check_runs.length-successful-failed-pending,incomplete:checks.total_count>checks.check_runs.length},
    reviews:{approved:[...latest.values()].filter(v=>v==='APPROVED').length,changesRequested:[...latest.values()].filter(v=>v==='CHANGES_REQUESTED').length,requested:(pr.requested_reviewers?.length??0)+(pr.requested_teams?.length??0),incomplete:reviews.length===100},
    syncedAt:new Date().toISOString()};
}
export async function sendConfiguredDigest(text:string,workspaceId:string,mode:string) {
  const config=integrationAvailability(workspaceId,mode);
  if(!config.digest || !config.digestProvider) throw new AppError(409,'DIGEST_NOT_CONFIGURED','Configure a workspace-specific Slack or Discord webhook first.');
  const url=new URL(process.env.CADENCE_DIGEST_WEBHOOK_URL!);
  if(config.digestProvider==='Discord') url.searchParams.set('wait','true');
  const result=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(config.digestProvider==='Slack'?{text,mrkdwn:false}:{content:text,allowed_mentions:{parse:[]}}),redirect:'error',signal:AbortSignal.timeout(12000)}).catch(()=>{throw new AppError(502,'DIGEST_UNCONFIRMED','The digest delivery could not be confirmed. Check the channel before retrying.');});
  if(!result.ok) throw new AppError(502,'DIGEST_FAILED','The webhook returned '+result.status+'. No delivery was confirmed.');
  return {provider:config.digestProvider,sentAt:new Date().toISOString()};
}
