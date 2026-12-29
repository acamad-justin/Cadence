'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiClientError, apiRequest } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';
import { createSupabaseBrowserClient } from '@/lib/supabase/client';
import type { CanvasSnapshot, CanvasComment, CanvasElement } from '@/domain/canvas';
import { type CanvasDraft, canvasDraftGeneration, getCanvasDraft, keepCanvasDraft } from './canvas-drafts';

type Model = { snapshot: CanvasSnapshot; remoteEpoch: number; baseRevision: number; draft: CanvasDraft; dirty: boolean; saving: boolean; conflict: boolean; error: string | null };
const fromSnapshot = (s: CanvasSnapshot): CanvasDraft => ({title:s.board.title,elements:s.board.elements});
const equal = (a: CanvasDraft,b: CanvasDraft) => JSON.stringify(a) === JSON.stringify(b);

export function useCanvasDocument(boardId: string) {
 const {resourceScope,session,resourceCache} = useSession();
 const key=resourceScope + ':' + boardId;
 const generation=useRef(canvasDraftGeneration());
 const [model,setModel] = useState<Model|null>(null);
 const [loadError,setLoadError]=useState<string|null>(null);
 const current=useRef<Model|null>(null);
 const mounted=useRef(false);
 const alive=()=>canvasDraftGeneration()===generation.current;
 const url='/api/canvas/'+boardId;

 const publish = useCallback((next:Model) => {
   if (!mounted.current || canvasDraftGeneration()!==generation.current) return;
   current.current=next;
   keepCanvasDraft(key,(next.dirty||next.saving)?{revision:next.baseRevision,draft:next.draft}:null,generation.current);
   if(mounted.current)setModel(next);
 },[key]);

 const read = useCallback(async (initial=false) => {
   if (!resourceScope) return;
   try {
     const snapshot=await apiRequest<CanvasSnapshot>(url,undefined,resourceScope);
     if(!mounted.current || canvasDraftGeneration()!==generation.current)return;
     const previous=current.current;
     if(previous && (previous.dirty || previous.saving || previous.snapshot.board.revision>snapshot.board.revision))return;
     if(initial && !previous) {
       const pending=getCanvasDraft(key);
       const draft=pending?.draft??fromSnapshot(snapshot);
       const dirty=!equal(draft,fromSnapshot(snapshot));
       publish({snapshot,remoteEpoch:0,baseRevision:dirty && pending?pending.revision:snapshot.board.revision,draft,dirty,saving:false,
         conflict:Boolean(dirty && pending && pending.revision!==snapshot.board.revision), error:null});
     } else publish({snapshot,remoteEpoch:(previous?.remoteEpoch??0)+(previous && previous.snapshot.board.revision!==snapshot.board.revision?1:0),baseRevision:snapshot.board.revision,draft:fromSnapshot(snapshot),dirty:false,saving:false,conflict:false,error:null});
     setLoadError(null);
   } catch(e) {
     if(!mounted.current || canvasDraftGeneration()!==generation.current)return;
     if(e instanceof ApiClientError && [401,403,404].includes(e.status)) { current.current=null; setModel(null); }
     if(e instanceof ApiClientError && (e.status===401 || e.code==='SESSION_CHANGED')) window.dispatchEvent(new Event('cadence:session-invalid'));
     setLoadError(e instanceof Error?e.message:'Unable to open canvas.');
   }
 },[key,publish,resourceScope,url]);

 useEffect(()=>{
   mounted.current=true; void Promise.resolve().then(()=>read(true));
   const refresh=()=>{if(document.visibilityState==='visible' && !current.current?.dirty && !current.current?.saving)void read();};
   const timer=window.setInterval(refresh,15_000);
   document.addEventListener('visibilitychange',refresh);
   window.addEventListener('focus',refresh);
   return()=>{mounted.current=false;window.clearInterval(timer);document.removeEventListener('visibilitychange',refresh);window.removeEventListener('focus',refresh);};
 },[read]);

 const real= session?.mode==='supabase';
 useEffect(()=>{
   if(!real || !resourceScope)return;
   const client=createSupabaseBrowserClient(); let timer:number|undefined;
   const changed=()=>{window.clearTimeout(timer);timer=window.setTimeout(()=>{if(document.visibilityState==='visible'&&!current.current?.dirty&&!current.current?.saving)void read();},400);};
   const channel=client.channel('canvas-'+boardId)
     .on('postgres_changes',{event:'UPDATE',schema:'public',table:'canvas_boards',filter:'id=eq.'+boardId},changed)
     .on('postgres_changes',{event:'INSERT',schema:'public',table:'canvas_comments',filter:'board_id=eq.'+boardId},changed).subscribe();
   return()=>{window.clearTimeout(timer);void client.removeChannel(channel);};
 },[boardId,real,read,resourceScope]);

 const update=useCallback((change:(draft:CanvasDraft)=>CanvasDraft)=>{
   const old=current.current;
   if(!old?.snapshot.canEdit)return;
   const draft=change(old.draft);
   if(equal(draft,old.draft))return;
   publish({...old,draft,dirty:!equal(draft,fromSnapshot(old.snapshot)),error:old.conflict?old.error:null});
 },[publish]);

 const save=useCallback(async()=>{
   const before=current.current;
   if(!before?.dirty || before.saving || before.conflict || !before.snapshot.canEdit || !resourceScope)return;
   publish({...before,saving:true,error:null});
   try{
     const snapshot=await apiRequest<CanvasSnapshot>(url,{method:'PATCH',body:JSON.stringify({...before.draft,revision:before.baseRevision})},resourceScope);
     const latest=current.current;
     if(!latest || canvasDraftGeneration()!==generation.current)return;
     const dirty=!equal(latest.draft,fromSnapshot(snapshot));
     publish({snapshot,remoteEpoch:latest.remoteEpoch,baseRevision:snapshot.board.revision,draft:dirty?latest.draft:fromSnapshot(snapshot),dirty,saving:false,conflict:false,error:null});
     resourceCache.invalidate(path=>path==='/api/canvas'||path.startsWith('/api/canvas/task/'));
   }catch(e){
     const latest=current.current;
     if(!latest || canvasDraftGeneration()!==generation.current)return;
     const conflict=e instanceof ApiClientError && e.code==='CANVAS_CONFLICT';
     const denied=e instanceof ApiClientError && [401,403,404].includes(e.status);
     publish({...latest,saving:false,conflict, snapshot:denied?{...latest.snapshot,canEdit:false}:latest.snapshot,error:e instanceof Error?e.message:'Unable to save.'});
     if(e instanceof ApiClientError && (e.status===401||e.code==='SESSION_CHANGED'))window.dispatchEvent(new Event('cadence:session-invalid'));
   }
 },[publish,resourceCache,resourceScope,url]);

 useEffect(()=>{
   if(!model?.dirty || model.saving||model.error||model.conflict||!model.snapshot.canEdit||!model.draft.title.trim())return;
   const timer=window.setTimeout(()=>void save(),900);
   return()=>window.clearTimeout(timer);
 },[model,save]);
 useEffect(()=>{
   if(!model?.dirty)return;
   const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};
   window.addEventListener('beforeunload',warn);
   return()=>window.removeEventListener('beforeunload',warn);
 },[model?.dirty]);

 const reload=useCallback(async()=>{
   if(!resourceScope)return;
   try{
     const snapshot=await apiRequest<CanvasSnapshot>(url,undefined,resourceScope);
     if(!mounted.current || canvasDraftGeneration()!==generation.current)return;
     publish({snapshot,remoteEpoch:(current.current?.remoteEpoch??0)+1,baseRevision:snapshot.board.revision,draft:fromSnapshot(snapshot),dirty:false,saving:false,conflict:false,error:null});
     setLoadError(null);
   }catch(e){setLoadError(e instanceof Error?e.message:'Unable to reload.');}
 },[publish,resourceScope,url]);

 const comment=useCallback(async(body:string,elementId:string|null)=>{
   if(!resourceScope)throw new Error('Sign in first.');
   const added=await apiRequest<CanvasComment>(url+'/comments',{method:'POST',body:JSON.stringify({body,elementId})},resourceScope);
   const value=current.current;
   if(value && canvasDraftGeneration()===generation.current && !value.snapshot.comments.some(c=>c.id===added.id))
     publish({...value,snapshot:{...value.snapshot,comments:[...value.snapshot.comments,added]}});
 },[publish,resourceScope,url]);

 const exportDraft=()=>{
   const value=current.current;
   if(!value || !alive())return;
   const blob=new Blob([JSON.stringify(value.draft,null,2)],{type:'application/json'});
   const link=document.createElement('a');link.href=URL.createObjectURL(blob);link.download='cadence-canvas-draft.json';link.click();URL.revokeObjectURL(link.href);
 };
 const makeCopy=async()=>{
   const value=current.current;
   if(!resourceScope||!value)throw new Error('Canvas unavailable.');
   const name=value.draft.title.slice(0,92)+' (copy)';
   const created=await apiRequest<CanvasSnapshot>('/api/canvas',{method:'POST',body:JSON.stringify({title:name})},resourceScope);
   const saved=await apiRequest<CanvasSnapshot>('/api/canvas/'+created.board.id,{method:'PATCH',body:JSON.stringify({title:name,elements:value.draft.elements,revision:created.board.revision})},resourceScope);
   if(current.current===value)publish({...value,draft:fromSnapshot(value.snapshot),dirty:false,conflict:false,error:null});
   resourceCache.invalidate(path=>path==='/api/canvas');
   return saved.board.id;
 };
 const replaceElements=(elements:CanvasElement[])=>update(draft=>({...draft,elements}));
 return {model,loadError,read,update,save,reload,comment,exportDraft,makeCopy,replaceElements};
}
