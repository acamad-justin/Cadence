import type { CanvasElement } from '@/domain/canvas';
export type CanvasDraft = { title: string; elements: CanvasElement[] };
export type PendingCanvasDraft = { revision: number; draft: CanvasDraft };
const drafts = new Map<string, PendingCanvasDraft>();
let generation = 0;
export const canvasDraftGeneration = () => generation;
export const hasUnsavedCanvasDrafts = () => drafts.size > 0;
export const clearCanvasDrafts = () => { generation++; drafts.clear(); };
export const getCanvasDraft = (key: string) => drafts.get(key);
export function keepCanvasDraft(key: string, value: PendingCanvasDraft | null, expectedGeneration: number) {
  if (generation !== expectedGeneration) return;
  if (value) drafts.set(key,value); else drafts.delete(key);
}
