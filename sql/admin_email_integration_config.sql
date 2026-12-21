create table public.aes_mail_integration_config (
 id boolean primary key default true check (id),
 microsoft_client_id uuid,
 google_client_id text check (google_client_id is null or google_client_id ~ '^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$')
);
alter table public.aes_mail_integration_config enable row level security;
revoke all on table public.aes_mail_integration_config from public, anon, authenticated;
grant select on public.aes_mail_integration_config to authenticated;
grant update (microsoft_client_id,google_client_id) on public.aes_mail_integration_config to authenticated;
create policy aes_mail_config_read on public.aes_mail_integration_config for select to authenticated using (exists (select 1 from public.app_members m where m.user_id=(select auth.uid()) and m.active and m.role='admin'));
create policy aes_mail_config_update on public.aes_mail_integration_config for update to authenticated using (exists (select 1 from public.app_members m where m.user_id=(select auth.uid()) and m.active and m.role='admin')) with check (exists (select 1 from public.app_members m where m.user_id=(select auth.uid()) and m.active and m.role='admin'));
insert into public.aes_mail_integration_config(id) values (true);
