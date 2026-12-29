import { z } from 'zod';

export const CANVAS_COLORS = ['paper','mint','sand','rose','blue','slate'] as const;
export const CANVAS_KINDS = ['note','text','rectangle','ellipse','frame','connector'] as const;
export const canvasElementSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(CANVAS_KINDS),
  x: z.number().finite().min(-100000).max(100000),
  y: z.number().finite().min(-100000).max(100000),
  width: z.number().finite().min(16).max(4000),
  height: z.number().finite().min(16).max(4000),
  text: z.string().max(2000),
  color: z.enum(CANVAS_COLORS),
  from: z.string().uuid().optional(),
  to: z.string().uuid().optional(),
}).strict();
export type CanvasElement = z.infer<typeof canvasElementSchema>;
export type CanvasKind = CanvasElement['kind'];
export type CanvasColor = CanvasElement['color'];

export const canvasElementsSchema = z.array(canvasElementSchema).max(300).superRefine((elements, ctx) => {
  const ids = new Map(elements.map(element => [element.id, element]));
  if (ids.size !== elements.length) ctx.addIssue({ code: 'custom', message: 'Each object must have a unique ID.' });
  for (const element of elements) {
    if (element.kind === 'connector') {
      if (!element.from || !element.to || element.from === element.to || !ids.has(element.from) || !ids.has(element.to) ||
        ids.get(element.from)?.kind === 'connector' || ids.get(element.to)?.kind === 'connector') {
        ctx.addIssue({ code: 'custom', message: 'Connectors must link two different existing objects.' });
      }
    } else if (element.from || element.to) {
      ctx.addIssue({ code: 'custom', message: 'Only connectors may have endpoints.' });
    }
  }
  if (new TextEncoder().encode(JSON.stringify(elements)).length > 480_000) ctx.addIssue({ code: 'custom', message: 'This board has reached its storage limit.' });
});
export const canvasTitleSchema = z.string().trim().min(1).max(100);
export const createCanvasSchema = z.object({ title: canvasTitleSchema });
export const saveCanvasSchema = z.object({ title: canvasTitleSchema, revision: z.number().int().min(1).max(2147483646), elements: canvasElementsSchema });
export const canvasCommentSchema = z.object({ body: z.string().trim().min(1).max(2000), elementId: z.string().uuid().nullable().optional() });
export type CanvasSaveInput = z.infer<typeof saveCanvasSchema>;
export type CanvasCommentInput = z.infer<typeof canvasCommentSchema>;

export interface CanvasSummary {
  id: string; workspaceId: string; taskId: string | null; title: string; revision: number;
  createdAt: string; updatedAt: string; updatedByName: string; elementCount: number;
}
export interface CanvasBoard extends CanvasSummary { elements: CanvasElement[] }
export interface CanvasComment { id: string; boardId: string; elementId: string | null; authorName: string; body: string; createdAt: string }
export interface CanvasSnapshot { board: CanvasBoard; comments: CanvasComment[]; canEdit: boolean }
export interface TaskCanvasState { task: { id: string; key: string; title: string; projectId: string }; board: CanvasSummary | null; canCreate: boolean }

export function removeCanvasElement(elements: CanvasElement[], id: string) {
  return elements.filter(element => element.id !== id && element.from !== id && element.to !== id);
}
export function commitCanvasNumber(raw: string, current: number, min: number, max: number) {
  if (!raw.trim()) return current;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : current;
}
export function elementCenter(element: CanvasElement) { return { x: element.x + element.width / 2, y: element.y + element.height / 2 }; }
export function canvasBounds(elements: CanvasElement[]) {
  const objects = elements.filter(e => e.kind !== 'connector');
  if (!objects.length) return { x: -100, y: -100, width: 200, height: 200 };
  const x = Math.min(...objects.map(e => e.x)); const y = Math.min(...objects.map(e => e.y));
  return { x, y, width: Math.max(...objects.map(e => e.x + e.width)) - x, height: Math.max(...objects.map(e => e.y + e.height)) - y };
}
