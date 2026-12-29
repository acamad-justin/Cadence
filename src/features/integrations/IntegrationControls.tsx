'use client';
import {useEffect,useState} from 'react';
import {useSession} from '@/components/shell/SessionProvider';
import {apiRequest} from '@/lib/api-client';
import type {IntegrationAvailability} from '@/integrations/operational';
export function IntegrationControls() {
  const {session}=useSession();
  const [config,setConfig]=useState<IntegrationAvailability|null>(null);
  const [preview,setPreview]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [notice,setNotice]=useState('');
  const [error,setError]=useState('');
  useEffect(()=>{let live=true;apiRequest<IntegrationAvailability>('/api/integrations/status').then(x=>{if(live)setConfig(x);}).catch(()=>{if(live)setError('Integration configuration unavailable.');});return()=>{live=false;};},[session?.actor?.id]);
  const admin=session?.actor?.workspaceRole==='admin';
  const getPreview=async()=>{setBusy(true);setError('');setNotice('');try{const data=await apiRequest<{text:string}>('/api/integrations/digest');setPreview(data.text);}catch(e){setError(e instanceof Error?e.message:'Unable to prepare digest.');}finally{setBusy(false);}};
  const send=async()=>{if(!preview)return;setBusy(true);setError('');setNotice('');try{const result=await apiRequest<{provider:string;sentAt:string}>('/api/integrations/digest',{method:'POST',body:JSON.stringify({approvedText:preview})});setNotice('Digest delivered to '+result.provider+'.');setPreview(null);}catch(e){setError(e instanceof Error?e.message:'Delivery not confirmed.');}finally{setBusy(false);}};
  return <section className="cadence-surface p-4 space-y-3">
    <h3 className="text-sm font-semibold">Operational integrations</h3>
    <p className="text-xs" style={{color:'var(--ink-secondary)'}}>GitHub checks: <strong>{config?.github?'Configured (manual refresh on linked pull requests)':'Not connected'}</strong>. Cadence status is never advanced automatically by GitHub.</p>
    <p className="text-xs" style={{color:'var(--ink-secondary)'}}>Slack / Discord digest: <strong>{config?.digest?'Configured · '+config.digestProvider:'Not connected'}</strong>. An Admin can preview aggregate counts, then explicitly send. No automatic posts.</p>
    {!config?.github || !config?.digest?<p className="text-xs" style={{color:'var(--ink-muted)'}}>An administrator must configure workspace-bound credentials in deployment secrets. Never paste API tokens in task evidence or project fields.</p>:null}
    {error?<p role="alert" className="text-xs" style={{color:'var(--status-danger-text)'}}>{error}</p>:null}
    {notice?<p role="status" className="text-xs" style={{color:'var(--status-ok-text)'}}>{notice}</p>:null}
    {admin?<><button type="button" className="cadence-btn-secondary text-xs" disabled={busy} onClick={()=>void getPreview()}>Preview delivery digest</button>
      {preview?<div className="p-3 space-y-3 rounded" style={{background:'var(--bg-subtle)'}}><p className="whitespace-pre-wrap text-xs">{preview}</p><div className="flex flex-wrap gap-2"><button type="button" className="cadence-btn-secondary text-xs" disabled={busy} onClick={()=>setPreview(null)}>Close preview</button><button type="button" className="cadence-btn-primary text-xs" disabled={busy||!config?.digest} onClick={()=>void send()}>Send exact preview to {config?.digestProvider??'channel'}</button></div></div>:null}</>:null}
  </section>;
}
