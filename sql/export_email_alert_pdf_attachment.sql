-- Apply after export_email_alert_trade_orders.sql and before enabling the dispatcher.
begin;

alter table public.aes_export_email_alerts
  add column attachment_name text,
  add column attachment_content text,
  add constraint aes_export_email_pdf_attachment check (
    (attachment_name is null and attachment_content is null)
    or (attachment_name is not null and attachment_content is not null
      and alert_type = 'advance_receivable' and party = 'importer'
      and length(attachment_name) between 5 and 180
      and lower(right(attachment_name,4)) = '.pdf'
      and case when length(attachment_content) between 8 and 6990508
        then substring(decode(attachment_content,'base64') from 1 for 5) = convert_to('%PDF-','UTF8')
          and octet_length(decode(attachment_content,'base64')) <= 5242880
        else false end)
  );

grant insert (attachment_name,attachment_content) on public.aes_export_email_alerts to authenticated;

commit;
