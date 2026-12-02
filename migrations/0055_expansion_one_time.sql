-- Expansion: Recurring or One-time deals (decision Dec 2 2026). A Manual expansion can now be a ONE-TIME payment — usually a small
-- service rather than a module — with a single value instead of a monthly / annual amount. One-time deals never count in Expansion
-- MRR or ARR; they are totalled on their own ("One-time revenue") by their deal-won date (the app fills in today when it's left empty).
--   • billing_type   'Recurring' (default, every existing deal) or 'One-time'
--   • one_time_value the one-time amount, in the lab's own currency like the other amounts; null for recurring deals
-- New columns only, with a default, so every existing row reads as Recurring and nothing it shows changes. Safe to re-run.
-- Run once in the Supabase SQL Editor.

alter table public.expansion_opportunities add column if not exists billing_type text not null default 'Recurring';
alter table public.expansion_opportunities add column if not exists one_time_value numeric;

do $$ begin
  alter table public.expansion_opportunities add constraint expansion_opportunities_billing_type_check
    check (billing_type in ('Recurring', 'One-time'));
exception when duplicate_object then null; end $$;

insert into supabase_migrations.schema_migrations (version, name)
values ('0055', 'expansion_one_time') on conflict (version) do nothing;
