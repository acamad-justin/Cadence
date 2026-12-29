import { describe, expect, it } from 'vitest';
import { SqliteCadenceRepository } from '@/db/sqlite-repository';
import { DEMO_IDS } from '@/db/seed-data';
import { canvasElementsSchema, commitCanvasNumber, removeCanvasElement, type CanvasElement } from '@/domain/canvas';
import { randomUUID } from 'node:crypto';

function note(id=randomUUID()):CanvasElement{return {id,kind:'note',x:0,y:0,width:180,height:120,color:'sand',text:'Idea'};}
describe('shared canvas foundation',()=>{
 it('interprets numeric geometry only at commit, preserving empty or invalid edits',()=>{
   expect(commitCanvasNumber('',180,16,4000)).toBe(180);
   expect(commitCanvasNumber('1',180,16,4000)).toBe(16);
   expect(commitCanvasNumber('125',180,16,4000)).toBe(125);
   expect(commitCanvasNumber('-120',0,-100000,100000)).toBe(-120);
   expect(commitCanvasNumber('5000',180,16,4000)).toBe(4000);
   expect(commitCanvasNumber('nope',180,16,4000)).toBe(180);
 });
 it('persists workspace boards, revisions, comments and editor attribution',async()=>{
  const repo=new SqliteCadenceRepository(':memory:',{seedIfEmpty:true});
  try{
   const admin=(await repo.getMemberById(DEMO_IDS.leadDev))!;
   const other=(await repo.listMembers()).find(m=>m.workspaceRole==='member')!;
   const created=await repo.canvas.create(admin,'Brainstorm');
   const element=note(), saved=await repo.canvas.save(other,created.board.id,{title:'Prototype',revision:1,elements:[element]});
   expect(saved.board.revision).toBe(2);expect(saved.board.updatedByName).toBe(other.displayName);expect(saved.board.elements).toEqual([element]);
   await repo.canvas.comment(admin,saved.board.id,{body:'Add a sidebar',elementId:element.id});
   const loaded=await repo.canvas.get(other,saved.board.id);expect(loaded.comments[0]?.body).toBe('Add a sidebar');
   const list=await repo.canvas.list(admin);expect(list[0]?.elementCount).toBe(1);expect(list[0]).not.toHaveProperty('elements');
  }finally{repo.close();}
 });
 it('rejects stale writes without discarding the winning revision',async()=>{
  const repo=new SqliteCadenceRepository(':memory:');
  try{const a=(await repo.getMemberById(DEMO_IDS.leadDev))!;const b=await repo.canvas.create(a,'Board');
   await repo.canvas.save(a,b.board.id,{revision:1,title:'Winner',elements:[note()]});
   await expect(repo.canvas.save(a,b.board.id,{revision:1,title:'Loser',elements:[]})).rejects.toMatchObject({status:409,code:'CANVAS_CONFLICT'});
   expect((await repo.canvas.get(a,b.board.id)).board.title).toBe('Winner');
  }finally{repo.close();}
 });
 it('isolates workspace records and prevents viewers from writing',async()=>{
  const repo=new SqliteCadenceRepository(':memory:');
  try{const a=(await repo.getMemberById(DEMO_IDS.leadDev))!, viewer=(await repo.listMembers()).find(m=>m.workspaceRole==='viewer')!, b=await repo.canvas.create(a,'Board');
   expect((await repo.canvas.get(viewer,b.board.id)).canEdit).toBe(false);
   await expect(repo.canvas.save(viewer,b.board.id,{revision:1,title:'Wrong',elements:[]})).rejects.toMatchObject({status:403});
   await expect(repo.canvas.comment(viewer,b.board.id,{body:'Wrong'})).rejects.toMatchObject({status:403});
   await expect(repo.canvas.create(viewer,'Wrong')).rejects.toMatchObject({status:403});
   await expect(repo.canvas.get({...a,workspaceId:randomUUID()},b.board.id)).rejects.toMatchObject({status:403});
  }finally{repo.close();}
 });
 it('allows one board per task and only project contributors can mutate it',async()=>{
  const repo=new SqliteCadenceRepository(':memory:');
  try{const a=(await repo.getMemberById(DEMO_IDS.leadDev))!, task=(await repo.listTasks())[0]!;
   const outsider=await repo.createMember({displayName:'Unstaffed teammate',email:'unstaffed@example.invalid',workspaceRole:'member'},a);
   const first=await repo.canvas.create(a,'Task board',task.id);const second=await repo.canvas.create(a,'Other title',task.id);
   expect(second.board.id).toBe(first.board.id);
   expect((await repo.canvas.taskState(outsider,task.id)).canCreate).toBe(false);
   expect((await repo.canvas.get(outsider,first.board.id)).canEdit).toBe(false);
   await expect(repo.canvas.save(outsider,first.board.id,{revision:1,title:'Wrong',elements:[]})).rejects.toMatchObject({status:403});
   await expect(repo.canvas.create(outsider,'Another task board',task.id)).rejects.toMatchObject({status:403});
  }finally{repo.close();}
 });
 it('validates connectors, unique IDs and the supported drawing structure',()=>{
  const a=note(),b=note(),link:CanvasElement={...note(),kind:'connector',from:a.id,to:b.id};
  expect(canvasElementsSchema.safeParse([a,b,link]).success).toBe(true);
  expect(canvasElementsSchema.safeParse([a,link]).success).toBe(false);
  expect(canvasElementsSchema.safeParse([a,a]).success).toBe(false);
  expect(removeCanvasElement([a,b,link],a.id)).toEqual([b]);
  expect(canvasElementsSchema.safeParse([{...a,x:Infinity}]).success).toBe(false);
 });
});
