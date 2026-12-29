'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMemo, useRef, useState, type PointerEvent, type KeyboardEvent, type FormEvent } from 'react';
import { CANVAS_COLORS, canvasBounds, elementCenter, removeCanvasElement, type CanvasElement, type CanvasKind, type CanvasColor } from '@/domain/canvas';
import { useCanvasDocument } from './useCanvasDocument';
import { CanvasNumberField } from './CanvasNumberField';
import { ErrorState, LoadingState } from '@/components/ui/StateViews';
import { formatRelativeTime } from '@/lib/api-client';
import { useSession } from '@/components/shell/SessionProvider';

type Point={x:number;y:number};
type View=Point & {zoom:number};
type Drag={type:'pan';origin:Point;view:View}|{type:'move'|'resize';origin:Point;element:CanvasElement};
const LABELS:Record<CanvasKind,string>={note:'Sticky note',text:'Text',rectangle:'Rectangle',ellipse:'Ellipse',frame:'Frame',connector:'Connector'};
const PALETTE:Record<CanvasColor,string>={paper:'Paper',mint:'Mint',sand:'Sand',rose:'Rose',blue:'Blue',slate:'Slate'};
const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
const kinds=['note','text','rectangle','ellipse','frame'] as const;

function Glyph({kind}:{kind:string}) {
 const paths:Record<string,React.ReactNode>={
  select:<path d="m4 2 10 7-5 1.5L7.5 15 4 2Z"/>,
  pan:<path d="M5 8V4a1 1 0 0 1 2 0v3-4a1 1 0 0 1 2 0v4-3a1 1 0 0 1 2 0v4-2a1 1 0 0 1 2 0v4c0 3-2 5-5 5H7c-2 0-3-1-4-3L2 9a1 1 0 0 1 2-1l1 1Z"/>,
  note:<path d="M3 2.5h10v8L10 14H3V2.5ZM10 14v-3.5h3"/>,
  text:<path d="M3 4h10M8 4v10M5.5 14h5"/>,rectangle:<rect x="2.5" y="3" width="11" height="10" rx="1"/>,
  ellipse:<ellipse cx="8" cy="8" rx="6" ry="5"/>,frame:<path d="M5 2v12M11 2v12M2 5h12M2 11h12"/>,
  connector:<path d="M2 13 13 3M8 3h5v5"/>,undo:<path d="m6 4-4 4 4 4M2 8h7a4 4 0 0 1 4 4"/>,redo:<path d="m10 4 4 4-4 4M14 8H7a4 4 0 0 0-4 4"/>
 };
 return <svg width="17" height="17" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[kind]}</svg>;
}
function Tool({kind,label,pressed,disabled,onClick}:{kind:string;label:string;pressed?:boolean;disabled?:boolean;onClick:()=>void}) {
 return <button type="button" className="canvas-tool" aria-label={label} title={label} aria-pressed={pressed} disabled={disabled} onClick={onClick}><Glyph kind={kind}/><span className="canvas-tool-label">{label}</span></button>;
}
function ObjectGraphic({element:e}:{element:CanvasElement}) {
 const {kind,width:w,height:h,text,color}=e, fill='var(--canvas-'+color+')';
 return <>
 {kind==='ellipse'?<ellipse cx={w/2} cy={h/2} rx={w/2} ry={h/2} fill={fill} stroke="var(--canvas-object-border)"/>:
 kind==='frame'?<rect width={w} height={h} fill="transparent" stroke="var(--canvas-frame-border)" strokeDasharray="6 4"/>:
 kind==='text'?<rect width={w} height={h} fill="transparent"/>:<rect width={w} height={h} rx="3" fill={fill} stroke="var(--canvas-object-border)"/>}
 {kind==='frame'?<text x="0" y="-8" className="canvas-frame-label">{text||'Frame'}</text>:
 <foreignObject x={8} y={8} width={Math.max(0,w-16)} height={Math.max(0,h-16)} pointerEvents="none"><div className={'canvas-object-text '+(kind==='ellipse'?'canvas-object-centered':'')} style={{color:kind==='text'||color==='paper'?'var(--ink-primary)':'#18251e',fontSize:kind==='text'?18:14}}>{text}</div></foreignObject>}
 </>;
}
export function CanvasEditor({boardId}:{boardId:string}) {
 const doc=useCanvasDocument(boardId);
 if(!doc.model)return doc.loadError?<ErrorState message={doc.loadError} onRetry={()=>void doc.read(true)}/>:<LoadingState label="Opening canvas..."/>;
 return <EditorSurface doc={doc}/>;
}

