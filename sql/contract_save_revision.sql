-- A short revision supports conditional updates even when details contains attachments.
alter table public.contracts add column if not exists save_revision uuid;

create or replace function public.aes_bump_contract_save_revision()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.save_revision := pg_catalog.gen_random_uuid();
  return new;
end;
$$;

revoke execute on function public.aes_bump_contract_save_revision() from public, anon, authenticated;

drop trigger if exists aes_contract_save_revision on public.contracts;
create trigger aes_contract_save_revision
before insert or update on public.contracts
for each row execute function public.aes_bump_contract_save_revision();

notify pgrst, 'reload schema';
