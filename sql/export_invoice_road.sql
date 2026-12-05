-- Match the contract form's transportation field and its legacy positional fields.
create or replace function public.aes_export_order_is_road(p_details jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select coalesce((
    select mode in ('road','rodoviario')
    from jsonb_each_text(coalesce(p_details, '{}'::jsonb)) as fields(key, value)
    cross join lateral (
      select lower(regexp_replace(
        regexp_replace(normalize(value, NFD), U&'[\0300-\036F]', '', 'g'),
        '^[[:space:]]+|[[:space:]]+$', '', 'g'
      )) as mode
    ) as transportation
    where (key = 'contractTransportation' or key ~ '^field_[0-9]+$')
      and mode in ('road','rodoviario','ocean freight','frete maritimo','air','aereo')
    order by (key = 'contractTransportation') desc, length(key), key collate "C"
    limit 1
  ), false);
$function$;

revoke all on function public.aes_export_order_is_road(jsonb) from public, anon, authenticated;

-- The existing mode check still requires one container in per-container mode.
-- Both write RPCs below allow an empty array only for a road contract in single mode.
alter table public.aes_export_invoices
  drop constraint if exists aes_export_invoices_container_numbers_check;

CREATE OR REPLACE FUNCTION public.aes_create_export_invoice(p_order text, p_mode text, p_containers text[], p_allocations jsonb, p_ptax_date date, p_ptax numeric)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := (select auth.uid()); v_id uuid; v_entry jsonb; v_truck uuid; v_qty numeric; v_weight numeric; v_used numeric; v_count int := 0; v_container text; v_price numeric; v_currency text; v_rate numeric; v_road boolean;
begin
 if v_user is null or not exists(select 1 from public.app_members where user_id=v_user and active) then raise exception 'Acesso não autorizado'; end if;
 if nullif(trim(p_order),'') is null or p_mode is null or p_mode not in ('single','container') then raise exception 'Informe ordem e modalidade'; end if;
 if p_ptax_date is null then raise exception 'Informe a data da PTAX'; end if;
 select unit_price,currency,public.aes_export_order_is_road(details) into v_price,v_currency,v_road from public.contracts where order_number=p_order limit 1;
 if p_containers is null or (p_mode='container' and cardinality(p_containers)<>1)
    or (cardinality(p_containers)=0 and not coalesce(v_road,false)) then
  raise exception 'Selecione contêineres válidos para esta modalidade';
 end if;
 if v_price is null or v_price<=0 then raise exception 'Preço unitário do produto não cadastrado no contrato'; end if;
 v_rate=case when v_currency='BRL' then 1 else p_ptax end;
 if v_rate is null or v_rate<=0 then raise exception 'Informe a PTAX positiva do dia'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(p_order));
 if jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations)=0 then raise exception 'Selecione ao menos uma remessa e quantidade'; end if;
 if cardinality(p_containers)<>(select count(distinct x) from unnest(p_containers) as x) then raise exception 'Contêiner duplicado'; end if;
 foreach v_container in array p_containers loop
  if not exists(select 1 from public.aes_export_containers where order_number=p_order and number=v_container) then raise exception 'Contêiner % não cadastrado nesta Order',v_container; end if;
 end loop;
 if exists(select 1 from public.aes_export_invoices i where i.order_number=p_order and i.container_numbers && p_containers) then raise exception 'Contêiner já vinculado a outra nota de exportação nesta Order'; end if;
 -- Lock the source rows in stable order, so concurrent exports cannot exceed a remittance balance.
 perform 1 from public.aes_loading_trucks t where t.id in (select (value->>'truck_id')::uuid from jsonb_array_elements(p_allocations)) order by t.id for update;
 insert into public.aes_export_invoices(order_number,mode,container_numbers,created_by,ptax_date,ptax,unit_price_contract_mt,currency,unit_price_brl_kg) values (p_order,p_mode,p_containers,v_user,p_ptax_date,v_rate,v_price,v_currency,(v_price*v_rate)/1000) returning id into v_id;
 for v_entry in select value from jsonb_array_elements(p_allocations) loop
  v_truck=(v_entry->>'truck_id')::uuid; v_qty=(v_entry->>'quantity_kg')::numeric; v_count=v_count+1;
  if v_qty is null or v_qty<=0 then raise exception 'Quantidade inválida'; end if;
  select coalesce(nullif(payload #>> '{remessa,xml,weightKg}','')::numeric,(payload->>'weight')::numeric) into v_weight from public.aes_loading_trucks where id=v_truck and order_number=p_order and nullif(payload #>> '{remessa,xml,number}','') is not null;
  if v_weight is null or v_weight<=0 then raise exception 'Remessa sem XML ou peso válido: %',v_truck; end if;
  select coalesce(sum(quantity_kg),0) into v_used from public.aes_export_invoice_allocations where truck_id=v_truck;
  if v_used+v_qty>v_weight then raise exception 'Saldo da remessa insuficiente (disponível: % kg)',greatest(0,v_weight-v_used); end if;
  insert into public.aes_export_invoice_allocations(invoice_id,truck_id,quantity_kg) values(v_id,v_truck,v_qty);
 end loop;
 return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.aes_update_export_invoice_draft(p_invoice uuid, p_containers text[], p_allocations jsonb, p_ptax_date date, p_ptax numeric)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_user uuid := (select auth.uid()); v_order text; v_mode text; v_price numeric; v_currency text; v_rate numeric; v_entry jsonb; v_truck uuid; v_qty numeric; v_weight numeric; v_used numeric; v_container text; v_road boolean;
begin
 if v_user is null or not exists(select 1 from public.app_members where user_id=v_user and active) then raise exception 'Acesso não autorizado'; end if;
 select order_number,mode into v_order,v_mode from public.aes_export_invoices where id=p_invoice and status='draft' and xml_path is null;
 if v_order is null then raise exception 'Draft não encontrado ou já vinculado a XML'; end if;
 perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext(v_order));
 select order_number,mode into v_order,v_mode from public.aes_export_invoices where id=p_invoice and status='draft' and xml_path is null for update;
 if v_order is null then raise exception 'Draft não disponível para edição'; end if;
 select unit_price,currency,public.aes_export_order_is_road(details) into v_price,v_currency,v_road from public.contracts where order_number=v_order limit 1;
 if p_containers is null or (v_mode='container' and cardinality(p_containers)<>1)
    or (cardinality(p_containers)=0 and not coalesce(v_road,false)) then
  raise exception 'Selecione contêineres válidos para esta modalidade';
 end if;
 if cardinality(p_containers)<>(select count(distinct x) from unnest(p_containers) as x) then raise exception 'Contêiner duplicado'; end if;
 if jsonb_typeof(p_allocations)<>'array' or jsonb_array_length(p_allocations)=0 then raise exception 'Informe uma remessa e seu peso'; end if;
 foreach v_container in array p_containers loop
  if not exists(select 1 from public.aes_export_containers where order_number=v_order and number=v_container) then raise exception 'Contêiner % não cadastrado',v_container; end if;
 end loop;
 if exists(select 1 from public.aes_export_invoices i where i.order_number=v_order and i.id<>p_invoice and i.container_numbers && p_containers) then raise exception 'Contêiner já vinculado a outra nota'; end if;
 if v_price is null or v_price<=0 then raise exception 'Preço do produto não cadastrado no contrato'; end if;
 v_rate=case when v_currency='BRL' then 1 else p_ptax end;
 if p_ptax_date is null or v_rate is null or v_rate<=0 then raise exception 'Informe data e PTAX positiva'; end if;
 perform 1 from public.aes_loading_trucks t where t.id in (select (value->>'truck_id')::uuid from jsonb_array_elements(p_allocations)) order by t.id for update;
 delete from public.aes_export_invoice_allocations where invoice_id=p_invoice;
 for v_entry in select value from jsonb_array_elements(p_allocations) loop
  v_truck=(v_entry->>'truck_id')::uuid;v_qty=(v_entry->>'quantity_kg')::numeric;
  if v_qty is null or v_qty<=0 then raise exception 'Quantidade inválida'; end if;
  select coalesce(nullif(payload #>> '{remessa,xml,weightKg}','')::numeric,(payload->>'weight')::numeric) into v_weight from public.aes_loading_trucks where id=v_truck and order_number=v_order and nullif(payload #>> '{remessa,xml,number}','') is not null;
  if v_weight is null or v_weight<=0 then raise exception 'Remessa sem XML ou peso válido'; end if;
  select coalesce(sum(quantity_kg),0) into v_used from public.aes_export_invoice_allocations where truck_id=v_truck;
  if v_used+v_qty>v_weight then raise exception 'Saldo da remessa insuficiente (disponível: % kg)',greatest(0,v_weight-v_used); end if;
  insert into public.aes_export_invoice_allocations(invoice_id,truck_id,quantity_kg) values(p_invoice,v_truck,v_qty);
 end loop;
 update public.aes_export_invoices set container_numbers=p_containers,ptax_date=p_ptax_date,ptax=v_rate,unit_price_contract_mt=v_price,currency=v_currency,unit_price_brl_kg=v_price*v_rate/1000 where id=p_invoice;
end $function$;
