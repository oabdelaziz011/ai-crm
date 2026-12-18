-- Who receives sales-order status WhatsApp updates.
-- Default keeps the current behavior: customer and delivery.
-- Additive only. Does not send messages.

alter table public.company_order_settings
  add column if not exists status_notify_audience text not null default 'customer_and_delivery';

alter table public.company_order_settings
  drop constraint if exists company_order_settings_status_notify_audience_chk;

alter table public.company_order_settings
  add constraint company_order_settings_status_notify_audience_chk
  check (status_notify_audience in ('customer_and_delivery', 'customer', 'delivery'));

comment on column public.company_order_settings.status_notify_audience is
  'customer_and_delivery, customer, or delivery. Controls who receives order status WhatsApp updates.';
