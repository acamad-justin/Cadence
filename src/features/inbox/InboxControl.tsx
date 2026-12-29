'use client';
import { useCallback, useMemo, useState } from 'react';
import { useWorkspaceResource } from '@/lib/use-workspace-resource';
import { useSession } from '@/components/shell/SessionProvider';
import { ModalDialog } from '@/components/ui/ModalDialog';
import type { InboxItem, InboxPayload } from '@/domain/inbox';
import { apiRequest, formatRelativeTime } from '@/lib/api-client';

const labels: Record<InboxItem['category'], string> = {assignment:'Assignment', review:'Review', qa:'QA', blocker:'Blocker', extension:'Deadline extension', deadline:'Overdue'};
export function InboxControl() {
  const { session } = useSession();
  const actor = session?.actor;
  if (!actor || actor.workspaceRole === 'viewer') return null;
  return <ActorInbox key={actor.workspaceId + ':' + actor.id} storageKey={'cadence_inbox:' + actor.workspaceId + ':' + actor.id} />;
}
function ActorInbox({storageKey}:{storageKey:string}) {
  const {openTask} = useSession();
  const [open,setOpen] = useState(false);
  const {data: payload, error: resourceError, load: refreshInbox} = useWorkspaceResource<InboxPayload>('/api/inbox');
  const [readOverrides, setReadOverrides] = useState<string[]>([]);
  const data = useMemo(() => {
    if (!payload) return null;
    let saved: string[] = [];
    if (payload.readState === 'browser') {
      try { const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]'); if (Array.isArray(value)) saved = value.filter(x => typeof x === 'string'); } catch {}
    }
    return { ...payload, readIds: [...new Set([...payload.readIds, ...saved, ...readOverrides])] };
  }, [payload, readOverrides, storageKey]);
  const [error,setError] = useState('');
  const [busy,setBusy] = useState(false);
  const [unreadOnly,setUnreadOnly] = useState(false);

  const markRead = useCallback(async (ids:string[]) => {
    if(!data || !ids.length) return;
    setBusy(true);
    try {
      const next=[...new Set([...data.readIds,...ids])];
      if(data.readState==='server') {
        const result=await apiRequest<{readIds:string[]}>('/api/inbox',{method:'POST',body:JSON.stringify({ids})});
        setReadOverrides(current => [...new Set([...current, ...result.readIds])]);
        void refreshInbox();
      } else {
        try {localStorage.setItem(storageKey,JSON.stringify(next.slice(-500)));} catch { /* current session still works */ }
        setReadOverrides(next);
      }
      setError('');
    } catch(e) {setError(e instanceof Error ? e.message : 'Unable to mark as read.');}
    finally {setBusy(false);}
  },[data,storageKey,refreshInbox]);
  const unread=(data?.items ?? []).filter(i=>!data?.readIds.includes(i.id));
  const items=unreadOnly ? unread : data?.items ?? [];
  return <>
    <button type="button" onClick={()=>setOpen(true)} title="Inbox" aria-label={'Inbox' + (unread.length ? ', '+unread.length+' unread' : '')} className="cadence-btn-secondary relative p-2 min-w-9" >
      <svg aria-hidden="true" className="size-4" viewBox="0 0 20 20" fill="none"><path d="M16 8a6 6 0 0 0-12 0c0 5-2 5-2 6h16c0-1-2-1-2-6ZM8 16a2 2 0 0 0 4 0" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></svg>
      {unread.length>0 ? <span className="text-[10px] font-semibold rounded-full px-1.5 min-w-5" style={{background:'var(--accent-fill)',color:'var(--accent-on-fill)'}}>{unread.length}</span>:null}
    </button>
    <ModalDialog open={open} onClose={()=>setOpen(false)} title="Inbox" description="Assignments, review and QA decisions, blockers, and deadline extensions that need your attention.">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="text-xs flex gap-2 items-center"><input type="checkbox" checked={unreadOnly} onChange={e=>setUnreadOnly(e.target.checked)}/> Unread only</label>
          <button type="button" className="cadence-btn-secondary text-xs" disabled={busy || !unread.length} onClick={()=>void markRead(unread.map(i=>i.id))}>Mark all as read</button>
        </div>
        {error || resourceError?<p role="alert" className="text-xs p-3 rounded" style={{background:'var(--status-danger-bg)',color:'var(--status-danger-text)'}}>{error || resourceError}</p>:null}
        {!data && !error && !resourceError?<p role="status" className="text-sm">Loading inbox…</p>:null}
        {data && !items.length?<p className="py-8 text-center text-sm" style={{color:'var(--ink-secondary)'}}>You are caught up.</p>:null}
        <ul className="divide-y divide-(--border-default)">
          {items.map(i=>{
            const isUnread=!data?.readIds.includes(i.id);
            return <li key={i.id} className="py-3 flex items-start gap-3">
              <span aria-label={isUnread?'Unread':'Read'} className="size-2 rounded-full mt-1.5 shrink-0" style={{background:isUnread?'var(--accent-fill)':'var(--border-default)'}}/>
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-[11px] font-medium" style={{color:i.severity==='urgent'?'var(--status-danger-text)':'var(--ink-muted)'}}>{labels[i.category]} · {formatRelativeTime(i.createdAt)}</p>
                <button className="text-left font-medium text-sm hover:underline" type="button" onClick={()=>{void markRead([i.id]);setOpen(false);openTask(i.taskId,{focusSection:i.focusSection ?? null});}}>{i.title}</button>
                <p className="text-xs" style={{color:'var(--ink-secondary)'}}>{i.detail}</p>
              </div>
              {isUnread?<button type="button" aria-label={'Mark '+i.title+' as read'} onClick={()=>void markRead([i.id])} disabled={busy} className="text-xs underline shrink-0" style={{color:'var(--accent-text)'}}>Mark read</button>:null}
            </li>;
          })}
        </ul>
        <p className="text-[11px]" style={{color:'var(--ink-muted)'}}>Updates while Cadence is open. {data?.readState==='browser'?'Demo read state is local to this browser.':'Read state follows your account.'} No messages are sent outside Cadence.</p>
      </div>
    </ModalDialog>
  </>;
}
