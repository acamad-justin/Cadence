import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { type CanvasBoard, type CanvasComment, type CanvasCommentInput, type CanvasSaveInput, type CanvasSnapshot, type CanvasSummary, type TaskCanvasState, canvasElementsSchema, canvasTitleSchema, saveCanvasSchema, canvasCommentSchema } from '@/domain/canvas';
import type { WorkspaceMember } from '@/domain/types';
import { AppError } from './errors';

export interface CanvasStore {
  list(actor: WorkspaceMember): Promise<CanvasSummary[]>;
  get(actor: WorkspaceMember, boardId: string): Promise<CanvasSnapshot>;
  taskState(actor: WorkspaceMember, taskId: string): Promise<TaskCanvasState>;
  create(actor: WorkspaceMember, title: string, taskId?: string): Promise<CanvasSnapshot>;
  save(actor: WorkspaceMember, boardId: string, input: CanvasSaveInput): Promise<CanvasSnapshot>;
  comment(actor: WorkspaceMember, boardId: string, input: CanvasCommentInput): Promise<CanvasComment>;
}
type Row = Record<string, unknown>;
type Database = { exec(sql: string): void; prepare(sql: string): { run(...params: unknown[]): unknown; get(...params: unknown[]): Row | undefined; all(...params: unknown[]): Row[] } };
const metadataColumns = 'id,workspace_id,task_id,title,revision,created_at,updated_at,updated_by_name,element_count';

export const CANVAS_SQLITE_SCHEMA = `
CREATE TABLE IF NOT EXISTS canvas_boards (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  task_id TEXT UNIQUE REFERENCES tasks(id) ON DELETE SET NULL,
  title TEXT NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 100),
  elements TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(elements) AND json_type(elements)='array' AND json_array_length(elements)<=300 AND length(elements)<=480000),
  revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1),
  created_by TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  updated_by_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  element_count INTEGER GENERATED ALWAYS AS (json_array_length(elements)) VIRTUAL
);
CREATE INDEX IF NOT EXISTS canvas_boards_workspace_idx ON canvas_boards(workspace_id,updated_at DESC);
CREATE TABLE IF NOT EXISTS canvas_comments (
  id TEXT PRIMARY KEY,
  board_id TEXT NOT NULL REFERENCES canvas_boards(id) ON DELETE CASCADE,
  element_id TEXT,
  author_id TEXT REFERENCES workspace_members(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS canvas_comments_board_idx ON canvas_comments(board_id,created_at);
`;

function summary(row: Row): CanvasSummary {
  return { id: String(row.id), workspaceId: String(row.workspace_id), taskId: row.task_id == null ? null : String(row.task_id),
    title: String(row.title), revision: Number(row.revision), createdAt: String(row.created_at), updatedAt: String(row.updated_at),
    updatedByName: String(row.updated_by_name), elementCount: Number(row.element_count ?? 0) };
}
function board(row: Row): CanvasBoard {
  const raw = typeof row.elements === 'string' ? JSON.parse(row.elements) : row.elements;
  return { ...summary(row), elements: canvasElementsSchema.parse(raw) };
}
function mappedComment(row: Row): CanvasComment {
  return { id: String(row.id), boardId: String(row.board_id), elementId: row.element_id == null ? null : String(row.element_id),
    authorName: String(row.author_name), body: String(row.body), createdAt: String(row.created_at) };
}
function notFound(): never { throw new AppError(404, 'CANVAS_NOT_FOUND', 'Canvas not found.'); }
function denied(): never { throw new AppError(403, 'FORBIDDEN', 'You have read-only access to this canvas.'); }
function conflict(): never { throw new AppError(409, 'CANVAS_CONFLICT', 'Someone saved a newer version. Your edits are still available locally.'); }

export class SqliteCanvasStore implements CanvasStore {
  constructor(private readonly db: Database) { db.exec(CANVAS_SQLITE_SCHEMA); }

