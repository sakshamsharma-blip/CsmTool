-- 0057 — Lab-wise MRR report (decision Dec 16 2026): one MRR figure per CLIENT (parent lab) per calendar month, typed
-- in Financial Reports → Lab-wise MRR, with an audit row for every change.
--
-- lab_monthly_mrr        one row per (lab, month). The person types the amount in INR or USD; the other side is
--                        converted with the app's live ECB rate (Frankfurter) AT SAVE TIME and stored with the row — a
--                        saved month is never recalculated when the rate moves.
--   input_amount / input_currency   what was typed
--   mrr_inr / mrr_usd               both sides, 2 decimals; they must agree with fx_rate (within rounding)
--   fx_rate                         INR per 1 USD; fx_direction = which way it was converted; fx_date / fx_source
--   status                          'seeded' (filled by this migration from MRR history) or 'recorded' (typed)
--   version                         optimistic locking: every update must set version = old version + 1, so two
--                                   people saving the same month can't silently overwrite each other
--   change_reason                   optional note for the latest change (copied into the audit row)
-- lab_monthly_mrr_audit  written ONLY by a trigger (insert / update / delete): previous and new INR / USD, input, FX
--                        details, who, when, reason, version. Nobody can write it directly.
--
-- RLS (same shape as 0056): a CSM Lead / Manager / Admin sees and edits every lab; a CSM only the labs they own.
-- This table does NOT change labs.mrr (four independent sections, decision Dec 4 2026).
--
-- Seed: the months that already have MRR history — November 2026 (each lab's last mrr_snapshot before 1 Dec, IST) and
-- December 2026 (each lab's current MRR) — rolled up per client by the app's Billing Mode rule (no children or
-- Consolidated = the parent's own MRR; Per-Branch = sum of its child labs). There is no MRR history before 17 Nov 2026,
-- so earlier months start empty and are typed in. FX: ECB 2026-11-30 = 92.31 and 2026-12-15 = 92.00.

create table if not exists public.lab_monthly_mrr (
  id uuid primary key default gen_random_uuid(),
  lab_id text not null references public.labs(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  input_amount numeric(14,2) not null check (input_amount >= 0),
  input_currency text not null check (input_currency in ('INR', 'USD')),
  mrr_inr numeric(14,2) not null check (mrr_inr >= 0),
  mrr_usd numeric(14,2) not null check (mrr_usd >= 0),
  fx_rate numeric(12,4) not null check (fx_rate > 0),
  fx_direction text not null check (fx_direction in ('INR_TO_USD', 'USD_TO_INR')),
  fx_date date not null,
  fx_source text not null,
  status text not null default 'recorded' check (status in ('recorded', 'seeded')),
  change_reason text check (char_length(change_reason) <= 500),
  version integer not null default 1 check (version >= 1),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  unique (lab_id, month),
  -- the typed side must be the stored side, and the two sides must agree with the rate (rounding allowed)
  check ((input_currency = 'INR' and input_amount = mrr_inr) or (input_currency = 'USD' and input_amount = mrr_usd)),
  check ((input_currency = 'INR') = (fx_direction = 'INR_TO_USD')),
  check (abs(mrr_inr - mrr_usd * fx_rate) <= fx_rate * 0.01 + 0.01)
);
create index if not exists lab_monthly_mrr_month_idx on public.lab_monthly_mrr (month);
create index if not exists lab_monthly_mrr_created_by_idx on public.lab_monthly_mrr (created_by);
create index if not exists lab_monthly_mrr_updated_by_idx on public.lab_monthly_mrr (updated_by);

create table if not exists public.lab_monthly_mrr_audit (
  id uuid primary key default gen_random_uuid(),
  record_id uuid not null,            -- the lab_monthly_mrr row (kept after a delete)
  lab_id text not null references public.labs(id) on delete cascade,
  month date not null,
  action text not null check (action in ('insert', 'update', 'delete')),
  prev_inr numeric(14,2), prev_usd numeric(14,2),
  new_inr numeric(14,2), new_usd numeric(14,2),
  input_amount numeric(14,2), input_currency text,
  fx_rate numeric(12,4), fx_direction text, fx_date date, fx_source text,
  status text,
  reason text,
  version integer,
  changed_by uuid references public.profiles(id),
  changed_at timestamptz not null default now()
);
create index if not exists lab_monthly_mrr_audit_lab_month_idx on public.lab_monthly_mrr_audit (lab_id, month);
create index if not exists lab_monthly_mrr_audit_changed_by_idx on public.lab_monthly_mrr_audit (changed_by);

-- Who / when / version are set by the database, not trusted from the browser.
create or replace function private.lab_monthly_mrr_stamp()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new.created_by := coalesce(private.current_profile_id(), new.created_by);
    new.updated_by := new.created_by;
    new.created_at := now();
    new.updated_at := now();
    return new;
  end if;
  if new.lab_id is distinct from old.lab_id or new.month is distinct from old.month then
    raise exception 'A month''s MRR can''t be moved to another lab or month.' using errcode = '22023';
  end if;
  if new.version is distinct from old.version + 1 then
    raise exception 'MRR_VERSION_CONFLICT: this month was changed by someone else (now version %).', old.version using errcode = '40001';
  end if;
  new.created_by := old.created_by;
  new.created_at := old.created_at;
  new.updated_by := private.current_profile_id();
  new.updated_at := now();
  return new;
end $$;
revoke execute on function private.lab_monthly_mrr_stamp() from public, anon, authenticated;

drop trigger if exists lab_monthly_mrr_stamp on public.lab_monthly_mrr;
create trigger lab_monthly_mrr_stamp
  before insert or update on public.lab_monthly_mrr
  for each row execute function private.lab_monthly_mrr_stamp();

create or replace function private.lab_monthly_mrr_audit()
returns trigger language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'DELETE' then
    insert into public.lab_monthly_mrr_audit (record_id, lab_id, month, action, prev_inr, prev_usd, status, version, changed_by)
    values (old.id, old.lab_id, old.month, 'delete', old.mrr_inr, old.mrr_usd, old.status, old.version, private.current_profile_id());
    return old;
  end if;
  insert into public.lab_monthly_mrr_audit (record_id, lab_id, month, action, prev_inr, prev_usd, new_inr, new_usd,
    input_amount, input_currency, fx_rate, fx_direction, fx_date, fx_source, status, reason, version, changed_by)
  values (new.id, new.lab_id, new.month, lower(tg_op),
    case when tg_op = 'UPDATE' then old.mrr_inr end, case when tg_op = 'UPDATE' then old.mrr_usd end,
    new.mrr_inr, new.mrr_usd, new.input_amount, new.input_currency, new.fx_rate, new.fx_direction, new.fx_date,
    new.fx_source, new.status, new.change_reason, new.version, coalesce(new.updated_by, new.created_by));
  return new;
end $$;
revoke execute on function private.lab_monthly_mrr_audit() from public, anon, authenticated;

drop trigger if exists lab_monthly_mrr_audit on public.lab_monthly_mrr;
create trigger lab_monthly_mrr_audit
  after insert or update or delete on public.lab_monthly_mrr
  for each row execute function private.lab_monthly_mrr_audit();

alter table public.lab_monthly_mrr enable row level security;
alter table public.lab_monthly_mrr_audit enable row level security;

drop policy if exists "lab_monthly_mrr_scoped" on public.lab_monthly_mrr;
create policy "lab_monthly_mrr_scoped" on public.lab_monthly_mrr
  for all to authenticated
  using ((select private.is_lead_or_admin()) or exists (
    select 1 from public.labs l where l.id = lab_monthly_mrr.lab_id and l.csm_id = (select private.current_profile_id())
  ))
  with check ((select private.is_lead_or_admin()) or exists (
    select 1 from public.labs l where l.id = lab_monthly_mrr.lab_id and l.csm_id = (select private.current_profile_id())
  ));

-- The audit is read-only to people: only the trigger above writes it.
drop policy if exists "lab_monthly_mrr_audit_read" on public.lab_monthly_mrr_audit;
create policy "lab_monthly_mrr_audit_read" on public.lab_monthly_mrr_audit
  for select to authenticated
  using ((select private.is_lead_or_admin()) or exists (
    select 1 from public.labs l where l.id = lab_monthly_mrr_audit.lab_id and l.csm_id = (select private.current_profile_id())
  ));
revoke insert, update, delete on public.lab_monthly_mrr_audit from anon, authenticated;

-- Seed November and December 2026 from the MRR history (see the note at the top). Existing rows are left alone.
insert into public.lab_monthly_mrr (lab_id, month, input_amount, input_currency, mrr_inr, mrr_usd, fx_rate, fx_direction, fx_date, fx_source, status)
with months(month, cutoff, rate, fx_date) as (
  values (date '2026-11-01', timestamptz '2026-12-01 00:00+05:30', 92.31::numeric, date '2026-11-30'),
         (date '2026-12-01', timestamptz '2027-01-01 00:00+05:30', 92.00::numeric, date '2026-12-15')
),
lab_val as (   -- each lab's own MRR at the month's end, in its own currency
  select m.month, l.id, l.type, l.parent_id,
    case when m.month = date '2026-12-01' then l.mrr else s.mrr end as v,
    case when m.month = date '2026-12-01' then l.region else coalesce(s.region, l.region) end as region
  from months m
  cross join public.labs l
  left join lateral (
    select ms.mrr, ms.region from public.mrr_snapshot ms
    where ms.lab_id = l.id and ms.logged_at < m.cutoff
    order by ms.logged_at desc limit 1
  ) s on true
  where (m.month = date '2026-12-01' and l.mrr is not null) or s.mrr is not null
),
members as (   -- the labs whose MRR counts for each client (Billing Mode rule)
  select m.month, p.id as client_id, v.v, v.region
  from months m
  join public.labs p on p.type = 'Parent'
  join lab_val v on v.month = m.month and (
    case when not exists (select 1 from public.labs c where c.type = 'Child' and c.parent_id = p.id)
           or p.billing_mode = 'Consolidated'
         then v.id = p.id
         else v.type = 'Child' and v.parent_id = p.id end)
),
client as (
  select mb.month, mb.client_id, m.rate, m.fx_date, p.region as parent_region,
    round(sum(case when mb.region = 'ROW' then mb.v * m.rate else mb.v end), 2) as inr,
    round(sum(case when mb.region = 'ROW' then mb.v else mb.v / m.rate end), 2) as usd
  from members mb join months m on m.month = mb.month join public.labs p on p.id = mb.client_id
  group by 1, 2, 3, 4, 5
)
select client_id, month,
  case when parent_region = 'ROW' then usd else inr end,
  case when parent_region = 'ROW' then 'USD' else 'INR' end,
  inr, usd, rate,
  case when parent_region = 'ROW' then 'USD_TO_INR' else 'INR_TO_USD' end,
  fx_date, 'ECB (Frankfurter) ' || to_char(fx_date, 'YYYY-MM-DD') || ', seeded from MRR history', 'seeded'
from client
on conflict (lab_id, month) do nothing;

insert into supabase_migrations.schema_migrations (version, name)
values ('0057', 'lab_monthly_mrr') on conflict (version) do nothing;
