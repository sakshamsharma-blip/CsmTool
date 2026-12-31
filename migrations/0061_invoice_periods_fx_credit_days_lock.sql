-- 0061 — Dec 31 2026
-- 1. Longer and custom invoice periods: invoices.invoice_type may also be 'Years2' … 'Years5' (2–5 years) or a custom
--    'Months:<n>' (e.g. 'Months:18'), next to Monthly / Quarterly / HalfYearly / Annual / ProRata.
--    (A lab's Payment Cycle is free text already — "2 Years" … "5 Years" or "<n> Months" need no change.)
-- 2. Invoices printed in £ or €: the amounts as printed and the rate they were converted to USD at. sub_total / total /
--    collected_manual stay in the lab's own currency (USD for ROW), so every report keeps reading them unchanged.
--      orig_currency   'GBP' | 'EUR' (NULL = an ordinary USD / INR invoice)
--      orig_sub_total, orig_total, orig_collected   the printed amounts
--      fx_rate         1 GBP/EUR = fx_rate USD (ECB rate of the invoice date)
--      fx_date         the day that rate is for
--      fx_estimated    true while the invoice date is still ahead (latest rate used; re-priced when the day comes)
-- 3. Credit Days are locked once a lab exists: only a CSM Lead / Manager / Admin can change labs.credit_days. A CSM can still
--    add a lab with its credit days and edit everything else on Lab Details.
--
-- Safe against existing data: no rows are updated or deleted; the type check is only widened; the new columns are optional
-- and empty for every existing invoice; the trigger only checks future updates.

-- ---- 1. invoice types ----
alter table public.invoices drop constraint if exists invoices_invoice_type_check;
alter table public.invoices add constraint invoices_invoice_type_check
  check (
    invoice_type = any (array['Monthly', 'Quarterly', 'HalfYearly', 'Annual', 'ProRata', 'Years2', 'Years3', 'Years4', 'Years5'])
    or invoice_type ~ '^Months:[0-9]{1,3}$'
  );

-- ---- 2. £ / € invoices ----
alter table public.invoices
  add column if not exists orig_currency text,
  add column if not exists orig_sub_total numeric,
  add column if not exists orig_total numeric,
  add column if not exists orig_collected numeric,
  add column if not exists fx_rate numeric,
  add column if not exists fx_date date,
  add column if not exists fx_estimated boolean not null default false;

alter table public.invoices drop constraint if exists invoices_orig_currency_check;
alter table public.invoices add constraint invoices_orig_currency_check
  check (orig_currency is null or (orig_currency = any (array['GBP', 'EUR']) and fx_rate is not null and fx_rate > 0));

-- ---- 3. Credit Days: Lead / Manager / Admin only after the lab is added ----
create or replace function public.labs_credit_days_lead_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- No signed-in user (SQL Editor, service role) or Lead access = allowed, the same as lab_contacts_target_lead_only.
  if auth.uid() is null or private.is_lead_or_admin() then
    return new;
  end if;
  if new.credit_days is distinct from old.credit_days then
    raise exception 'Only a CSM Lead or Admin can change a lab''s Credit Days.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.labs_credit_days_lead_only() from public, anon, authenticated;

drop trigger if exists labs_credit_days_lead_only on public.labs;
create trigger labs_credit_days_lead_only
  before update on public.labs
  for each row execute function public.labs_credit_days_lead_only();

insert into supabase_migrations.schema_migrations (version, name)
values ('0061', 'invoice_periods_fx_credit_days_lock') on conflict (version) do nothing;
