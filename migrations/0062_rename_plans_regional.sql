-- 0062 — Dec 31 2026
-- Rename the five plans to regional names (owner's decision Dec 31 2026). Names only:
--   LIMS Starter    → Domestic      (id 'starter')
--   LIMS Growth     → ROW           (id 'growth')
--   LIMS Advance    → Africa        (id 'advance')
--   LIMS Premium    → Middle East   (id 'premium')
--   LIMS Enterprise → Europe        (id 'enterprise')
-- The ids stay as they are (labs.plan_id, plan_modules and plan_excluded_params point at them), so no lab moves plan and
-- nothing about a plan's modules changes. Every plan holds the same 9 modules with nothing excluded, so adoption scores are
-- unaffected. CSMs / Leads move their own labs to the right plan with Lab Details → Change Plan (logged to Lab History).
-- Safe to run more than once.

update public.plans set name = 'Domestic'    where id = 'starter';
update public.plans set name = 'ROW'         where id = 'growth';
update public.plans set name = 'Africa'      where id = 'advance';
update public.plans set name = 'Middle East' where id = 'premium';
update public.plans set name = 'Europe'      where id = 'enterprise';

insert into supabase_migrations.schema_migrations (version, name)
values ('0062', 'rename_plans_regional') on conflict (version) do nothing;

-- Check: should list the five new names with their lab counts.
select p.id, p.name, count(l.id) as labs
from public.plans p left join public.labs l on l.plan_id = p.id
group by p.id, p.name order by p.id;
ra