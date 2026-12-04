-- Churn Report rebuild (decision Dec 4 2026). Churn and contraction become their own section: every entry is an EVENT
-- (a lab can have many, none overwrites another), entered by hand in Financial Reports → Churn Report or on the lab page,
-- plus an automatic Contraction when a purchased feature is marked Lost after Purchase.
--
-- A full Churn logged by a plain CSM is only a REQUEST ('pending') until a CSM Lead / Manager / Admin confirms it; only then
-- does the app set the lab to Churned and its MRR to 0. A Lead can reject it (with a reason) or later reverse a confirmed
-- churn (status and MRR go back). A Lead's own churn and every Contraction are confirmed straight away.
--
-- New columns on churn_log (existing rows read as confirmed, manual, with Category / Reason "Not set"):
--   previous_mrr / current_mrr   the lab's (or the module's) MRR before and after, lab's own currency; mrr_lost stays the
--                                impact (= previous − current) so every existing reader keeps working
--   category                     what was lost: Full Lab, a module, User Login / License, Sub Center / Branch, …
--   reason_category              one of the fixed reasons (Pricing / Budget, Competitor, …); `reason` stays as older free text
--   explanation                  the detailed explanation (required for new entries, in the app)
--   recovery_status / recovery_mrr / expected_recovery_date / recovery_remarks   optional recovery tracking
--   confirmation                 pending | confirmed | rejected | reversed (default confirmed)
--   confirmed_by / confirmed_at / reject_reason
--   source                       manual | lost_after_purchase
--   prev_status                  the lab's status before a confirmed churn, so Reverse can put it back
--   parent_event_id              a child lab's churn that was logged together with its parent's
--   module_key / param_name      the feature, for an automatic Lost after Purchase entry
--   created_by / updated_at
-- New table churn_changes: the edit history of each entry (who, when, what changed).
-- A trigger lets only a CSM Lead / Manager / Admin confirm, reject or reverse a churn, or delete a confirmed one.
-- Additive only and safe to re-run. Run once in the Supabase SQL Editor.

alter table public.churn_log add column if not exists previous_mrr numeric;
alter table public.churn_log add column if not exists current_mrr numeric;
alter table public.churn_log add column if not exists category text;
alter table public.churn_log add column if not exists reason_category text;
alter table public.churn_log add column if not exists explanation text;
alter table public.churn_log add column if not exists recovery_status text;
alter table public.churn_log add column if not exists recovery_mrr numeric;
alter table public.churn_log add column if not exists expected_recovery_date date;
alter table public.churn_log add column if not exists recovery_remarks text;
alter table public.churn_log add column if not exists confirmation text not null default 'confirmed';
alter table public.churn_log add column if not exists confirmed_by uuid references public.profiles(id);
alter table public.churn_log add column if not exists confirmed_at timestamptz;
alter table public.churn_log add column if not exists reject_reason text;
alter table public.churn_log add column if not exists source text not null default 'manual';
alter table public.churn_log add column if not exists prev_status text;
alter table public.churn_log add column if not exists parent_event_id uuid references public.churn_log(id) on delete set null;
alter table public.churn_log add column if not exists module_key text;
alter table public.churn_log add column if not exists param_name text;
alter table public.churn_log add column if not exists created_by uuid references public.profiles(id);
alter table public.churn_log add column if not exists updated_at timestamptz not null default now();

do $$ begin
  alter table public.churn_log add constraint churn_log_confirmation_check
    check (confirmation in ('pending', 'confirmed', 'rejected', 'reversed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.churn_log add constraint churn_log_source_check
    check (source in ('manual', 'lost_after_purchase'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.churn_log add constraint churn_log_recovery_status_check
    check (recovery_status is null or recovery_status in ('Not Recoverable', 'In Discussion', 'Recovery Planned', 'Recovered'));
exception when duplicate_object then null; end $$;

create index if not exists churn_log_confirmation_idx on public.churn_log (confirmation);
create index if not exists churn_log_parent_event_id_idx on public.churn_log (parent_event_id);
create index if not exists churn_log_confirmed_by_idx on public.churn_log (confirmed_by);
create index if not exists churn_log_created_by_idx on public.churn_log (created_by);

-- Only a CSM Lead / Manager / Admin may confirm, reject or reverse a full churn, or delete a confirmed one. A plain CSM can
-- only ask (insert it as 'pending'); a Contraction is confirmed by whoever logs it.
create or replace function public.churn_log_lead_actions()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  if auth.uid() is null or private.is_lead_or_admin() then
    return coalesce(new, old);
  end if;
  if tg_op = 'INSERT' then
    if new.churn_type = 'Churned' and new.confirmation <> 'pending' then
      raise exception 'A churn needs a CSM Lead to confirm it — log it as a request.' using errcode = '42501';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    -- A CSM may turn an entry back into a request (pending), or turn their own request into a Contraction (which needs no
    -- confirmation). Anything else that changes the confirmation is a Lead's.
    if new.confirmation is distinct from old.confirmation
       and new.confirmation <> 'pending'
       and not (old.confirmation = 'pending' and new.churn_type = 'Contraction' and new.confirmation = 'confirmed') then
      raise exception 'Only a CSM Lead can confirm, reject or reverse a churn.' using errcode = '42501';
    end if;
    if new.churn_type = 'Churned' and new.confirmation = 'confirmed' and old.churn_type is distinct from 'Churned' then
      raise exception 'A churn needs a CSM Lead to confirm it.' using errcode = '42501';
    end if;
    return new;
  else
    if old.churn_type = 'Churned' and old.confirmation = 'confirmed' then
      raise exception 'Only a CSM Lead can delete a confirmed churn.' using errcode = '42501';
    end if;
    return old;
  end if;
end;
$$;
revoke execute on function public.churn_log_lead_actions() from public, anon, authenticated;

drop trigger if exists churn_log_lead_actions on public.churn_log;
create trigger churn_log_lead_actions
  before insert or update or delete on public.churn_log
  for each row execute function public.churn_log_lead_actions();

-- Edit history of each churn / contraction entry.
create table if not exists public.churn_changes (
  id uuid primary key default gen_random_uuid(),
  churn_id uuid not null references public.churn_log(id) on delete cascade,
  lab_id text not null references public.labs(id) on delete cascade,
  kind text not null,                -- Created, Edited, Confirmed, Rejected, Reversed
  note text,
  changes jsonb,                     -- { field: [before, after] } for an edit
  changed_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists churn_changes_churn_id_idx on public.churn_changes (churn_id);
create index if not exists churn_changes_lab_id_idx on public.churn_changes (lab_id);
create index if not exists churn_changes_changed_by_idx on public.churn_changes (changed_by);
alter table public.churn_changes enable row level security;

drop policy if exists "churn_changes_scoped" on public.churn_changes;
create policy "churn_changes_scoped" on public.churn_changes
  for all to authenticated
  using ((select private.is_lead_or_admin()) or exists (
    select 1 from public.labs l where l.id = churn_changes.lab_id and l.csm_id = (select private.current_profile_id())
  ))
  with check ((select private.is_lead_or_admin()) or exists (
    select 1 from public.labs l where l.id = churn_changes.lab_id and l.csm_id = (select private.current_profile_id())
  ));

insert into supabase_migrations.schema_migrations (version, name)
values ('0056', 'churn_events') on conflict (version) do nothing;
