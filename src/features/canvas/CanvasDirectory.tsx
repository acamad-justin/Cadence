'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useState, type FormEvent } from 'react';
import { useSession } from '@/components/shell/SessionProvider';
import { apiRequest, formatRelativeTime } from '@/lib/api-client';
import { useWorkspaceResource } from '@/lib/use-workspace-resource';
import type { CanvasSnapshot, CanvasSummary } from '@/domain/canvas';
import { ModalDialog } from '@/components/ui/ModalDialog';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';

export function CanvasDirectory() {
 const router=useRouter();
 const {session,resourceScope,resourceCache}=useSession();
 const {data,loading,error,load}=useWorkspaceResource<CanvasSummary[]>('/api/canvas');
 const canCreate=Boolean(session?.actor && session.actor.workspaceRole!=='viewer');
 const [query,setQuery]=useState('');
 const [filter,setFilter]=useState<'all'|'workspace'|'task'>('all');
 const [open,setOpen]=useState(false);
 const [title,setTitle]=useState('');
 const [busy,setBusy]=useState(false);
 const [formError,setFormError]=useState('');
 const boards=useMemo(()=>(data??[]).filter(b=>(filter==='all'||(filter==='task')===Boolean(b.taskId))&&b.title.toLowerCase().includes(query.trim().toLowerCase())),[data,filter,query]);
 const create=async(e:FormEvent)=>{
   e.preventDefault(); if(!title.trim()||!resourceScope||busy)return;
   setBusy(true);setFormError('');
   try{const result=await apiRequest<CanvasSnapshot>('/api/canvas',{method:'POST',body:JSON.stringify({title})},resourceScope);
     resourceCache.invalidate(path=>path==='/api/canvas');router.push('/canvas/'+result.board.id);
   }catch(e){setFormError(e instanceof Error?e.message:'Unable to create canvas.');}finally{setBusy(false);}
 };
 if(loading)return <LoadingState label="Loading canvases..." />;
 if(error)return <ErrorState message={error} onRetry={()=>void load()}/>;
 return <div className="space-y-6">
  <header className="flex flex-wrap items-start justify-between gap-4">
    <div><h1 className="text-2xl font-semibold tracking-tight">Canvas</h1><p className="text-sm mt-1 text-(--ink-secondary)">A shared space for ideas, diagrams and design exploration.</p></div>
    {canCreate&&<button className="cadence-btn-primary" onClick={()=>{setTitle('');setFormError('');setOpen(true);}}>New canvas</button>}
  </header>
  <div className="flex flex-wrap gap-3 items-center border-b border-(--border-default) pb-4">
    <label className="flex-1 min-w-40"><span className="sr-only">Search canvases</span><input className="cadence-input w-full" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Search canvases" /></label>
    <label><span className="sr-only">Board type</span><select className="cadence-input" value={filter} onChange={e=>setFilter(e.target.value as typeof filter)}><option value="all">All canvases</option><option value="workspace">Workspace</option><option value="task">Task canvases</option></select></label>
  </div>
  {boards.length? <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
    {boards.map(board=><Link href={'/canvas/'+board.id} key={board.id} className="canvas-board-tile cadence-surface overflow-hidden hover:border-(--accent-fill) focus-visible:outline-2 focus-visible:outline-(--accent-ring)">
      <div className="canvas-tile-preview" aria-hidden="true"><span className="canvas-tile-art"><i/><i/><i/></span></div>
      <div className="p-4 min-w-0"><div className="flex gap-2 items-center justify-between mb-1"><span className="text-xs text-(--ink-secondary)">{board.taskId?'Task canvas':'Workspace canvas'}</span><span className="text-xs tabular-nums text-(--ink-muted)">{board.elementCount} {board.elementCount===1?'object':'objects'}</span></div>
      <h2 className="font-semibold text-sm break-words">{board.title}</h2><p className="text-xs text-(--ink-secondary) mt-2">Edited by {board.updatedByName} · {formatRelativeTime(board.updatedAt)}</p></div>
    </Link>)}
  </div>:<section className="cadence-surface p-10 text-center"><h2 className="font-semibold">{query?'No matching canvases':'No canvases yet'}</h2><p className="text-sm text-(--ink-secondary) mt-2">{query?'Try a different search.':canCreate?'Create a workspace canvas, or open any task and start its dedicated board.':'Boards created by your teammates appear here.'}</p>{canCreate&&!query&&filter!=='task'&&<button className="cadence-btn-primary mt-4" onClick={()=>setOpen(true)}>Create a canvas</button>}</section>}
  <ModalDialog open={open} onClose={()=>{if(!busy)setOpen(false);}} title="New workspace canvas" description="Everyone in this workspace can view it. Members can edit; viewers have read-only access.">
    <form className="space-y-4" onSubmit={e=>void create(e)}><label className="block text-sm font-medium">Canvas name<input className="cadence-input mt-1 w-full" value={title} onChange={e=>setTitle(e.target.value)} required maxLength={100} placeholder="e.g. Risse dashboard concepts"/></label>
    {formError&&<p role="alert" className="text-sm text-(--status-danger-text)">{formError}</p>}<div className="flex justify-end gap-2"><button type="button" className="cadence-btn-secondary" disabled={busy} onClick={()=>setOpen(false)}>Cancel</button><button className="cadence-btn-primary" disabled={busy||!title.trim()} type="submit">{busy?'Creating...':'Create canvas'}</button></div></form>
  </ModalDialog>
 </div>;
}
