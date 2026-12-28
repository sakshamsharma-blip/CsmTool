-- One-off data clean-up — Dec 28 2026 (requested for Hrushikesh Shinde's list). NOT a schema migration: run it once in the
-- Supabase SQL Editor, after migration 0060.
--
-- Deletes these 6 CHILD labs, permanently, with everything stored on them (every table's lab_id foreign key cascades):
--   11520  Arunalab Valavanur                     child of 2945 Aruna Labs
--   2703   Central Laboratories Aloor             child of 1247 Central Laboratories
--   3974   Central Speciality Diagnostic Centre   child of 1247 Central Laboratories
--   469    Swasthya Diagnostics                   child of 2390 Swasthya Diagnostics  ← the CHILD only; parent 2390 is kept
--   470    Swasthya Nashik Road                   child of 2390 Swasthya Diagnostics
--   12851  Mujtaba helping foundation             child of 4089 Trulife Diagnostics Centre, Tolichowki Branch.
--
-- What goes with them (checked Dec 28 2026): none has invoices, visits, tasks, POCs, adoption data or Lab-wise MRR; each has
-- its "lab created" Lab History line and MRR snapshot. Lab 469 also has ONE confirmed Contraction (Feb 2026, ₹500,
-- category Interfacing) — deleting it lowers the 2026 Churn Report contraction total by ₹500 (owner's decision: delete).
-- Kept: 2696 Central Speciality Diagnostic Centre Irinjalakuda, 11522 Arunalab Thirukanur, and every parent lab.
--
-- Safety: it runs in one transaction and first checks each lab is EXACTLY the expected one (id, Lab ID, name, parent, CSM,
-- no child labs, no invoices or visits). If anything doesn't match, it stops and nothing is deleted.

begin;

do $$
declare
  expected constant jsonb := '[
    {"id":"11520","code":"11520","name":"Arunalab Valavanur","parent":"2945"},
    {"id":"2703","code":"2703","name":"Central Laboratories Aloor","parent":"1247"},
    {"id":"3974","code":"3974","name":"Central Speciality Diagnostic Centre","parent":"1247"},
    {"id":"469","code":"469","name":"Swasthya Diagnostics","parent":"2390"},
    {"id":"470","code":"470","name":"Swasthya Nashik Road","parent":"2390"},
    {"id":"12851","code":"12851","name":"Mujtaba helping foundation","parent":"4089"}
  ]';
  e jsonb;
  n int;
  deleted int;
begin
  for e in select * from jsonb_array_elements(expected) loop
    select count(*) into n
      from public.labs l join public.profiles p on p.id = l.csm_id
     where l.id = e->>'id' and l.lab_code = e->>'code' and l.name = e->>'name' and l.parent_id = e->>'parent'
       and l.type = 'Child' and p.name = 'Hrushikesh Shinde';
    if n <> 1 then
      raise exception 'Lab % (%) is not the expected child lab — nothing deleted.', e->>'code', e->>'name';
    end if;
    if exists (select 1 from public.labs c where c.parent_id = e->>'id') then
      raise exception 'Lab % has child labs — nothing deleted.', e->>'code';
    end if;
    if exists (select 1 from public.invoices i where i.lab_id = e->>'id')
       or exists (select 1 from public.visits v where v.lab_id = e->>'id') then
      raise exception 'Lab % now has invoices or visits — check it before deleting. Nothing deleted.', e->>'code';
    end if;
  end loop;

  delete from public.labs where id in (select x->>'id' from jsonb_array_elements(expected) x);
  get diagnostics deleted = row_count;
  if deleted <> 6 then
    raise exception 'Expected to delete 6 labs, would delete % — nothing deleted.', deleted;
  end if;
  raise notice 'Deleted 6 child labs: 11520, 2703, 3974, 469, 470, 12851.';
end;
$$;

commit;

-- Check afterwards (should return no rows):
-- select id, lab_code, name from public.labs where id in ('11520','2703','3974','469','470','12851');
