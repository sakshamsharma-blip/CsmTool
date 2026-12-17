-- Transferred to Support (decision Dec 17 2026). A lab that moves from the CS team to the Support team is not a churn:
-- it is logged as a third kind of entry in churn_log, churn_type 'Transferred', next to Churned and Contraction.
--
--  - Effective date (churn_month) = the transfer date; category = the team it moved to ('Support');
--    previous_mrr = the lab's MRR at the transfer; explanation = the transfer note.
--  - It is never revenue lost: current_mrr and mrr_lost are always 0 (checked below), so no churn / contraction total, the
--    Dashboard churn tiles or the Retention KPI can ever pick it up.
--  - Same steps as a full churn: a plain CSM's transfer is a request ('pending'); a CSM Lead / Manager / Admin confirms it
--    (the app sets the lab's status to 'Transferred' and its MRR to 0 from the transfer date), rejects it, or later reverses
--    it (status and MRR go back). A Lead's own transfer is confirmed straight away.
--  - Contractions from the months CS managed the lab are logged as Contraction entries, as before.
-- labs.status is free text (no check constraint), so 'Transferred' needs no schema change there.
-- Existing rows are untouched: every current Churned entry stays a churn.
-- Additive only and safe to re-run. Run once in the Supabase SQL Editor.

alter table public.churn_log drop constraint if exists churn_log_churn_type_check;
alter table public.churn_log add constraint churn_log_churn_type_check
  check (churn_type in ('Churned', 'Contraction', 'Transferred'));

do $$ begin
  alter table public.churn_log add constraint churn_log_transfer_no_loss_check
    check (churn_type <> 'Transferred' or (coalesce(mrr_lost, 0) = 0 and coalesce(current_mrr, 0) = 0));
exception when duplicate_object then null; end $$;

-- The Lead-only steps now cover a transfer exactly as they cover a full churn.
create or replace function public.churn_log_lead_actions()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or private.is_lead_or_admin() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.churn_type in ('Churned', 'Transferred') and new.confirmation <> 'pending' then
      raise exception 'A churn or transfer needs a CSM Lead to confirm it — log it as a request.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    -- A CSM may turn an entry back into a request (pending), or turn their own request into a Contraction (which needs no
    -- confirmation). Anything else that changes the confirmation is a Lead's.
    if new.confirmation is distinct from old.confirmation
       and new.confirmation <> 'pending'
       and not (old.confirmation = 'pending' and new.churn_type = 'Contraction' and new.confirmation = 'confirmed') then
      raise exception 'Only a CSM Lead can confirm, reject or reverse a churn or transfer.' using errcode = '42501';
    end if;
    if new.confirmation = 'confirmed' and new.churn_type in ('Churned', 'Transferred')
       and new.churn_type is distinct from old.churn_type then
      raise exception 'A churn or transfer needs a CSM Lead to confirm it.' using errcode = '42501';
    end if;
    return new;
  else
    if old.churn_type in ('Churned', 'Transferred') and old.confirmation = 'confirmed' then
      raise exception 'Only a CSM Lead can delete a confirmed churn or transfer.' using errcode = '42501';
    end if;
    return old;
  end if;
end;
$$;
revoke execute on function public.churn_log_lead_actions() from public, anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('0058', 'lab_transfers') on conflict (version) do nothing;
