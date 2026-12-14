create table public.aes_operational_calendar (
  kind text not null check (kind in ('program', 'task')),
  record_key text not null,
  payload jsonb not null check (jsonb_typeof(payload) = 'object'),
  removed boolean not null default false,
  primary key (kind, record_key)
);

alter table public.aes_operational_calendar enable row level security;
revoke all on public.aes_operational_calendar from public, anon, authenticated;
grant select, insert, update on public.aes_operational_calendar to authenticated;

create policy "Administradores consultam a programação"
  on public.aes_operational_calendar for select to authenticated
  using (exists (
    select 1 from public.app_members
    where user_id = (select auth.uid()) and active and role = 'admin'
  ));

create policy "Administradores inserem a programação"
  on public.aes_operational_calendar for insert to authenticated
  with check (exists (
    select 1 from public.app_members
    where user_id = (select auth.uid()) and active and role = 'admin'
  ));

create policy "Administradores atualizam a programação"
  on public.aes_operational_calendar for update to authenticated
  using (exists (
    select 1 from public.app_members
    where user_id = (select auth.uid()) and active and role = 'admin'
  ));

create function public.aes_save_operational_calendar(changes jsonb)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  item record;
begin
  for item in select * from jsonb_to_recordset(changes)
    as entry(kind text, record_key text, payload jsonb, patch jsonb, removed boolean, legacy boolean)
  loop
    if item.legacy then
      insert into public.aes_operational_calendar (kind, record_key, payload)
        values (item.kind, item.record_key, item.payload)
        on conflict (kind, record_key) do nothing;
    else
      insert into public.aes_operational_calendar as current (kind, record_key, payload, removed)
        values (item.kind, item.record_key, item.payload, item.removed)
        on conflict (kind, record_key) do update
          set payload = current.payload || item.patch, removed = excluded.removed;
    end if;
  end loop;
end;
$$;

revoke execute on function public.aes_save_operational_calendar(jsonb) from public, anon;
grant execute on function public.aes_save_operational_calendar(jsonb) to authenticated;
