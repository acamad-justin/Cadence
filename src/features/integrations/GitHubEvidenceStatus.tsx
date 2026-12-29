'use client';
import {useEffect,useState} from 'react';
import type {TaskLink} from '@/domain/types';
import type {GitHubPullStatus,IntegrationAvailability} from '@/integrations/operational';
import {apiRequest,formatRelativeTime} from '@/lib/api-client';
export function GitHubEvidenceStatus({taskId,links}:{taskId:string;links:TaskLink[]}) {
  const [config,setConfig]=useState<IntegrationAvailability|null>(null);
  const [states,setStates]=useState<Record<string,GitHubPullStatus>>({});
  const [error,setError]=useState('');
  const [busy,setBusy]=useState<string|null>(null);
  const pulls=links.filter(l=>l.kind==='github_pr');
  useEffect(()=>{let live=true;apiRequest<IntegrationAvailability>('/api/integrations/status').then(x=>{if(live)setConfig(x);}).catch(()=>{if(live)setError('Integration configuration unavailable.');});return()=>{live=false;};},[]);
  if(!pulls.length)return null;
  const sync=async(linkId:string)=>{
    setBusy(linkId);setError('');
    try{const result=await apiRequest<GitHubPullStatus>('/api/tasks/'+encodeURIComponent(taskId)+'/github-status',{method:'POST',body:JSON.stringify({linkId})});setStates(s=>({...s,[linkId]:result}));}
    catch(e){setError(e instanceof Error?e.message:'Unable to check GitHub.');}
    finally{setBusy(null);}
  };
  return <section className="cadence-surface p-3 space-y-2">
    <h4 className="text-xs font-semibold">GitHub pull request status</h4>
    {config && !config.github?<p className="text-xs" style={{color:'var(--ink-muted)'}}>Not connected. Ask your workspace Admin to configure approved repositories. Linked evidence remains available.</p>:null}
    {error?<p role="alert" className="text-xs" style={{color:'var(--status-danger-text)'}}>{error}</p>:null}
    {config?.github?pulls.map(link=>{const s=states[link.id];return <div key={link.id} className="py-2 border-t border-(--border-default) space-y-1">
      <div className="flex flex-wrap justify-between items-center gap-2"><span className="text-xs font-medium">{link.label}</span><button type="button" className="cadence-btn-secondary text-xs" disabled={busy!==null} onClick={()=>void sync(link.id)}>{busy===link.id?'Checking…':s?'Refresh':'Check status'}</button></div>
      {s?<div className="text-xs space-y-1" style={{color:'var(--ink-secondary)'}}><p>{s.repository} #{s.number} · {s.state} · {s.sha.slice(0,7)}</p><p>{s.checks.total===0?'No check runs reported':s.checks.successful+' passed · '+s.checks.failed+' failed · '+s.checks.pending+' pending · '+s.checks.other+' other'}{s.checks.incomplete?' (partial results)':''}</p><p>{s.reviews.approved} approvals · {s.reviews.changesRequested} changes requested · {s.reviews.requested} requested{ s.reviews.incomplete?' (partial results)':''}</p><p>Checked {formatRelativeTime(s.syncedAt)}. GitHub status does not automatically approve Cadence work.</p></div>:null}
    </div>;}):null}
  </section>;
}
