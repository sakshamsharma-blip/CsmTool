-- Contractions need a CSM Lead's approval too (decision Dec 17 2026). Until now only a full churn and a transfer were
-- requests; a contraction counted as soon as a CSM saved it. From now on EVERY churn_log entry a plain CSM adds is a
-- request ('pending') — churn, contraction or transfer, including the contraction that Lost after Purchase adds on its own —
-- and a CSM Lead / Manager / Admin confirms or rejects it. A Lead's own entry is confirmed straight away.
--
--  - Confirming a contraction changes nothing else: the lab's MRR and status stay as they are (four independent sections).
--  - Only confirmed entries count anywhere (Churn Report, Dashboard churn tiles, Retention KPI) — unchanged.
--  - A CSM can't confirm, reject or reverse anything, and can't delete a confirmed entry of any type (a confirmed contraction
--    is a counted loss; a Lead removes it).
--  - A CSM who edits the amounts, type, date or category of a confirmed contraction must send it back for approval
--    (confirmation 'pending'); recovery fields and the explanation can still be updated on a confirmed entry.
--  - Existing rows are untouched: the contractions already logged stay confirmed.
-- Replaces the trigger function from 0056 / 0058; no table changes. Safe to re-run. Run once in the Supabase SQL Editor.

create or replace function public.churn_log_lead_actions()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or private.is_lead_or_admin() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.confirmation <> 'pending' then
      raise exception 'A churn, contraction or transfer needs a CSM Lead to confirm it — log it as a request.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    -- A CSM may only ever send an entry (back) for approval; confirming, rejecting and reversing are a Lead's.
    if new.confirmation is distinct from old.confirmation and new.confirmation <> 'pending' then
      raise exception 'Only a CSM Lead can confirm, reject or reverse a churn, contraction or transfer.' using errcode = '42501';
    end if;
    if new.confirmation = 'confirmed' and new.churn_type in ('Churned', 'Transferred')
       and new.churn_type is distinct from old.churn_type then
      raise exception 'A churn or transfer needs a CSM Lead to confirm it.' using errcode = '42501';
    end if;
    -- A confirmed contraction keeps its numbers unless it goes back for approval.
    if old.confirmation = 'confirmed' and new.confirmation = 'confirmed' and old.churn_type = 'Contraction'
       and (new.churn_type is distinct from old.churn_type
         or new.churn_month is distinct from old.churn_month
         or new.previous_mrr is distinct from old.previous_mrr
         or new.current_mrr is distinct from old.current_mrr
         or new.mrr_lost is distinct from old.mrr_lost
         or new.category is distinct from old.category
         or new.lab_id is distinct from old.lab_id) then
      raise exception 'Changing a confirmed contraction''s amounts, date, type or category sends it back to a CSM Lead for approval.' using errcode = '42501';
    end if;
    return new;
  else
    if old.confirmation = 'confirmed' then
      raise exception 'Only a CSM Lead can delete a confirmed churn, contraction or transfer.' using errcode = '42501';
    end if;
    return old;
  end if;
end;
$$;
revoke execute on function public.churn_log_lead_actions() from public, anon, authenticated;

insert into supabase_migrations.schema_migrations (version, name)
values ('0059', 'contraction_approval') on conflict (version) do nothing;