  private member(actor: WorkspaceMember) {
    const member = this.db.prepare('SELECT id, workspace_role, display_name FROM workspace_members WHERE id = ? AND workspace_id = ?').get(actor.id, actor.workspaceId);
    if (!member) denied();
    return member;
  }
  private task(actor: WorkspaceMember, taskId: string) {
    const task = this.db.prepare('SELECT id, key, title, project_id FROM tasks WHERE id=? AND workspace_id=?').get(taskId, actor.workspaceId);
    if (!task) notFound();
    return { id: String(task.id), key: String(task.key), title: String(task.title), projectId: String(task.project_id) };
  }
  private canEdit(actor: WorkspaceMember, taskId: string | null) {
    const member = this.member(actor);
    if (member.workspace_role === 'viewer') return false;
    if (!taskId || ['admin','lead'].includes(String(member.workspace_role))) return true;
    const task = this.task(actor, taskId);
    return Boolean(this.db.prepare('SELECT 1 FROM project_members WHERE project_id=? AND member_id=?').get(task.projectId, actor.id));
  }
  private row(actor: WorkspaceMember, id: string) {
    this.member(actor);
    const row = this.db.prepare('SELECT * FROM canvas_boards WHERE id=? AND workspace_id=?').get(id, actor.workspaceId);
    if (!row) notFound();
    return row;
  }
  async list(actor: WorkspaceMember) {
    this.member(actor);
    return this.db.prepare('SELECT '+metadataColumns+' FROM canvas_boards WHERE workspace_id=? ORDER BY updated_at DESC,id LIMIT 500').all(actor.workspaceId).map(summary);
  }
  async get(actor: WorkspaceMember, boardId: string) {
    const value = board(this.row(actor,boardId));
    return { board: value, canEdit: this.canEdit(actor, value.taskId), comments: this.db.prepare('SELECT * FROM canvas_comments WHERE board_id=? ORDER BY created_at DESC,id LIMIT 200').all(boardId).reverse().map(mappedComment) };
  }
  async taskState(actor: WorkspaceMember, taskId: string) {
    this.member(actor);
    const task = this.task(actor, taskId);
    const row = this.db.prepare('SELECT '+metadataColumns+' FROM canvas_boards WHERE task_id=? AND workspace_id=?').get(taskId,actor.workspaceId);
    return { task, board: row ? summary(row) : null, canCreate: this.canEdit(actor,taskId) };
  }
  async create(actor: WorkspaceMember, title: string, taskId?: string) {
    const member = this.member(actor);
    if (taskId) this.task(actor,taskId);
    if (!this.canEdit(actor,taskId ?? null)) denied();
    const now = new Date().toISOString(), id = randomUUID();
    const safeTitle = canvasTitleSchema.parse(title);
    if (taskId) {
      this.db.prepare('INSERT INTO canvas_boards(id,workspace_id,task_id,title,created_by,updated_by,updated_by_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(task_id) DO NOTHING').run(id,actor.workspaceId,taskId,safeTitle,actor.id,actor.id,member.display_name,now,now);
      const existing = this.db.prepare('SELECT id FROM canvas_boards WHERE task_id=? AND workspace_id=?').get(taskId, actor.workspaceId);
      return this.get(actor,String(existing?.id));
    }
    this.db.prepare('INSERT INTO canvas_boards(id,workspace_id,title,created_by,updated_by,updated_by_name,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)').run(id,actor.workspaceId,safeTitle,actor.id,actor.id,member.display_name,now,now);
    return this.get(actor,id);
  }
  async save(actor: WorkspaceMember, boardId: string, input: CanvasSaveInput) {
    const existing = this.row(actor,boardId);
    if (!this.canEdit(actor,existing.task_id == null ? null : String(existing.task_id))) denied();
    const content = saveCanvasSchema.parse(input), member = this.member(actor);
    const updated = this.db.prepare('UPDATE canvas_boards SET title=?, elements=?, revision=revision+1, updated_by=?,updated_by_name=?, updated_at=? WHERE id=? AND workspace_id=? AND revision=? RETURNING id').get(content.title,JSON.stringify(content.elements),actor.id,member.display_name,new Date().toISOString(),boardId,actor.workspaceId,content.revision);
    if (!updated) conflict();
    return this.get(actor,boardId);
  }
  async comment(actor: WorkspaceMember, boardId: string, input: CanvasCommentInput) {
    const existing = board(this.row(actor,boardId));
    if (!this.canEdit(actor,existing.taskId)) denied();
    const value = canvasCommentSchema.parse(input);
    if (value.elementId && !existing.elements.some(e => e.id === value.elementId)) throw new AppError(400,'INVALID_OBJECT','Selected object no longer exists.');
    const member = this.member(actor), id = randomUUID();
    this.db.prepare('INSERT INTO canvas_comments(id,board_id,element_id,author_id,author_name,body,created_at) VALUES(?,?,?,?,?,?,?)').run(id,boardId,value.elementId ?? null,actor.id,member.display_name,value.body,new Date().toISOString());
    return mappedComment(this.db.prepare('SELECT * FROM canvas_comments WHERE id=?').get(id)!);
  }
}

