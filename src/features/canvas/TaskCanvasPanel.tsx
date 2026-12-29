'use client';
import Link from 'next/link';
import {useRouter} from 'next/navigation';
import { useState } from 'react';
import { useSession } from '@/components/shell/SessionProvider';
import { useWorkspaceResource } from '@/lib/use-workspace-resource';
import { apiRequest } from '@/lib/api-client';
import type { CanvasSnapshot, TaskCanvasState } from '@/domain/canvas';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';

export function TaskCanvasPanel({taskId}:{taskId:string}) {
 const {resourceScope,resourceCache,closeTask}=useSession();
 const router=useRouter();
 const {data,loading,error,load}=useWorkspaceResource<TaskCanvasState>('/api/canvas/task/'+taskId);
 const [busy,setBusy]=useState(false); const [createError,setCreateError]=useState('');
 const create=async()=>{
  if(!resourceScope||busy)return;setBusy(true);setCreateError('');
  try{const result=await apiRequest<CanvasSnapshot>('/api/canvas/task/'+taskId,{method:'POST'},resourceScope);
    resourceCache.invalidate(path=>path==='/api/canvas'||path==='/api/canvas/task/'+taskId);
    closeTask();router.push('/canvas/'+result.board.id);
  }catch(e){setCreateError(e instanceof Error?e.message:'Unable to create canvas.');}finally{setBusy(false);}
 };
 if(loading)return <LoadingState label="Loading task canvas..." />;
 if(error)return <ErrorState message={error} onRetry={()=>void load()}/>;
 return <section className="cadence-surface p-5 space-y-3">
  <div><h3 className="font-semibold text-sm">Task canvas</h3><p className="text-xs mt-1 text-(--ink-secondary)">Brainstorm, sketch a wireframe or map a workflow directly against this task. The board opens in the full editor.</p></div>
  {data?.board?<div className="border-t border-(--border-default) pt-3"><p className="font-medium text-sm">{data.board.title}</p><p className="text-xs text-(--ink-secondary) mt-1">{data.board.elementCount} {data.board.elementCount===1?'object':'objects'} · Edited by {data.board.updatedByName}</p><Link className="cadence-btn-primary mt-3" href={'/canvas/'+data.board.id} onClick={closeTask}>Open canvas</Link></div>:
  data?.canCreate?<button className="cadence-btn-primary" disabled={busy} onClick={()=>void create()}>{busy?'Creating...':'Create task canvas'}</button>:<p className="text-xs text-(--ink-secondary)">No canvas yet. A project member or lead can create one.</p>}
  {createError&&<p role="alert" className="text-sm text-(--status-danger-text)">{createError}</p>}
 </section>;
}
