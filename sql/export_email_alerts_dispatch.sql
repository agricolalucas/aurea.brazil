-- Apply export_email_alert_pdf_attachment.sql before enabling the dispatcher.
begin;

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;
create function aes_email_private.dispatch_export_email_alerts()
returns void language plpgsql set search_path = '' as $$
declare
  api_key text;
  from_email text;
  alert record;
  request bigint;
begin
  if not pg_try_advisory_xact_lock(32148, 27191) then return; end if;

  -- Retry transient outcomes with the same provider key and frozen payload.
  with outcome as (
    select a.id, r.status_code, coalesce(r.status_code between 200 and 299
      and not r.timed_out, false) as accepted,
      (r.status_code is null or r.status_code in (408,409,429) or r.status_code >= 500) as retryable
    from public.aes_export_email_alerts a
    left join net._http_response r on r.id = a.request_id
    where a.status = 'sending'
      and (r.id is not null or a.requested_at <= now() - interval '5 minutes')
  )
  update public.aes_export_email_alerts a
    set status = case when o.accepted then 'sent'
      when o.retryable and a.attempts < 5 and a.send_at > now() - interval '23 hours' then 'pending'
      else 'failed' end,
      sent_at = case when o.accepted then now() end,
      next_attempt_at = case when o.retryable and a.attempts < 5
        then now() + make_interval(mins => a.attempts * 2) end,
      failure_reason = case when o.accepted then null
        when o.status_code is null then 'O provedor não confirmou o envio.'
        else 'Resposta do provedor de e-mail: HTTP ' || o.status_code end
    from outcome o where a.id = o.id;

  update public.aes_export_email_alerts
    set status = 'failed', failure_reason = 'O horário de envio expirou.'
    where status = 'pending' and send_at <= now() - interval '23 hours';

  select max(nullif(btrim(decrypted_secret),'')) filter (where name = 'aes_export_alert_resend_key'),
    max(nullif(btrim(decrypted_secret),'')) filter (where name = 'aes_export_alert_sender')
    into api_key, from_email
    from vault.decrypted_secrets
    where name in ('aes_export_alert_resend_key','aes_export_alert_sender');
  update public.aes_export_email_settings
    set ready = (api_key is not null and from_email is not null)
    where ready is distinct from (api_key is not null and from_email is not null);
  if api_key is null or from_email is null then return; end if;

  for alert in
    select * from public.aes_export_email_alerts
      where status = 'pending' and send_at <= now()
        and coalesce(next_attempt_at,send_at) <= now()
      order by send_at,id limit 10 for update skip locked
  loop
    if not exists (
      select from aes_email_private.resolve_alert_order(alert.contract_id,alert.trade_id) c
      join public.companies p on p.id::text = case alert.party when 'importer' then c.importer_id else c.exporter_id end
      where c.order_number = alert.order_number
        and p.id = alert.company_id and lower(coalesce(p.status,'')) <> 'inactive'
        and aes_email_private.is_registered_email(p.email,p.contacts,alert.email)
    ) then
      update public.aes_export_email_alerts set status = 'failed',
        failure_reason = 'Ordem ou destinatário alterado após o agendamento.' where id = alert.id;
      continue;
    end if;

    request := net.http_post(
      url := 'https://api.resend.com/emails',
      headers := jsonb_build_object('Authorization','Bearer ' || api_key,
        'Content-Type','application/json','Idempotency-Key','aes-export-alert/' || alert.id),
      body := jsonb_build_object('from',coalesce(alert.sender,from_email),
        'to',jsonb_build_array(alert.email),'subject',alert.subject,'text',alert.message)
        || case when alert.attachment_content is null then '{}'::jsonb else
          jsonb_build_object('attachments',jsonb_build_array(jsonb_build_object(
            'filename',alert.attachment_name,'content',alert.attachment_content)))
        end,
      timeout_milliseconds := 10000
    );
    update public.aes_export_email_alerts set status = 'sending', attempts = attempts + 1,
      request_id = request, requested_at = now(), sender = coalesce(alert.sender,from_email),
      failure_reason = null where id = alert.id;
  end loop;
end;
$$;

revoke all on function aes_email_private.dispatch_export_email_alerts() from public, anon, authenticated;

select cron.schedule('aes-export-email-alerts', '* * * * *',
  'select aes_email_private.dispatch_export_email_alerts()');

commit;