function EditorSurface({doc}:{doc:ReturnType<typeof useCanvasDocument>}) {
 const model=doc.model!, {draft,snapshot}=model, canEdit=snapshot.canEdit;
 const {openTask}=useSession();
 const router=useRouter(), viewport=useRef<SVGSVGElement>(null), drag=useRef<Drag|null>(null), moved=useRef(false);
 const [selection,setSelection]=useState<string|null>(null);
 const [view,setView]=useState<View>({x:120,y:90,zoom:1});
 const [mode,setMode]=useState<'select'|'pan'|'connect'>('select');
 const [source,setSource]=useState<string|null>(null);
 const [panel,setPanel]=useState<'properties'|'comments'>('properties');
 const [panelOpen,setPanelOpen]=useState(true);
 const [preview,setPreview]=useState<CanvasElement|null>(null);
 const [historyEpoch,setHistoryEpoch]=useState(model.remoteEpoch);
 const [pastState,setHistory]=useState<CanvasElement[][]>([]),[futureState,setFuture]=useState<CanvasElement[][]>([]);
 const history=historyEpoch===model.remoteEpoch?pastState:[],future=historyEpoch===model.remoteEpoch?futureState:[];
 const [comment,setComment]=useState(''),[anchor,setAnchor]=useState(false),[commentError,setCommentError]=useState(''),[posting,setPosting]=useState(false);
 const [copyBusy,setCopyBusy]=useState(false),[copyError,setCopyError]=useState(''),[renaming,setRenaming]=useState(false);
 const selected=draft.elements.find(e=>e.id===selection);
 const peers=selected&&selected.kind!=='connector'?draft.elements.filter(e=>e.kind!=='connector'&&(e.kind==='frame')===(selected.kind==='frame')):[];
 const peerIndex=peers.findIndex(e=>e.id===selection);
 const all=useMemo(()=>draft.elements.map(e=>preview?.id===e.id?preview:e),[draft.elements,preview]);
 const map=useMemo(()=>new Map(all.map(e=>[e.id,e])),[all]);
 const bounds=useMemo(()=>canvasBounds(all),[all]);
 function commit(elements:CanvasElement[]) {
   if(!canEdit||JSON.stringify(elements)===JSON.stringify(draft.elements))return;
   setHistoryEpoch(model.remoteEpoch);setHistory(historyEpoch===model.remoteEpoch?[...history.slice(-39),draft.elements]:[draft.elements]);setFuture([]);doc.replaceElements(elements);
 }
 function undo(){const v=history.at(-1);if(v&&canEdit){setFuture(f=>[draft.elements,...f].slice(0,40));setHistory(h=>h.slice(0,-1));doc.replaceElements(v);}}
 function redo(){const v=future[0];if(v&&canEdit){setHistory(h=>[...h.slice(-39),draft.elements]);setFuture(f=>f.slice(1));doc.replaceElements(v);}}
 function select(id:string|null){setSelection(id);if(id){setPanelOpen(true);setPanel('properties');}}
 function center(){const r=viewport.current?.getBoundingClientRect();return {x:((r?.width??600)/2-view.x)/view.zoom,y:((r?.height??400)/2-view.y)/view.zoom};}
 function add(kind:typeof kinds[number]){
   if(!canEdit||draft.elements.length>=300)return;
   const p=center(), sizes={note:[180,132],text:[240,75],rectangle:[190,100],ellipse:[160,105],frame:[390,260]} as const;
   const [width,height]=sizes[kind], id=crypto.randomUUID(), offset=(draft.elements.length%5)*18;
   commit([...draft.elements,{id,kind,x:clamp(Math.round(p.x-width/2+offset),-100000,100000),y:clamp(Math.round(p.y-height/2+offset),-100000,100000),width,height,text:kind==='frame'?'Frame':kind==='note'?'Write an idea':kind==='text'?'Text':'',color:kind==='note'?'sand':'paper'}]);setMode('select');setSource(null);select(id);
 }
 function patch(values:Partial<CanvasElement>){if(selected)commit(draft.elements.map(e=>e.id===selected.id?{...e,...values}:e));}
 function remove(){if(selected&&canEdit){commit(removeCanvasElement(draft.elements,selected.id));select(null);setSource(null);}}
 function duplicate(){if(!selected||selected.kind==='connector'||!canEdit||draft.elements.length>=300)return;const id=crypto.randomUUID();commit([...draft.elements,{...selected,id,x:clamp(selected.x+24,-100000,100000),y:clamp(selected.y+24,-100000,100000)}]);select(id);}
 function layer(direction:number){if(!selected)return;const other=peers[peerIndex+direction];if(!other)return;const list=[...draft.elements],i=list.findIndex(e=>e.id===selected.id),n=list.findIndex(e=>e.id===other.id);[list[i],list[n]]=[list[n]!,list[i]!];commit(list);}
 function connectTo(e:CanvasElement){if(e.kind==='connector'||!canEdit)return;if(!source||source===e.id||!map.has(source)){setSource(e.id);setSelection(e.id);return;}if(draft.elements.length>=300)return;const id=crypto.randomUUID();commit([...draft.elements,{id,kind:'connector',x:0,y:0,width:16,height:16,text:'',color:'slate',from:source,to:e.id}]);setSource(null);setMode('select');select(id);}
 function pt(e:PointerEvent):Point{return{x:e.clientX,y:e.clientY};}
 function startPan(e:PointerEvent){if(e.button!==0&&e.button!==1)return;moved.current=false;drag.current={type:'pan',origin:pt(e),view};viewport.current?.setPointerCapture(e.pointerId);}
 function startObject(e:PointerEvent<SVGGElement>,o:CanvasElement){if(e.button!==0&&e.button!==1)return;e.stopPropagation();if(mode==='pan'||e.button===1){startPan(e);return;}if(mode==='connect'){connectTo(o);return;}select(o.id);if(!canEdit||o.kind==='connector')return;moved.current=false;drag.current={type:'move',origin:pt(e),element:o};viewport.current?.setPointerCapture(e.pointerId);}
 function resize(e:PointerEvent<SVGRectElement>,o:CanvasElement){if(!canEdit||e.button!==0)return;e.stopPropagation();moved.current=false;drag.current={type:'resize',origin:pt(e),element:o};viewport.current?.setPointerCapture(e.pointerId);}
 function move(e:PointerEvent<SVGSVGElement>){const d=drag.current;if(!d)return;const dx=e.clientX-d.origin.x,dy=e.clientY-d.origin.y;if(Math.abs(dx)+Math.abs(dy)>3)moved.current=true;if(d.type==='pan')setView({...d.view,x:d.view.x+dx,y:d.view.y+dy});else if(d.type==='move')setPreview({...d.element,x:clamp(Math.round(d.element.x+dx/view.zoom),-100000,100000),y:clamp(Math.round(d.element.y+dy/view.zoom),-100000,100000)});else setPreview({...d.element,width:clamp(Math.round(d.element.width+dx/view.zoom),16,4000),height:clamp(Math.round(d.element.height+dy/view.zoom),16,4000)});}
 function up(){const d=drag.current;drag.current=null;if(d?.type==='pan'&&!moved.current&&mode==='select')select(null);if(d&&d.type!=='pan'&&preview&&moved.current)commit(draft.elements.map(e=>e.id===preview.id?preview:e));setPreview(null);}
 function zoom(next:number){const r=viewport.current?.getBoundingClientRect(),p={x:(r?.width??600)/2,y:(r?.height??400)/2},z=clamp(next,.15,3);setView(v=>({zoom:z,x:p.x-(p.x-v.x)*z/v.zoom,y:p.y-(p.y-v.y)*z/v.zoom}));}
 function fit(){const r=viewport.current?.getBoundingClientRect();if(!r)return;const z=clamp(Math.min((r.width-100)/Math.max(bounds.width,1),(r.height-100)/Math.max(bounds.height,1)),.15,1.5);setView({zoom:z,x:r.width/2-(bounds.x+bounds.width/2)*z,y:r.height/2-(bounds.y+bounds.height/2)*z});}
 function focusObject(id:string){const e=map.get(id);if(!e)return;select(id);if(e.kind==='connector')return;const r=viewport.current?.getBoundingClientRect();if(!r)return;const p=elementCenter(e);setView(v=>({...v,x:r.width/2-p.x*v.zoom,y:r.height/2-p.y*v.zoom}));}
 function keys(e:KeyboardEvent<HTMLDivElement>){if(e.target instanceof HTMLInputElement||e.target instanceof HTMLTextAreaElement||e.target instanceof HTMLSelectElement)return;if(e.key==='Escape'){setMode('select');setSource(null);select(null);return;}if(!canEdit)return;if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();if(e.shiftKey)redo();else undo();return;}if((e.key==='Delete'||e.key==='Backspace')&&selected){e.preventDefault();remove();return;}if(selected&&selected.kind!=='connector'&&['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const n=e.shiftKey?10:1;patch({x:clamp(selected.x+(e.key==='ArrowRight'?n:e.key==='ArrowLeft'?-n:0),-100000,100000),y:clamp(selected.y+(e.key==='ArrowDown'?n:e.key==='ArrowUp'?-n:0),-100000,100000)});}}
 async function post(e:FormEvent){e.preventDefault();if(!comment.trim()||posting)return;setPosting(true);setCommentError('');try{await doc.comment(comment,anchor&&selected?selected.id:null);setComment('');}catch(e){setCommentError(e instanceof Error?e.message:'Unable to post.');}finally{setPosting(false);}}
 const saveLabel=model.saving?'Saving...':model.conflict?'Version conflict':model.dirty?'Unsaved changes':'Saved · v'+snapshot.board.revision;
 function shape(e:CanvasElement){return <g key={e.id} role="button" tabIndex={0} aria-label={'Select '+(e.text.trim().slice(0,50)||LABELS[e.kind])} transform={'translate('+e.x+' '+e.y+')'} onPointerDown={event=>startObject(event,e)} onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();if(mode==='connect')connectTo(e);else select(e.id);}}} className="canvas-object"><ObjectGraphic element={e}/></g>;}
 return <div className="canvas-editor" onKeyDown={keys}>
 <header className="canvas-editor-header"><div className="min-w-0 flex-1">
  <div className="text-xs flex gap-2 text-(--ink-secondary)"><Link href="/canvas" className="hover:underline">Canvas</Link><span>/</span><span>{snapshot.board.taskId?'Task canvas':'Workspace canvas'}</span>{snapshot.board.taskId&&<button type="button" className="text-(--accent-text) underline" onClick={()=>openTask(snapshot.board.taskId!)}>Open task</button>}</div>
  {renaming&&canEdit?<input className="cadence-input mt-1 w-full max-w-96" aria-label="Canvas title" maxLength={100} value={draft.title} onChange={e=>doc.update(d=>({...d,title:e.target.value}))} onBlur={()=>setRenaming(false)} onKeyDown={e=>{if(e.key==='Enter')setRenaming(false);}} autoFocus/>:<div className="flex items-center gap-2 mt-1"><h1 className="text-xl font-semibold tracking-tight truncate">{draft.title||'Untitled canvas'}</h1>{canEdit&&<button className="canvas-rename" onClick={()=>setRenaming(true)} aria-label="Rename canvas">Rename</button>}</div>}
 </div><div className="flex flex-wrap items-center gap-2"><p className="text-xs text-(--ink-secondary)" role="status">{canEdit?saveLabel:'Read-only access'}</p>
 {canEdit&&<button className="cadence-btn-primary text-xs" disabled={!model.dirty||model.saving||model.conflict||!draft.title.trim()} onClick={()=>void doc.save()}>Save</button>}<button className="cadence-btn-secondary text-xs" aria-expanded={panelOpen} onClick={()=>setPanelOpen(v=>!v)}>{panelOpen?'Hide inspector':'Inspector'}</button></div></header>
 {(model.error||doc.loadError||model.conflict)&&<div className="canvas-warning" role="alert"><p>{model.error||doc.loadError||'This canvas has changed. Your unsaved edits have been kept.'}</p><div className="flex flex-wrap gap-2 mt-2">
 {model.conflict?<><button className="cadence-btn-secondary text-xs" disabled={copyBusy} onClick={async()=>{setCopyBusy(true);setCopyError('');try{router.push('/canvas/'+await doc.makeCopy());}catch(e){setCopyError(e instanceof Error?e.message:'Unable to save copy.');}finally{setCopyBusy(false);}}}>{copyBusy?'Saving copy...':'Save draft as new board'}</button><button className="cadence-btn-secondary text-xs" onClick={()=>{if(window.confirm('Discard the local draft and reload the latest saved version?'))void doc.reload();}}>Reload saved version</button></>:<button className="cadence-btn-secondary text-xs" onClick={()=>void (model.dirty?doc.save():doc.read())}>Retry</button>}
 {model.dirty&&<button className="cadence-btn-secondary text-xs" onClick={doc.exportDraft}>Download draft JSON</button>}</div>{copyError&&<p>{copyError}</p>}</div>}
 <div className={'canvas-editor-grid '+(!panelOpen?'canvas-editor-wide':'')}>
 <section className="canvas-stage" aria-label="Canvas editor">
  <div className="canvas-toolbar" role="toolbar" aria-label="Drawing tools">
   <Tool kind="select" label="Select" pressed={mode==='select'} onClick={()=>{setMode('select');setSource(null);}}/><Tool kind="pan" label="Pan" pressed={mode==='pan'} onClick={()=>{setMode('pan');setSource(null);}}/><span className="canvas-divider"/>
   {kinds.map(kind=><Tool key={kind} kind={kind} label={LABELS[kind]} disabled={!canEdit||draft.elements.length>=300} onClick={()=>add(kind)}/>)}
   <Tool kind="connector" label="Connect" pressed={mode==='connect'} disabled={!canEdit||draft.elements.filter(e=>e.kind!=='connector').length<2||draft.elements.length>=300} onClick={()=>{setMode('connect');setSource(selected&&selected.kind!=='connector'?selected.id:null);}}/><span className="canvas-divider"/>
   <Tool kind="undo" label="Undo" disabled={!canEdit||!history.length} onClick={undo}/><Tool kind="redo" label="Redo" disabled={!canEdit||!future.length} onClick={redo}/>
  </div>
  <div className="canvas-viewport-shell">
   <svg ref={viewport} className={'canvas-viewport '+(mode==='pan'?'canvas-pan':mode==='connect'?'canvas-connect':'')} role="group" aria-label="Drawing area" tabIndex={0} onPointerDown={startPan} onPointerMove={move} onPointerUp={up} onPointerCancel={()=>{drag.current=null;setPreview(null);}}>
    <defs><marker id="canvas-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0 0 L8 4 L0 8 Z" fill="var(--canvas-line)"/></marker></defs>
    <g transform={'translate('+view.x+' '+view.y+') scale('+view.zoom+')'}>
     {all.filter(e=>e.kind==='frame').map(shape)}
     {all.filter(e=>e.kind==='connector').map(e=>{const a=map.get(e.from??''),b=map.get(e.to??'');if(!a||!b)return null;const p=elementCenter(a),q=elementCenter(b),dx=q.x-p.x,dy=q.y-p.y,af=Math.max(Math.abs(dx)/(a.width/2),Math.abs(dy)/(a.height/2),1),bf=Math.max(Math.abs(dx)/(b.width/2),Math.abs(dy)/(b.height/2),1);const x1=p.x+dx/af,y1=p.y+dy/af,x2=q.x-dx/bf,y2=q.y-dy/bf;return <g key={e.id} role="button" tabIndex={0} aria-label="Select connector" onPointerDown={ev=>startObject(ev,e)} onKeyDown={ev=>{if(ev.key==='Enter'||ev.key===' '){ev.preventDefault();select(e.id);}}}><line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth="15"/><line x1={x1} y1={y1} x2={x2} y2={y2} stroke={selection===e.id?'var(--accent-fill)':'var(--canvas-line)'} strokeWidth="2" markerEnd="url(#canvas-arrow)" pointerEvents="none"/></g>;})}
     {all.filter(e=>e.kind!=='connector'&&e.kind!=='frame').map(shape)}
     {selection&&map.get(selection)&&map.get(selection)?.kind!=='connector'&&(()=>{const s=map.get(selection)!;return <g transform={'translate('+s.x+' '+s.y+')'} aria-hidden="true"><rect x="-2" y="-2" width={s.width+4} height={s.height+4} fill="none" stroke="var(--accent-ring)" strokeWidth={1.6/view.zoom} pointerEvents="none"/>{canEdit&&<rect x={s.width-5/view.zoom} y={s.height-5/view.zoom} width={12/view.zoom} height={12/view.zoom} fill="var(--accent-fill)" stroke="var(--bg-surface)" className="canvas-resize-handle" onPointerDown={ev=>resize(ev,s)}/>}</g>})()}
    </g>
   </svg>
   {!draft.elements.length&&<div className="canvas-empty" aria-hidden="true"><span className="canvas-empty-icon"><Glyph kind="note"/></span><p>{canEdit?'Start with a sticky note or a frame':'This canvas is empty'}</p><span>{canEdit?'Use the toolbar to place your first object.':'Objects appear when a teammate adds them.'}</span></div>}
   {mode==='connect'&&<div className="canvas-hint" role="status">{source?'Select a second object to connect.':'Select the first object.'} <button className="underline" onClick={()=>{setMode('select');setSource(null);}}>Cancel</button></div>}
   <div className="canvas-minimap" aria-label="Canvas overview"><svg viewBox={(bounds.x-24)+' '+(bounds.y-24)+' '+(bounds.width+48)+' '+(bounds.height+48)} width="112" height="72" aria-hidden="true">{all.filter(e=>e.kind!=='connector').map(e=><rect key={e.id} x={e.x} y={e.y} width={e.width} height={e.height} fill={e.kind==='frame'?'none':'var(--canvas-'+e.color+')'} stroke="var(--canvas-line)" strokeWidth={Math.max(bounds.width,bounds.height)/150}/>)}</svg></div>
  </div>
  <footer className="canvas-footer"><p className="text-xs text-(--ink-secondary)">{draft.elements.length} / 300 objects · Drag to pan · Select an object to edit</p><div className="flex gap-1 items-center"><button className="canvas-tool" aria-label="Zoom out" disabled={view.zoom<=.15} onClick={()=>zoom(view.zoom/1.2)}>−</button><span className="text-xs tabular-nums min-w-12 text-center">{Math.round(view.zoom*100)}%</span><button className="canvas-tool" aria-label="Zoom in" disabled={view.zoom>=3} onClick={()=>zoom(view.zoom*1.2)}>+</button><button className="cadence-btn-secondary text-xs" onClick={fit}>Fit</button></div></footer>
 </section>
 {panelOpen&&<aside className="canvas-inspector" aria-label="Canvas inspector">
  <div className="canvas-inspector-tabs" role="tablist"><button role="tab" aria-selected={panel==='properties'} onClick={()=>setPanel('properties')}>Properties</button><button role="tab" aria-selected={panel==='comments'} onClick={()=>setPanel('comments')}>Comments ({snapshot.comments.length})</button></div>
  {panel==='properties'?<div className="canvas-inspector-body">
   {selected?<><h2 className="text-sm font-semibold">{LABELS[selected.kind]}</h2>
   {selected.kind!=='connector'?<><label className="canvas-field">Text<textarea className="cadence-input w-full" value={selected.text} onChange={e=>patch({text:e.target.value})} disabled={!canEdit} rows={4} maxLength={2000}/></label>
   <fieldset className="canvas-field"><legend>Color</legend><div className="flex gap-2 flex-wrap">{CANVAS_COLORS.map(color=><button key={color} className="canvas-color" type="button" aria-label={PALETTE[color]} title={PALETTE[color]} aria-pressed={selected.color===color} style={{background:'var(--canvas-'+color+')'}} disabled={!canEdit} onClick={()=>patch({color})}/>)}</div></fieldset>
   <div className="grid grid-cols-2 gap-2">{(['x','y','width','height'] as const).map(name=><CanvasNumberField key={selected.id+':'+name} label={name==='x'?'X':name==='y'?'Y':name==='width'?'Width':'Height'} disabled={!canEdit} value={selected[name]} min={name==='x'||name==='y'?-100000:16} max={name==='x'||name==='y'?100000:4000} onCommit={value=>patch({[name]:value})}/> )}</div></>:<p className="text-xs text-(--ink-secondary)">The connector follows its linked objects.</p>}
   {canEdit&&<div className="grid grid-cols-2 gap-2 border-t border-(--border-default) pt-3"><button className="cadence-btn-secondary text-xs" disabled={selected.kind==='connector'||draft.elements.length>=300} onClick={duplicate}>Duplicate</button><button className="cadence-btn-secondary text-xs" onClick={remove}>Remove</button><button className="cadence-btn-secondary text-xs" disabled={selected.kind==='connector'||peerIndex<=0} onClick={()=>layer(-1)}>Move back</button><button className="cadence-btn-secondary text-xs" disabled={selected.kind==='connector'||peerIndex===peers.length-1} onClick={()=>layer(1)}>Bring forward</button></div>}</>:<p className="text-sm text-(--ink-secondary)">Select an object to edit its properties.</p>}
   <details open className="canvas-layer-list"><summary className="text-sm font-semibold cursor-pointer">Objects ({draft.elements.length})</summary><ul className="mt-2 space-y-1">{[...draft.elements].reverse().map(e=><li key={e.id}><button className="canvas-layer-row" aria-pressed={e.id===selection} onClick={()=>focusObject(e.id)}><Glyph kind={e.kind}/><span className="truncate">{e.text.trim()||LABELS[e.kind]}</span></button></li>)}</ul></details>
  </div>:<div className="canvas-inspector-body"><h2 className="font-semibold text-sm">Discussion</h2>
  {!snapshot.comments.length?<p className="text-xs text-(--ink-secondary)">No comments yet.</p>:<ul className="space-y-3">{snapshot.comments.map(c=><li key={c.id} className="border-b border-(--border-default) pb-3"><p className="text-xs font-medium">{c.authorName} <span className="font-normal text-(--ink-secondary)">· {formatRelativeTime(c.createdAt)}</span></p>{c.elementId&&<button className="text-xs underline text-(--accent-text)" disabled={!map.has(c.elementId)} onClick={()=>focusObject(c.elementId!)}>{map.has(c.elementId)?'View annotated object':'Object removed'}</button>}<p className="text-sm whitespace-pre-wrap wrap-break-word mt-1">{c.body}</p></li>)}</ul>}
  {canEdit&&<form className="space-y-2" onSubmit={e=>void post(e)}><label className="canvas-field">Comment<textarea className="cadence-input w-full" rows={4} value={comment} onChange={e=>setComment(e.target.value)} maxLength={2000} required/></label>{selected&&<label className="text-xs flex gap-2"><input type="checkbox" checked={anchor} onChange={e=>setAnchor(e.target.checked)} disabled={!snapshot.board.elements.some(el=>el.id===selected.id)}/>Attach to selected object</label>}{commentError&&<p role="alert" className="text-xs text-(--status-danger-text)">{commentError}</p>}<button className="cadence-btn-primary text-xs w-full" type="submit" disabled={posting||!comment.trim()||(anchor&&Boolean(selected)&&!snapshot.board.elements.some(el=>el.id===selected?.id))}>{posting?'Posting...':'Post comment'}</button></form>}
  </div>}
 </aside>}
 </div></div>;
}
