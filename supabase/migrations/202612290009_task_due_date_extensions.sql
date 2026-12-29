-- Additive deadline extension workflow. Due dates change only after an independent manager decision.
begin;
create table if not exists public.task_extension_requests (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks(id) on delete cascade,
  requester_id uuid references public.workspace_members(id) on delete set null,
  requester_name text not null,
  original_due_date date not null,
  proposed_due_date date not null check (proposed_due_date > original_due_date),
  reason text not null check (char_length(btrim(reason)) between 4 and 1000),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  decided_by_id uuid references public.workspace_members(id) on delete set null,
  decided_by_name text,
  decision_reason text,
  decided_at timestamptz,
  constraint task_extension_decision_state check (
    (status = 'pending' and decided_at is null and decided_by_name is null)
    or (status in ('approved','rejected') and decided_at is not null and decided_by_name is not null)
  )
);
create unique index if not exists task_extensions_one_pending_idx on public.task_extension_requests(task_id) where status = 'pending';
create index if not exists task_extensions_task_idx on public.task_extension_requests(task_id, created_at desc);
alter table public.task_extension_requests enable row level security;
revoke all on public.task_extension_requests from public, anon, authenticated;
grant select on public.task_extension_requests to authenticated;
drop policy if exists task_extension_select on public.task_extension_requests;
create policy task_extension_select on public.task_extension_requests for select to authenticated using (
  exists (select 1 from public.tasks t where t.id = task_id and cadence_internal.is_workspace_member(t.workspace_id))
);

create or replace function public.cadence_request_task_extension(p_task_id uuid, p_proposed_due_date date, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_task public.tasks%rowtype;
  v_actor public.workspace_members%rowtype;
  v_id uuid;
begin
  if (select auth.uid()) is null then raise exception 'Sign in to request an extension.' using errcode = '42501'; end if;
  select * into v_task from public.tasks where id = p_task_id and cadence_internal.is_workspace_member(workspace_id) for update;
  if not found then raise exception 'Task not found.' using errcode = '42501'; end if;
  select * into v_actor from public.workspace_members where id = cadence_internal.current_member_id(v_task.workspace_id);
  if v_actor.id is null or v_actor.workspace_role = 'viewer' or v_actor.id is distinct from v_task.primary_owner_id then
    raise exception 'Only the assigned owner can request an extension.' using errcode = '42501';
  end if;
  if v_task.status = 'done' or v_task.due_date is null then
    raise exception 'Extension requests require an open task with a due date.' using errcode = '22023';
  end if;
  if p_proposed_due_date is null or p_proposed_due_date <= v_task.due_date or not isfinite(p_proposed_due_date) or char_length(btrim(coalesce(p_reason, ''))) not between 4 and 1000 then
    raise exception 'Choose a date later than the current due date and provide a reason (4–1000 characters).' using errcode = '22023';
  end if;
  if exists (select 1 from public.task_extension_requests where task_id = p_task_id and status = 'pending') then
    raise exception 'An extension request is already pending.' using errcode = '23505';
  end if;
  insert into public.task_extension_requests(task_id, requester_id, requester_name, original_due_date, proposed_due_date, reason)
    values (p_task_id, v_actor.id, v_actor.display_name, v_task.due_date, p_proposed_due_date, btrim(p_reason)) returning id into v_id;
  insert into public.activity_events(workspace_id,project_id,task_id,actor_member_id,action,summary,metadata)
    values (v_task.workspace_id,v_task.project_id,p_task_id,v_actor.id,'task_updated',
      'Requested due date extension to ' || p_proposed_due_date::text || '.',
      jsonb_build_object('extensionRequestId',v_id,'extensionStatus','pending','originalDueDate',v_task.due_date,'proposedDueDate',p_proposed_due_date,'reason',btrim(p_reason)));
end;
$$;
revoke all on function public.cadence_request_task_extension(uuid,date,text) from public,anon;
grant execute on function public.cadence_request_task_extension(uuid,date,text) to authenticated;

create or replace function public.cadence_decide_task_extension(p_task_id uuid, p_request_id uuid, p_decision text, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_task public.tasks%rowtype;
  v_actor public.workspace_members%rowtype;
  v_req public.task_extension_requests%rowtype;
begin
  if (select auth.uid()) is null then raise exception 'Sign in to decide extension requests.' using errcode = '42501'; end if;
  select * into v_task from public.tasks where id = p_task_id and cadence_internal.is_workspace_member(workspace_id) for update;
  if not found then raise exception 'Task not found.' using errcode = '42501'; end if;
  select * into v_actor from public.workspace_members where id = cadence_internal.current_member_id(v_task.workspace_id);
  if v_actor.id is null or not cadence_internal.can_manage_project(v_task.project_id) then
    raise exception 'Only a project manager can decide an extension request.' using errcode = '42501';
  end if;
  select * into v_req from public.task_extension_requests where id = p_request_id and task_id = p_task_id for update;
  if not found then raise exception 'Extension request not found.' using errcode = '22023'; end if;
  if v_actor.id = v_req.requester_id or v_actor.id = v_task.primary_owner_id then
    raise exception 'Extension decisions require an independent manager.' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then raise exception 'This extension request was already decided.' using errcode = '23505'; end if;
  if p_decision not in ('approved','rejected') or p_decision is null or char_length(btrim(coalesce(p_reason,''))) > 1000
     or (p_decision = 'rejected' and char_length(btrim(coalesce(p_reason,''))) < 4) then
    raise exception 'Provide a valid decision and a reason when rejecting.' using errcode = '22023';
  end if;
  if p_decision = 'approved' then
    if v_task.status = 'done' or v_task.due_date is distinct from v_req.original_due_date
       or v_task.primary_owner_id is distinct from v_req.requester_id then
      raise exception 'Task owner, status, or due date changed. Reject this stale request and ask for a new one.' using errcode = '23505';
    end if;
    update public.tasks set due_date = v_req.proposed_due_date, updated_at = now() where id = p_task_id;
  end if;
  update public.task_extension_requests set status=p_decision, decided_by_id=v_actor.id, decided_by_name=v_actor.display_name,
    decision_reason=nullif(btrim(coalesce(p_reason,'')),''), decided_at=now() where id=p_request_id;
  insert into public.activity_events(workspace_id,project_id,task_id,actor_member_id,action,summary,metadata)
    values (v_task.workspace_id,v_task.project_id,p_task_id,v_actor.id,'task_updated',
      case when p_decision='approved' then 'Approved due date extension to ' || v_req.proposed_due_date::text || '.' else 'Rejected due date extension request.' end,
      jsonb_build_object('extensionRequestId',p_request_id,'extensionStatus',p_decision,'originalDueDate',v_req.original_due_date,'proposedDueDate',v_req.proposed_due_date,'reason',btrim(coalesce(p_reason,''))));
end;
$$;
revoke all on function public.cadence_decide_task_extension(uuid,uuid,text,text) from public,anon;
grant execute on function public.cadence_decide_task_extension(uuid,uuid,text,text) to authenticated;
commit;
