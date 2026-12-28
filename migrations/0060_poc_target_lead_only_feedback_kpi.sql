-- 0060 — Dec 28 2026
-- 1. Only a CSM Lead / Manager / Admin sets a POC's "Minimum Proactive Check-ins per Month"
--    (lab_contacts.min_proactive_per_month). A CSM can still add / edit / remove POCs, but:
--      * a POC a CSM adds starts with no target (NULL),
--      * a CSM can't change the target of an existing POC.
--    Existing targets are NOT touched.
-- 2. KPI Management gets a 7th KPI, "feedback": kpi_settings.kpi_key may now also be 'feedback'.
--    No row is inserted — the app treats a missing row as weight 0 / target 90 until a Lead saves Targets & weights.
--
-- Safe against existing data: no rows are updated or deleted; the constraint is only widened.

-- ---- 1. POC target: Lead-only ----
create or replace function public.lab_contacts_target_lead_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- No signed-in user (SQL Editor, service role) or Lead access = allowed, the same as churn_log_lead_actions.
  if auth.uid() is null or private.is_lead_or_admin() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.min_proactive_per_month is not null then
      raise exception 'Only a CSM Lead can set a POC''s monthly check-in target.' using errcode = '42501';
    end if;
  elsif new.min_proactive_per_month is distinct from old.min_proactive_per_month then
    raise exception 'Only a CSM Lead can change a POC''s monthly check-in target.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke execute on function public.lab_contacts_target_lead_only() from public, anon, authenticated;

drop trigger if exists lab_contacts_target_lead_only on public.lab_contacts;
create trigger lab_contacts_target_lead_only
  before insert or update on public.lab_contacts
  for each row execute function public.lab_contacts_target_lead_only();

-- ---- 2. Feedback KPI ----
alter table public.kpi_settings drop constraint if exists kpi_settings_kpi_key_check;
alter table public.kpi_settings add constraint kpi_settings_kpi_key_check
  check (kpi_key = any (array['adoption', 'poc', 'retention', 'expansion', 'collection', 'tasks', 'feedback']));

insert into supabase_migrations.schema_migrations (version, name)
values ('0060', 'poc_target_lead_only_feedback_kpi') on conflict (version) do nothing;
