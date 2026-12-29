import { z } from 'zod';
import { buildInbox, type InboxPayload } from '@/domain/inbox';
import { requireAuthenticatedContext } from '@/lib/auth';
import { handleApiError, ok, readJsonBody, errorResponse } from '@/lib/http';
import { createSupabaseServerClient } from '@/lib/supabase/server';

async function itemsForActor(ctx: Awaited<ReturnType<typeof requireAuthenticatedContext>>) {
  if (ctx.actor.workspaceRole === 'viewer') return [];
  const [work, events] = await Promise.all([ctx.repo.getMyWork(ctx.actor), ctx.repo.listActivity(200)]);
  return buildInbox(work, events);
}
export async function GET() {
  try {
    const ctx = await requireAuthenticatedContext();
    const items = await itemsForActor(ctx);
    if (ctx.mode === 'demo') return ok<InboxPayload>({ items, readIds: [], readState: 'browser' });
    if (!items.length) return ok<InboxPayload>({ items, readIds: [], readState: 'server' });
    const db = await createSupabaseServerClient();
    const { data, error } = await db.from('inbox_read_receipts').select('item_key').eq('workspace_id', ctx.actor.workspaceId).eq('member_id', ctx.actor.id).in('item_key', items.map(i=>i.id));
    if (error) return errorResponse(503, 'INBOX_NOT_READY', 'Inbox read receipts are unavailable. Apply the inbox migration before using this feature.');
    return ok<InboxPayload>({ items, readIds: (data ?? []).map(r => String(r.item_key)), readState:'server' });
  } catch (error) { return handleApiError(error); }
}
export async function POST(request: Request) {
  try {
    const ctx = await requireAuthenticatedContext();
    if (ctx.mode !== 'supabase' || ctx.actor.workspaceRole === 'viewer') return errorResponse(403,'FORBIDDEN','Read state is stored in the demo browser, or by your own signed-in account.');
    const { ids } = z.object({ids:z.array(z.string().min(1).max(240)).min(1).max(100)}).parse(await readJsonBody(request));
    const current = new Set((await itemsForActor(ctx)).map(i=>i.id));
    const valid = [...new Set(ids)].filter(id=>current.has(id));
    if (!valid.length) return ok({readIds:[]});
    const db = await createSupabaseServerClient();
    const { error } = await db.from('inbox_read_receipts').upsert(valid.map(id=>({workspace_id:ctx.actor.workspaceId,member_id:ctx.actor.id,item_key:id,read_at:new Date().toISOString()})),{onConflict:'workspace_id,member_id,item_key',ignoreDuplicates:true});
    if (error) return errorResponse(503,'INBOX_NOT_READY','Unable to save read status.');
    return ok({readIds:valid});
  } catch (error) { return handleApiError(error); }
}
