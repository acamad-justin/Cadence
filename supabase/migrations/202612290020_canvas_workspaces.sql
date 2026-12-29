begin;

create or replace function cadence_internal.valid_canvas_elements(p_elements jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare e jsonb; k text; id text; ids text[] := array[]::text[]; shapes text[] := array[]::text[];
begin
  if p_elements is null or jsonb_typeof(p_elements) <> 'array' then return false; end if;
  if jsonb_array_length(p_elements)>300 or octet_length(p_elements::text)>500000 then return false; end if;
  for e in select value from jsonb_array_elements(p_elements) loop
    if jsonb_typeof(e)<>'object' or not (e ?& array['id','kind','x','y','width','height','text','color']) then return false; end if;
    if exists (select 1 from jsonb_object_keys(e) as j(key) where key not in ('id','kind','x','y','width','height','text','color','from','to')) then return false; end if;
    id := e->>'id';
    k := e->>'kind';
    if jsonb_typeof(e->'id')<>'string' or id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' or id=any(ids) then return false; end if;
    if k not in ('note','text','rectangle','ellipse','frame','connector') or jsonb_typeof(e->'kind') <> 'string' or jsonb_typeof(e->'color') <> 'string' or (e->>'color') not in ('paper','mint','sand','rose','blue','slate') then return false; end if;
    if jsonb_typeof(e->'text') <> 'string' or char_length(e->>'text')>2000 then return false; end if;
    if jsonb_typeof(e->'x') <> 'number' or jsonb_typeof(e->'y') <> 'number' or jsonb_typeof(e->'width') <> 'number' or jsonb_typeof(e->'height') <> 'number' then return false; end if;
    if (e->>'x')::numeric not between -100000 and 100000 or (e->>'y')::numeric not between -100000 and 100000 or (e->>'width')::numeric not between 16 and 4000 or (e->>'height')::numeric not between 16 and 4000 then return false; end if;
    ids := array_append(ids,id);
    if k<>'connector' then
      if e?'from' or e?'to' then return false; end if;
      shapes := array_append(shapes,id);
    end if;
  end loop;
  for e in select value from jsonb_array_elements(p_elements) where value->>'kind'='connector' loop
    if not (e ?& array['from','to']) or jsonb_typeof(e->'from') <> 'string' or jsonb_typeof(e->'to') <> 'string' or e->>'from'=e->>'to' or not ((e->>'from')=any(shapes)) or not ((e->>'to')=any(shapes)) then return false; end if;
  end loop;
  return true;
end $$;

create table if not exists public.canvas_boards (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  task_id uuid unique references public.tasks(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 100),
  elements jsonb not null default '[]'::jsonb check(cadence_internal.valid_canvas_elements(elements)),
  revision integer not null default 1 check(revision>=1),
  created_by uuid references public.workspace_members(id) on delete set null,
  updated_by uuid references public.workspace_members(id) on delete set null,
  updated_by_name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  element_count integer generated always as (jsonb_array_length(elements)) stored
);
create index if not exists canvas_boards_workspace_idx on public.canvas_boards(workspace_id,updated_at desc);
create table if not exists public.canvas_comments (
  id uuid primary key default gen_random_uuid(),
  board_id uuid not null references public.canvas_boards(id) on delete cascade,
  element_id uuid,
  author_id uuid references public.workspace_members(id) on delete set null,
  author_name text not null,
  body text not null check(char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists canvas_comments_board_idx on public.canvas_comments(board_id,created_at);

alter table public.canvas_boards enable row level security;
alter table public.canvas_comments enable row level security;
drop policy if exists canvas_board_read on public.canvas_boards;
create policy canvas_board_read on public.canvas_boards for select to authenticated using (cadence_internal.is_workspace_member(workspace_id));
drop policy if exists canvas_comment_read on public.canvas_comments;
create policy canvas_comment_read on public.canvas_comments for select to authenticated using (
  exists(select 1 from public.canvas_boards b where b.id=board_id and cadence_internal.is_workspace_member(b.workspace_id))
);
revoke all on public.canvas_boards, public.canvas_comments from public, anon, authenticated;
grant select on public.canvas_boards, public.canvas_comments to authenticated;

create or replace function cadence_internal.canvas_can_edit(p_workspace_id uuid,p_task_id uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.workspace_members m
    where m.workspace_id=p_workspace_id and m.auth_user_id=(select auth.uid()) and m.workspace_role<>'viewer'
      and (p_task_id is null or exists(select 1 from public.tasks t
        where t.id=p_task_id and t.workspace_id=p_workspace_id and
          (m.workspace_role in ('admin','lead') or exists(select 1 from public.project_members pm where pm.project_id=t.project_id and pm.member_id=m.id)))))
$$;

create or replace function public.cadence_canvas_get(p_workspace_id uuid,p_board_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare b public.canvas_boards; comments jsonb;
begin
  if not cadence_internal.is_workspace_member(p_workspace_id) then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  select * into b from public.canvas_boards where id=p_board_id and workspace_id=p_workspace_id;
  if not found then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  select coalesce(jsonb_agg(to_jsonb(c) order by c.created_at,c.id),'[]'::jsonb) into comments
    from (select * from public.canvas_comments where board_id=b.id order by created_at desc,id desc limit 200) c;
  return jsonb_build_object('board',to_jsonb(b),'comments',comments,'can_edit',cadence_internal.canvas_can_edit(p_workspace_id,b.task_id));
end $$;

create or replace function public.cadence_canvas_task(p_workspace_id uuid,p_task_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare task jsonb; b jsonb;
begin
  if not cadence_internal.is_workspace_member(p_workspace_id) then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  select jsonb_build_object('id',id,'key',key,'title',title,'project_id',project_id) into task from public.tasks where id=p_task_id and workspace_id=p_workspace_id;
  if not found then raise exception 'Task not found.' using errcode='P0002'; end if;
  select to_jsonb(cb)-'elements' into b from public.canvas_boards cb where cb.task_id=p_task_id and cb.workspace_id=p_workspace_id;
  return jsonb_build_object('task',task,'board',b,'can_create',cadence_internal.canvas_can_edit(p_workspace_id,p_task_id));
end $$;

create or replace function public.cadence_canvas_create(p_workspace_id uuid,p_title text,p_task_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare member public.workspace_members; new_id uuid;
begin
  if not cadence_internal.canvas_can_edit(p_workspace_id,p_task_id) then raise exception 'Read-only access.' using errcode='42501'; end if;
  select * into member from public.workspace_members where workspace_id=p_workspace_id and auth_user_id=(select auth.uid());
  if p_title is null or char_length(btrim(p_title)) not between 1 and 100 then raise exception 'Invalid title.' using errcode='22023'; end if;
  if p_task_id is null then
    insert into public.canvas_boards(workspace_id,title,created_by,updated_by,updated_by_name) values(p_workspace_id,btrim(p_title),member.id,member.id,member.display_name) returning id into new_id;
  else
    insert into public.canvas_boards(workspace_id,task_id,title,created_by,updated_by,updated_by_name)
      values(p_workspace_id,p_task_id,btrim(p_title),member.id,member.id,member.display_name)
      on conflict(task_id) do nothing returning id into new_id;
    if new_id is null then select id into new_id from public.canvas_boards where task_id=p_task_id and workspace_id=p_workspace_id; end if;
  end if;
  return public.cadence_canvas_get(p_workspace_id,new_id);
end $$;

create or replace function public.cadence_canvas_save(p_workspace_id uuid,p_board_id uuid,p_title text,p_elements jsonb,p_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare member public.workspace_members; b public.canvas_boards; updated_id uuid;
begin
  if not cadence_internal.is_workspace_member(p_workspace_id) then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  select * into b from public.canvas_boards where id=p_board_id and workspace_id=p_workspace_id;
  if not found then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  if not cadence_internal.canvas_can_edit(p_workspace_id,b.task_id) then raise exception 'Read-only access.' using errcode='42501'; end if;
  if p_title is null or char_length(btrim(p_title)) not between 1 and 100 or p_revision is null or p_revision<1 or p_revision>=2147483647 or not cadence_internal.valid_canvas_elements(p_elements) then raise exception 'Invalid board content.' using errcode='22023'; end if;
  select * into member from public.workspace_members where workspace_id=p_workspace_id and auth_user_id=(select auth.uid());
  update public.canvas_boards set title=btrim(p_title),elements=p_elements,revision=revision+1,updated_by=member.id,updated_by_name=member.display_name,updated_at=now()
    where id=p_board_id and workspace_id=p_workspace_id and revision=p_revision returning id into updated_id;
  if updated_id is null then raise exception 'Canvas has a newer saved revision.' using errcode='40001'; end if;
  return public.cadence_canvas_get(p_workspace_id,updated_id);
end $$;

create or replace function public.cadence_canvas_comment(p_workspace_id uuid,p_board_id uuid,p_element_id uuid,p_body text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare member public.workspace_members; b public.canvas_boards; c public.canvas_comments;
begin
  if not cadence_internal.is_workspace_member(p_workspace_id) then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  select * into b from public.canvas_boards where id=p_board_id and workspace_id=p_workspace_id;
  if not found then raise exception 'Canvas not found.' using errcode='P0002'; end if;
  if not cadence_internal.canvas_can_edit(p_workspace_id,b.task_id) then raise exception 'Read-only access.' using errcode='42501'; end if;
  if p_body is null or char_length(btrim(p_body)) not between 1 and 2000 then raise exception 'Invalid comment.' using errcode='22023'; end if;
  if p_element_id is not null and not exists(select 1 from jsonb_array_elements(b.elements) obj where obj->>'id'=p_element_id::text) then raise exception 'Object not found.' using errcode='22023'; end if;
  select * into member from public.workspace_members where workspace_id=p_workspace_id and auth_user_id=(select auth.uid());
  insert into public.canvas_comments(board_id,element_id,author_id,author_name,body)
    values(p_board_id,p_element_id,member.id,member.display_name,btrim(p_body)) returning * into c;
  return to_jsonb(c);
end $$;

revoke all on function cadence_internal.canvas_can_edit(uuid,uuid) from public,anon,authenticated;
revoke all on function cadence_internal.valid_canvas_elements(jsonb) from public,anon,authenticated;
revoke all on function public.cadence_canvas_get(uuid,uuid),public.cadence_canvas_task(uuid,uuid),public.cadence_canvas_create(uuid,text,uuid),public.cadence_canvas_save(uuid,uuid,text,jsonb,integer),public.cadence_canvas_comment(uuid,uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.cadence_canvas_get(uuid,uuid),public.cadence_canvas_task(uuid,uuid),public.cadence_canvas_create(uuid,text,uuid),public.cadence_canvas_save(uuid,uuid,text,jsonb,integer),public.cadence_canvas_comment(uuid,uuid,uuid,text) to authenticated;

do $$
declare t text;
begin
 if exists(select 1 from pg_publication where pubname='supabase_realtime') then
   foreach t in array array['canvas_boards','canvas_comments'] loop
     if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
        execute format('alter publication supabase_realtime add table public.%I',t);
     end if;
   end loop;
 end if;
end $$;
commit;
