begin;

create schema aes_email_private;

-- Set these two secrets in Supabase Vault to enable dispatch:
-- aes_export_alert_resend_key (sending-only API key)
-- aes_export_alert_sender (address on a verified Resend domain)

create table public.aes_export_email_settings (
  singleton boolean primary key default true check (singleton),
  ready boolean not null default false
);
insert into public.aes_export_email_settings default values;
alter table public.aes_export_email_settings enable row level security;
revoke all on public.aes_export_email_settings from public, anon, authenticated;
grant select on public.aes_export_email_settings to authenticated;
create policy "Active members see email service availability"
  on public.aes_export_email_settings for select to authenticated
  using (exists (select 1 from public.app_members where user_id = (select auth.uid()) and active));

create table public.aes_export_email_alerts (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null,
  contract_id bigint not null,
  order_number text not null,
  company_id bigint not null,
  company_name text not null,
  party text not null check (party in ('importer','exporter')),
  email text not null,
  alert_type text not null check (alert_type in ('operational','advance_receivable','advance_payable')),
  subject text not null check (length(btrim(subject)) between 1 and 180 and subject !~ '[\r\n]'),
  message text not null check (length(btrim(message)) between 1 and 5000),
  send_at timestamptz not null,
  schedule_requested boolean not null default false,
  status text not null default 'pending' check (status in ('draft','pending','sending','sent','failed','cancelled')),
  created_at timestamptz not null default now(),
  created_by uuid not null default auth.uid(),
  sent_at timestamptz,
  failure_reason text,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  request_id bigint,
  requested_at timestamptz,
  sender text,
  unique (batch_id,email)
);

create index aes_export_email_alerts_dispatch
  on public.aes_export_email_alerts (send_at) where status in ('pending','sending');
create index aes_export_email_alerts_history
  on public.aes_export_email_alerts (created_at desc);

alter table public.aes_export_email_alerts enable row level security;
revoke all on public.aes_export_email_alerts from public, anon, authenticated;
grant select (id,contract_id,order_number,company_name,party,email,alert_type,subject,message,send_at,status,created_at,sent_at,failure_reason),
  insert (batch_id,contract_id,party,email,alert_type,subject,message,send_at,schedule_requested),
  update (status) on public.aes_export_email_alerts to authenticated;

create policy "Active members read email alerts"
  on public.aes_export_email_alerts for select to authenticated
  using (exists (select 1 from public.app_members where user_id = (select auth.uid()) and active));

create policy "Operators schedule email alerts"
  on public.aes_export_email_alerts for insert to authenticated
  with check (exists (select 1 from public.app_members where user_id = (select auth.uid()) and active
    and role in ('admin','operator')));

create policy "Operators manage draft and pending email alerts"
  on public.aes_export_email_alerts for update to authenticated
  using (status in ('draft','pending') and exists (select 1 from public.app_members where user_id = (select auth.uid())
    and active and role in ('admin','operator')))
  with check (status in ('cancelled','pending') and exists (select 1 from public.app_members where user_id = (select auth.uid())
    and active and role in ('admin','operator')));

create function aes_email_private.is_registered_email(main_email text, contacts jsonb, address text)
returns boolean language sql immutable set search_path = '' as $$
  select address ~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+[.][^[:space:]@<>,;]+$'
    and (lower(btrim(coalesce(main_email,''))) = address or exists (
      select from jsonb_array_elements(case when jsonb_typeof(contacts) = 'array'
        then contacts else '[]'::jsonb end) as c(value)
      where lower(btrim(c.value->>'email')) = address
    ));
$$;

create function aes_email_private.prepare_export_email_alert()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.status = 'cancelled' then return new; end if;
    if new.status <> 'pending' or old.status <> 'draft'
      or not exists (select from public.aes_export_email_settings where ready) then
      raise exception 'Este alerta ainda não pode ser agendado.';
    end if;
  elsif not new.schedule_requested or not exists (select from public.aes_export_email_settings where ready) then
    new.status := 'draft';
  end if;
  if new.send_at <= now() then
    raise exception 'Escolha uma data e um horário futuros.';
  end if;
  if tg_op = 'UPDATE' then return new; end if;
  new.email := lower(btrim(new.email));
  select c.order_number, p.id, p.name
    into new.order_number, new.company_id, new.company_name
    from public.contracts c
    join public.companies p on p.id = case new.party when 'importer' then c.importer_id
      when 'exporter' then c.exporter_id end
    where c.id = new.contract_id and c.status <> 'cancelled'
      and lower(coalesce(p.status,'')) <> 'inactive'
      and aes_email_private.is_registered_email(p.email, p.contacts, new.email);
  if not found then
    raise exception 'A ordem ou o e-mail cadastrado mudou. Atualize a lista e selecione o destinatário novamente.';
  end if;
  return new;
end;
$$;

create trigger aes_export_email_alert_prepare
  before insert on public.aes_export_email_alerts
  for each row execute function aes_email_private.prepare_export_email_alert();

create trigger aes_export_email_alert_activate
  before update of status on public.aes_export_email_alerts
  for each row when (old.status = 'draft' and new.status = 'pending')
  execute function aes_email_private.prepare_export_email_alert();

revoke all on all functions in schema aes_email_private from public, anon, authenticated;
grant usage on schema aes_email_private to authenticated;
grant execute on function aes_email_private.is_registered_email(text,jsonb,text) to authenticated;

commit;
