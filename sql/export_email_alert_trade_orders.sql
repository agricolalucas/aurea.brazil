begin;

create view public.aes_email_alert_trade_orders with (security_invoker = true) as
select d.id, d.trade_number as order_number,
  coalesce(nullif(d.sale_flow #>> '{parties,importer}',''), d.buyer_id::text) as importer_id,
  case when d.sale_flow->>'operation_kind' = 'broker'
    then coalesce(nullif(d.sale_flow #>> '{parties,exporter}',''), d.trader_company_id::text)
    else coalesce(nullif(d.purchase_flow #>> '{parties,exporter}',''), d.supplier_id::text)
  end as exporter_id
from public.aes_trader_deals d
where d.status is distinct from 'cancelled'
  and coalesce(d.sale_flow->>'deleted_at','') = ''
  and btrim(d.trade_number) <> '';

revoke all on public.aes_email_alert_trade_orders from public, anon, authenticated;
grant select on public.aes_email_alert_trade_orders to authenticated;

alter table public.aes_export_email_alerts
  alter column contract_id drop not null,
  add column trade_id uuid,
  add constraint aes_export_email_alert_order_link check (num_nonnulls(contract_id, trade_id) = 1);
grant insert (trade_id) on public.aes_export_email_alerts to authenticated;

create function aes_email_private.resolve_alert_order(contract bigint, trade uuid)
returns table (order_number text, importer_id text, exporter_id text)
language sql stable set search_path = '' as $$
  select c.order_number,c.importer_id::text,c.exporter_id::text from public.contracts c
    where c.id = contract and c.status <> 'cancelled'
  union all
  select t.order_number,t.importer_id,t.exporter_id from public.aes_email_alert_trade_orders t
    where t.id = trade;
$$;

revoke all on function aes_email_private.resolve_alert_order(bigint,uuid) from public, anon, authenticated;
grant execute on function aes_email_private.resolve_alert_order(bigint,uuid) to authenticated;

create or replace function aes_email_private.prepare_export_email_alert()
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
    from aes_email_private.resolve_alert_order(new.contract_id,new.trade_id) c
    join public.companies p on p.id::text = case new.party when 'importer' then c.importer_id
      when 'exporter' then c.exporter_id end
    where lower(coalesce(p.status,'')) <> 'inactive'
      and aes_email_private.is_registered_email(p.email, p.contacts, new.email);
  if not found then
    raise exception 'A ordem ou o e-mail cadastrado mudou. Atualize a lista e selecione o destinatário novamente.';
  end if;
  return new;
end;
$$;

commit;
