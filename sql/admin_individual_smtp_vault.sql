create table public.aes_admin_smtp (
 user_id uuid primary key references auth.users(id) on delete cascade,
 email text not null,
 host text not null,
 username text not null,
 secret_id uuid not null,
 verified_at timestamptz,
 last_attempt timestamptz,
 updated_at timestamptz not null default now()
);
alter table public.aes_admin_smtp enable row level security;
revoke all on public.aes_admin_smtp from public,anon,authenticated;
grant select,insert,update,delete on public.aes_admin_smtp to service_role;
create function public.aes_smtp_config(p_user uuid,p_action text,p_email text default null,p_host text default null,p_username text default null,p_password text default null) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare r public.aes_admin_smtp%rowtype; sid uuid; pw text;
begin
 if not exists(select 1 from public.app_members where user_id=p_user and role='admin' and active) then raise exception 'Access denied'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into r from public.aes_admin_smtp where user_id=p_user for update;
 if p_action='save' then
  if p_password is null or length(p_password)<1 or length(p_password)>512 then raise exception 'Invalid credential'; end if;
  if r.secret_id is null then
   sid:=vault.create_secret(p_password);
  else
   sid:=r.secret_id; perform vault.update_secret(sid,p_password);
  end if;
  insert into public.aes_admin_smtp(user_id,email,host,username,secret_id) values(p_user,p_email,p_host,p_username,sid)
  on conflict(user_id) do update set email=excluded.email,host=excluded.host,username=excluded.username,secret_id=excluded.secret_id,verified_at=null,updated_at=now();
  return jsonb_build_object('saved',true);
 elsif p_action='remove' then
  delete from public.aes_admin_smtp where user_id=p_user;
  if r.secret_id is not null then delete from vault.secrets where id=r.secret_id; end if;
  return jsonb_build_object('saved',false);
 elsif r.secret_id is null or r.email<>p_email then return jsonb_build_object('saved',false);
 elsif p_action='status' then return jsonb_build_object('saved',true,'host',r.host,'username',r.username,'verified',r.verified_at is not null);
 elsif p_action='attempt' then
  if r.last_attempt is not null and r.last_attempt>now()-interval '12 seconds' then raise exception 'Rate limit'; end if;
  update public.aes_admin_smtp set last_attempt=now() where user_id=p_user;
  select decrypted_secret into pw from vault.decrypted_secrets where id=r.secret_id;
  return jsonb_build_object('saved',true,'host',r.host,'username',r.username,'password',pw,'verified',r.verified_at is not null,'version',r.updated_at);
 elsif p_action='verified' then
  update public.aes_admin_smtp set verified_at=now() where user_id=p_user and updated_at=p_host::timestamptz;
  return jsonb_build_object('saved',true);
 else raise exception 'Invalid action';
 end if;
end $$;
revoke all on function public.aes_smtp_config(uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.aes_smtp_config(uuid,text,text,text,text,text) to service_role;