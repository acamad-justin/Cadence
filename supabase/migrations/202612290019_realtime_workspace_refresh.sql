-- Optional hosted realtime acceleration. The client retains focus/poll revalidation without it.
-- Only existing RLS-protected tables are published; no permission grants are changed.
do $$
declare
  target text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return;
  end if;
  foreach target in array array['activity_events', 'tasks', 'projects', 'workspace_members'] loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='public' and c.relname=target and c.relrowsecurity
    ) then
      raise exception 'Realtime table % is not protected by RLS', target;
    end if;
    if not exists (
      select 1 from pg_publication_tables
      where pubname='supabase_realtime' and schemaname='public' and tablename=target
    ) then
      execute format('alter publication supabase_realtime add table public.%I', target);
    end if;
  end loop;
end $$;
