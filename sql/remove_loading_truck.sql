alter table public.aes_loading_trucks
  add column if not exists removed_at timestamptz;

create schema if not exists aes_internal;
grant usage on schema aes_internal to authenticated;

create or replace function aes_internal.remove_loading_truck(
  p_order text,
  p_truck uuid,
  p_updated_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  truck public.aes_loading_trucks%rowtype;
  invoice record;
  retain_history boolean := false;
begin
  if auth.uid() is null or not exists (
    select 1 from public.app_members m where m.user_id = auth.uid() and m.active
  ) then
    raise exception 'Sem permissão para excluir caminhões.' using errcode = '42501';
  end if;

  select * into truck from public.aes_loading_trucks t
    where t.id = p_truck and t.order_number = p_order
    for update;

  if not found then
    raise exception 'Caminhão não encontrado. Atualize a lista.';
  end if;
  if truck.removed_at is not null then
    return true;
  end if;
  if truck.updated_at is distinct from p_updated_at then
    raise exception 'O caminhão foi alterado. Atualize a lista antes de excluir.';
  end if;

  for invoice in
    select i.id, i.status, i.xml_path, i.invoice_number, i.invoice_key
    from public.aes_export_invoice_allocations a
    join public.aes_export_invoices i on i.id = a.invoice_id
    where a.truck_id = p_truck
    order by i.id
    for update of i nowait
  loop
    if invoice.status = 'draft'
       and nullif(invoice.xml_path, '') is null
       and nullif(invoice.invoice_number, '') is null
       and nullif(invoice.invoice_key, '') is null then
      delete from public.aes_export_invoice_allocations a
        where a.invoice_id = invoice.id and a.truck_id = p_truck;

      delete from public.aes_export_invoices i
        where i.id = invoice.id and not exists (
          select 1 from public.aes_export_invoice_allocations a where a.invoice_id = i.id
        );
    else
      retain_history := true;
    end if;
  end loop;

  if retain_history then
    update public.aes_loading_trucks
      set removed_at = clock_timestamp(), updated_at = clock_timestamp()
      where id = p_truck;
  else
    delete from public.aes_loading_trucks where id = p_truck;
  end if;
  return retain_history;
exception
  when lock_not_available or deadlock_detected then
    raise exception 'A nota de exportação está sendo atualizada. Aguarde e tente excluir novamente.'
      using errcode = '55P03';
end;
$$;

revoke all on function aes_internal.remove_loading_truck(text, uuid, timestamptz) from public, anon;
grant execute on function aes_internal.remove_loading_truck(text, uuid, timestamptz) to authenticated;

create or replace function public.aes_remove_loading_truck(
  p_order text,
  p_truck uuid,
  p_updated_at timestamptz
)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select aes_internal.remove_loading_truck(p_order, p_truck, p_updated_at);
$$;

revoke all on function public.aes_remove_loading_truck(text, uuid, timestamptz) from public, anon;
grant execute on function public.aes_remove_loading_truck(text, uuid, timestamptz) to authenticated;

create or replace function public.aes_reject_removed_truck_allocation()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  removed_on timestamptz;
begin
  select t.removed_at into removed_on from public.aes_loading_trucks t
    where t.id = new.truck_id for update;
  if removed_on is not null then
    raise exception 'A nota de remessa deste caminhão foi removida da operação.';
  end if;
  return new;
end;
$$;

drop trigger if exists aes_reject_removed_truck_allocation on public.aes_export_invoice_allocations;
create trigger aes_reject_removed_truck_allocation
before insert or update of truck_id on public.aes_export_invoice_allocations
for each row execute function public.aes_reject_removed_truck_allocation();
