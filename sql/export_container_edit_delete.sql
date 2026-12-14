grant delete on public.aes_export_containers to authenticated;

drop policy if exists "Active members delete export containers" on public.aes_export_containers;
create policy "Active members delete export containers"
on public.aes_export_containers for delete to authenticated
using (
  exists (
    select 1 from public.app_members m
    where m.user_id = (select auth.uid()) and m.active
  )
);

create or replace function public.aes_protect_linked_export_container()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.order_number = old.order_number and new.number = old.number then
      return new;
    end if;
  end if;
  if exists (
    select 1 from public.aes_export_invoices i
    where i.order_number = old.order_number and i.container_numbers @> array[old.number::text]
  ) then
    raise exception 'O contêiner está vinculado a uma nota de exportação. Retire o vínculo antes de excluir ou alterar o número.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger if exists aes_protect_linked_export_container on public.aes_export_containers;
create trigger aes_protect_linked_export_container
before delete or update of number, order_number on public.aes_export_containers
for each row execute function public.aes_protect_linked_export_container();

create or replace function public.aes_lock_export_invoice_containers()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  container_no text;
begin
  for container_no in select distinct number from unnest(new.container_numbers) as c(number) order by number loop
    if tg_op = 'UPDATE' then
      if new.order_number = old.order_number and container_no = any(old.container_numbers) then
        continue;
      end if;
    end if;
    perform 1 from public.aes_export_containers c
      where c.order_number = new.order_number and c.number = container_no
      for key share;
    if not found then
      raise exception 'Contêiner % não cadastrado nesta ordem.', container_no;
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists aes_lock_export_invoice_containers on public.aes_export_invoices;
create trigger aes_lock_export_invoice_containers
before insert or update of container_numbers, order_number on public.aes_export_invoices
for each row execute function public.aes_lock_export_invoice_containers();