export class SupabaseCanvasStore implements CanvasStore {
  constructor(private readonly client: SupabaseClient) {}
  private check(error: { code?: string; message: string } | null) {
    if (!error) return;
    if (['PGRST202','PGRST205','42P01'].includes(error.code ?? '')) throw new AppError(503,'MIGRATION_REQUIRED','Apply Cadence canvas migration 020 in Supabase.');
    if (error.code === '40001') conflict();
    if (error.code === '42501') denied();
    if (error.code === 'P0002') notFound();
    if (['22023','23514'].includes(error.code ?? '')) throw new AppError(400,'VALIDATION_ERROR',error.message);
    throw new AppError(500,'CANVAS_UNAVAILABLE','Canvas storage is temporarily unavailable.');
  }
  async list(actor: WorkspaceMember) {
    const r = await this.client.from('canvas_boards').select(metadataColumns).eq('workspace_id',actor.workspaceId).order('updated_at',{ascending:false}).limit(500);
    this.check(r.error); return (r.data ?? []).map(row => summary(row as unknown as Row));
  }
  private snap(raw: unknown): CanvasSnapshot {
    const row = raw as { board: Row; comments: Row[]; can_edit: boolean };
    if (!row?.board) notFound();
    return { board: board(row.board), comments: (row.comments ?? []).map(mappedComment), canEdit: Boolean(row.can_edit) };
  }
  async get(actor: WorkspaceMember, boardId: string) {
    const r = await this.client.rpc('cadence_canvas_get',{p_board_id:boardId,p_workspace_id:actor.workspaceId});
    this.check(r.error); return this.snap(r.data);
  }
  async taskState(actor: WorkspaceMember, taskId: string) {
    const r = await this.client.rpc('cadence_canvas_task',{p_task_id:taskId,p_workspace_id:actor.workspaceId});
    this.check(r.error); const data = r.data as {task:Row;board:Row|null;can_create:boolean};
    if (!data?.task) notFound();
    return {task:{id:String(data.task.id),key:String(data.task.key),title:String(data.task.title),projectId:String(data.task.project_id)},
      board:data.board ? summary(data.board):null,canCreate:Boolean(data.can_create)};
  }
  async create(actor: WorkspaceMember, title: string, taskId?: string) {
    const r = await this.client.rpc('cadence_canvas_create',{p_workspace_id:actor.workspaceId,p_title:canvasTitleSchema.parse(title),p_task_id:taskId ?? null});
    this.check(r.error); return this.snap(r.data);
  }
  async save(actor: WorkspaceMember, boardId: string, input: CanvasSaveInput) {
    const v=saveCanvasSchema.parse(input);
    const r=await this.client.rpc('cadence_canvas_save',{p_workspace_id:actor.workspaceId,p_board_id:boardId,p_title:v.title,p_elements:v.elements,p_revision:v.revision});
    this.check(r.error); return this.snap(r.data);
  }
  async comment(actor: WorkspaceMember, boardId: string, input: CanvasCommentInput) {
    const v=canvasCommentSchema.parse(input);
    const r=await this.client.rpc('cadence_canvas_comment',{p_workspace_id:actor.workspaceId,p_board_id:boardId,p_element_id:v.elementId ?? null,p_body:v.body});
    this.check(r.error); return mappedComment(r.data as Row);
  }
}
