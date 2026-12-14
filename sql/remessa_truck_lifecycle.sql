create or replace function public.aes_protect_allocated_remessa()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  allocated_kg numeric;
  xml_weight text;
begin
  if (old.payload #> '{remessa,xml}') is not distinct from (new.payload #> '{remessa,xml}')
     and (old.payload ->> 'weight') is not distinct from (new.payload ->> 'weight') then
    return new;
  end if;

  select sum(a.quantity_kg)
    into allocated_kg
    from public.aes_export_invoice_allocations a
    where a.truck_id = old.id;

  if allocated_kg is null then
    return new;
  end if;

  if nullif(new.payload #>> '{remessa,xml,key}', '') is null
     or (old.payload #>> '{remessa,xml,key}') is distinct from (new.payload #>> '{remessa,xml,key}')
     or (old.payload #>> '{remessa,xml,number}') is distinct from (new.payload #>> '{remessa,xml,number}') then
    raise exception 'A nota de remessa está vinculada à exportação.';
  end if;

  xml_weight := coalesce(nullif(new.payload #>> '{remessa,xml,weightKg}', ''), new.payload ->> 'weight');
  if allocated_kg > coalesce(nullif(replace(xml_weight, ',', '.'), '')::numeric, 0) then
    raise exception 'O peso da remessa é menor que a quantidade já alocada à exportação.';
  end if;

  return new;
end;
$$;

drop trigger if exists aes_protect_allocated_remessa on public.aes_loading_trucks;
create trigger aes_protect_allocated_remessa
before update of payload on public.aes_loading_trucks
for each row execute function public.aes_protect_allocated_remessa();
