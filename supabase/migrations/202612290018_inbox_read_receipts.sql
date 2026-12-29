-- Persistent inbox read state; members can manage only their own receipts.
begin;
create table if not exists public.inbox_read_receipts (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  member_id uuid not null references public.workspace_members(id) on delete cascade,
  item_key text not null check (char_length(item_key) between 1 and 240),
  read_at timestamptz not null default now(),
  primary key (workspace_id, member_id, item_key)
);
alter table public.inbox_read_receipts enable row level security;
revoke all on public.inbox_read_receipts from public, anon, authenticated;
grant select, insert, update(read_at) on public.inbox_read_receipts to authenticated;
create policy inbox_own_select on public.inbox_read_receipts for select to authenticated using (member_id = cadence_internal.current_member_id(workspace_id));
create policy inbox_own_insert on public.inbox_read_receipts for insert to authenticated with check (member_id = cadence_internal.current_member_id(workspace_id));
create policy inbox_own_update on public.inbox_read_receipts for update to authenticated using (member_id = cadence_internal.current_member_id(workspace_id)) with check (member_id = cadence_internal.current_member_id(workspace_id));
commit;
