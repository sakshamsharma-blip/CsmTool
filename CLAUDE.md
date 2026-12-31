# CSM 360 (the CSM Tool) — Project Context & Working Rules

This file is here so any Claude session (Cowork, Claude Code, etc.) working in this repo starts
with the same context and follows the same rules. Read it fully before making changes.
**Keep it current:** when a rule, decision, or the state of the product changes, update this file
(and `README.md` if it affects a newcomer's understanding) as part of the same piece of work.

## What this is

- **Product name: CSM 360** (decision Nov 4 2026) — shown in the sidebar, sign-in, page title, consent page and the
  Claude connector (`csm-360`). "CSM GROWTH" (its name from Oct 30 2026) and "CSM Tool" in older notes and code comments mean the same app.

- An internal CrelioHealth tool for Customer Success Managers (CSMs) to track labs (clients):
  adoption of features, collections/MRR, expansion/upsell deals, visits, tasks, lab history.
- Live and in real use — not a prototype. Deployed at `creliocsm360.vercel.app`.
- Repo: `git@github.com:sakshamsharma-blip/CsmTool.git`.
- Still actively being built out and fixed — expect ongoing changes, not a finished product.

## Stack & structure

- Vite + React 19, Supabase (Postgres + Auth + Row Level Security).
- `src/lib/*.js` — data-access functions, one file per table/domain (labs.js, collections.js,
  expansion.js, adoption.js, catalog.js, etc.).
- `src/views/*.jsx` — full pages (LabDetailView, CollectionsView, ExpansionView, etc.).
- `src/components/*.jsx` — shared widgets (modals, drawers, sidebar, top bar).
- `migrations/*.sql` — schema history. Each file is run once, in order, manually in Supabase's
  SQL Editor. **Never edit a migration that's already been run — always add a new numbered file.**
  - `0001_init.sql` is in the repo and creates the base tables (modules, module_params, plans,
    plan_modules, plan_excluded_params, profiles, labs, scope_overrides, param_scope_overrides,
    param_states, pitch_status, collections_items, tasks, activity_log). `profile_emails` and
    `profile_auth_links` come from `0006_identity_linking.sql`.
  - Migrations are run by hand in the SQL Editor; since 0026 each file also records itself in
    `supabase_migrations.schema_migrations`, so the applied list is visible there. The live schema is still
    the final source of truth if the repo and database ever seem to disagree — inspect it directly.

## Supabase

- Project name "CSM console", ref `fviorzjezigvjevlsdrv`, region ap-south-1.
- The same Supabase org also has two unrelated projects (`CSxProduct`, `iiet-staging`) — don't
  mix them up when picking a project ID.
- RLS is the real security boundary (tightened in migration 0012) — per-CSM visibility enforced
  via `private.is_lead_or_admin()` / `private.current_profile_id()` in policies (moved out of `public` by 0035), not just a UI-level role check.
  Any new table needs its own RLS policy written in that same tightened shape.
- If Supabase MCP tools are available in the session, use them to inspect the live schema/data —
  far safer than guessing at what live data looks like. Read-only inspection is fine any time;
  **applying a migration or writing data through MCP only when explicitly asked.**
- Supabase access is configured per Claude surface/session, not shared automatically.

## Core domain rules — how the business logic actually works

- **Money**: `fmtUSD`/`fmtINR` round via `Math.round`; `toINR`/`toUSD`/`nativeCurrency`/
  `fmtMoney(amount, lab.region)` convert between Domestic (INR) and ROW (USD). **Standard (Nov 2026): every amount shows USD first with INR in brackets** — one lab: `fmtMoney(amount, region)` ("$594 (₹55,000)"); a total already summed in INR: `fmtAmount(inr)`; tiles / tight columns: `fmtCompactMoney(inr)` ("$76.0K (₹70.48 L)", `lib/analyticsFormat.js`); chart axes only: `fmtCompactUSDFromINR`. Total MRR / ARR tiles show $ big with ₹ under it (`.tval-sub`; on Total Labs they span two columns). Never show a bare `fmtINR` amount; the only ₹-only text left is segment thresholds (segments are defined in INR) and amount inputs in a lab's own currency. The USD→INR rate is live from Frankfurter (ECB, `lib/fx.js`): fetched on load, cached 6h, re-checked hourly while open, fallback 93, and shown only on the money pages — via `components/FxRate.jsx` (ScopeToggle `aside`) at the right of the My Labs / Team View row on Total Labs, Dashboard, Collections and Financial Reports (not in the top bar, decision Nov 24 2026) (`getUsdInrInfo`). Total Labs has an **MRR %** column after MRR (lab MRR in INR ÷ Total MRR). Labs can be in
  different native currencies — **always convert to INR before summing across labs**.
- `activity_log.source` only accepts `'system'` and `'checkin'` (a DB check constraint) —
  `'manual'` is rejected.
- **Parent/Child billing mode**: "Consolidated" = the parent's own `mrr` is the real number,
  children's are ignored. "Per-Branch" (default) = children's `mrr` summed, parent's own ignored.
  This governs whether a lab's MRR should even be directly editable.
- **Four independent sections (decision Dec 4 2026)**: **Expansion**, **Churn**, **MRR** and **Collections** never update one
  another. Expansion numbers come only from the Expansion tab; Churn only from churn events (below); a lab's **MRR is only what the
  CSM types on Lab Details** (later: synced from an MRR sheet — not built yet; that sync must not overwrite a confirmed churned lab's
  0); Collections only from invoices (later: fetched from a central dashboard — not built yet). The one deliberate link: a churn
  confirmed by a Lead sets the lab's MRR to 0 (and Reverse puts the previous MRR back). Don't add new cross-section side effects.
- **Invoices** (Oct 2026; MRR link removed Dec 4 2026): invoices are recurring — `Monthly` (1), `Quarterly` (3), `HalfYearly` (6),
  `Annual` (12 months) — or a one-off `ProRata`. A recurring invoice covers that many months from its invoice date (`coveredUntil`;
  shown as "Covers … till" and "Billed up to"); its monthly equivalent (`monthlyEquivalent`) is shown for reference only. **Invoices
  never change a lab's MRR** — saving, editing or deleting one (`saveInvoice` / `updateInvoice` / `deleteInvoice` in `lib/invoices.js`)
  only records it (the old "invoice sets / adds to MRR", `invoiceMovesMrr` and `invoiceImpliedMrr` are gone). **Settlement date**
  (`invoices.settlement_date`, 0045, optional): the day a payment settled, latest one for part payments, not in the future; feeds Last
  Payment (`invoiceLastPayment`), not the Collection KPI or aging. Older rows stay empty. **Enter Manually** opens the upload form with
  no PDF, and that form takes an already-collected amount + settlement date. Upload defaults the type from the lab's Payment Cycle
  unless the PDF's "Invoice For …" line says otherwise. Helpers: `INVOICE_TYPES`, `monthlyEquivalent`, `coveredUntil`.
- **Payment reminders** (decision Dec 14 2026, `components/ReminderModal.jsx`, `logCollectionsReminder` / `fetchLatestReminders` /
  `oldestOpenDue` in `lib/collections.js`): "Log Reminder" (Collections page) and "Log Reminder Sent" (a lab's Collections tab) only RECORD
  that someone chased a lab — nothing is sent. A form asks **Sent via** (Call / Email / WhatsApp / Meeting / Other, required), a **note**
  (required), an optional promised payment date, and can create a **follow-up task** ("Payment follow-up", type `collection`, owner = the
  lab's CSM, due in 3 days or on the promised date, optional time; ticked by default and High priority when the lab is Due today / Overdue / Critical).
  Saved as a Lab History entry (kind "Collections Reminder", channel / note / promised date / outstanding in `details`, `csm_id` = who
  logged it) that also reaches the **Account inbox**. Collections has a **Last Reminder** column (date · channel, hover for the note and who;
  grey when it was before the oldest unpaid amount fell due) and a status filter "Past due, not reminded in 7+ days" (Overdue / Critical labs with no reminder in the last 7 days). Reminders don't touch
  invoices, aging, MRR or the Collection KPI. Older reminders have no details and show without a channel.
- **Churn Report** (Financial Reports → Churn Report, second tab; decision Dec 4 2026; migration 0056; `lib/churn.js`,
  `components/ChurnReport.jsx`, `components/ChurnDrawer.jsx`):
  - Every churn / contraction is an **event** in `churn_log` (a lab can have many; none overwrites another): effective date
    (`churn_month`), type (`Churned` = "Churn" / `Contraction`), category (`CHURN_CATEGORIES`: Full Lab, a module, User Login /
    License, Sub Center / Branch, CC Login, Discount Offer, Purchased Feature, … — plus **"Other…" to type a category** (decision Dec 16 2026;
    `churn_log.category` is free text, a typed one reopens as Other + its text), previous / current MRR (lab's own currency), MRR impact `mrr_lost` =
    previous − current (auto), reason (`CHURN_REASONS`, required), detailed explanation (required, 1,000 chars since Dec 17 2026), optional recovery
    (`RECOVERY_STATUSES` Not Recoverable / In Discussion / Recovery Planned / Recovered, recovery MRR, expected date, remarks).
    Edits are kept in `churn_changes` (history in the drawer). Older rows read as confirmed with Category / Reason "Not set".
  - **A full Churn by a plain CSM is a request** (`confirmation = 'pending'`): the lab shows an amber **Churn pending** pill (Total
    Labs — also a Status filter option — and the lab page, with a banner) and nothing else changes. A **CSM Lead / Manager / Admin
    confirms** it (lab → `Churned`, red pill; MRR → 0, snapshot source `churn`) or **rejects** it with a reason; later a Lead can
    **Reverse** a confirmed churn (status back to `prev_status`, MRR back to the entry's previous MRR). A Lead's own churn is
    confirmed straight away. **Contractions need a Lead's approval too** (decision Dec 17 2026, migration 0059): a plain CSM's
    contraction — Lost after Purchase's included — is a request until a Lead confirms / rejects it; confirming changes nothing
    else (contractions **never touch MRR**), there is no Reverse (a Lead deletes it), no pill on the lab, and a CSM who changes a
    confirmed contraction's amounts / date / type / category sends it back for approval (recovery and explanation stay free). The 13
    contractions logged before stay confirmed. The DB trigger `churn_log_lead_actions` (0056, replaced in 0058 / 0059) enforces the
    Lead-only steps: every CSM insert must be pending, a CSM can't confirm / reject / reverse, and can't delete any confirmed entry;
    a confirmed churn can't be deleted (Reverse first). A Churned lab has no Change Status button.
  - **Inbox → Approvals** (Dec 17 2026; its own Inbox tab, `#/inbox-approvals`, `views/ApprovalsView.jsx` +
    `components/ApprovalsPanel.jsx`): for a Lead / Manager / Admin, **"Waiting for your approval"** — every pending churn / contraction /
    transfer in scope (My Labs / Team View, CSM, Lab Type), read live from `churn_log`, oldest first, ONE CARD PER REQUEST with every
    detail on it (type, lab, CSM, requested by + when, category, effective date, previous / current MRR, impact + %, reason, recovery,
    explanation, child labs, Lost after Purchase source) and **Approve**, **Reject** (asks for a reason), **View full details** (the Churn
    Report's side panel) and **Approve all** (a confirm box with the counts and the total MRR impact; carries on past a failed one and
    names it). A plain CSM sees their own requests there as "Waiting for a CSM Lead" without buttons. The Approvals tab count and the
    sidebar Inbox badge include what's waiting for a Lead (`useInboxUnread(…, isLead)`, `counts.approvals`). New Lab History kinds Contraction Requested / Rejected go to
    the Account inbox.
  - **Churning a parent** with child labs: "All labs" adds one Churned entry per child
    (`parent_event_id`), confirmed / rejected together. A child lab's churn is logged on the child itself. Picking a parent that has child labs **requires** "Which lab?" (decision Dec 4 2026): **All labs** (churn only — the parent + one entry per child), **the parent lab only**, or **one child lab** (the entry is logged on that child, with its MRR as Previous MRR); this replaced the Yes / No "Churn all of them too?" question. **The lab pickers offer only the person's own labs** (a CSM: their own; a Lead / Admin: the CSM picked in Team View, or every lab).
  - Entry points: "+ Add Churn / Contraction" on the report, "Log Churn / Contraction" and Change Status → Churned / Contraction on
    the lab page. **Lost after Purchase** adds a Contraction on its own (a request when a plain CSM did it) (`logLostAfterPurchase`, source
    `lost_after_purchase`, category Purchased Feature, the feature's monthly charge, the reason picked in the stage dialog + the
    comment); a trial / free feature adds nothing.
  - **Only confirmed events count** anywhere (`fetchChurnLog()` returns confirmed; `{ all: true }` adds pending / rejected /
    reversed for the report). Labs are counted once each; MRR adds up every event; amounts → INR before summing.
  - **Full amounts** (decision Dec 16 2026): every amount in the report is written out — "$1,400 (₹1,30,000)", never "$1.4K"
    (`fmtAmount` / `fullUSD` in `ChurnReport.jsx`); only chart axes and the bar labels of the 24-month chart stay short (hover = full).
  - Sub-tabs (session `reports.churnTab`): **Overview** (tiles Churned Labs, Contraction Labs, Churned MRR, Contraction MRR, Total
    MRR Impact, Recovered MRR, Churn Rate = labs churned ÷ labs at the period start, Contraction Rate = contraction MRR ÷ MRR at
    the start via `openingMrrINR` from `lib/kpi.js`, Pending Confirmation — each vs the Compare With year; yearly and quarter-wise
    bar charts that click through; "What is Churn & Contraction?"; quick insights; latest entries), **Lab-wise Churn &
    Contraction** (every entry — Reporting Year also offers **All years** here only (Dec 17 2026) — search / lab / type / status / reason filters — the Type filter narrows only this table, Event Type above narrows the whole report, CSV export, row → drawer, lab name → that lab's timeline),
    **CSM Performance** (per CSM vs the compare year, a **Total** row with labs counted once and a **% of Total Loss** column = the CSM's
    total loss ÷ the team's — Dec 17 2026; click for month-wise, by-year, reasons and entries), **Reason Analysis**
    (donut + ranked table, click → its labs; contraction by category), **Historical Trends** (24 months — every bar labelled with its full amount since Dec 28 2026 —, then one full-width table per row:
    Quarterly year vs year (MRR, Change, Churned labs / Contraction labs for each year), Year on year (Churn / Contraction MRR, Total,
    **Change** vs the year before ▲ red / ▼ green, Recovered, Churned labs, Contraction labs), the same two **by region** (Domestic / ROW),
    CSM × year, CSV). Filters: Reporting Year, Compare With, Quarter, Event Type (+ My Labs / Team View, CSM, Lab
    Type above). An event belongs to the CSM stored on it (the lab's CSM when logged).
  - **Transfer to Support** (decision Dec 17 2026; migration 0058): a lab moved from CS to the Support team is a third entry type,
    `churn_type = 'Transferred'` ("Transfer"), next to Churn and Contraction — **never a churn and never a loss**: `mrr_lost` and
    `current_mrr` are always 0 (DB check), `previous_mrr` = MRR at transfer, `category` = the team ('Support', `TRANSFER_TEAMS`), the
    explanation = the transfer note (required); no reason, no recovery. Same steps as a full churn (`isExit` in `lib/churn.js`): a CSM's
    transfer is a request ("Transfer pending" pill, Total Labs filter option), a Lead / Manager / Admin confirms it (lab status
    **Transferred**, grey pill; MRR → 0 plus an `mrr_snapshot` 0 dated at the transfer day 00:00 IST, source `transfer`, so MRR history
    reads full before and 0 from it), rejects or Reverses it (status + MRR back, that dated snapshot deleted); a Lead's own is confirmed
    at once; the 0056 trigger (replaced in 0058) enforces it; "Which lab?" offers All labs for a transfer too. Entry points: Change
    Status → Transferred, the lab page's "Log Churn / Contraction / Transfer" (a Transferred lab gets "Log Contraction"), the report's
    "+ Add Churn / Contraction / Transfer". Contractions from the CS months are logged as Contractions on the transferred lab and must
    be dated on or before the transfer. In the report: left out of every loss figure (`counted` excludes it), its own **Transferred to
    Support** tile (labs + MRR at transfer, click → its entries), Event Type filter option, rows show "Not a loss". Labs that left before a
    period (churned or transferred) aren't in the churn-rate base. Lab-wise MRR: months after the transfer month are read-only
    ("Transferred"). Labs already marked churned stay churned (owner's decision); to convert one, a Lead Reverses it and marks it Transferred.
- **Churned labs aren't counted** (decision Dec 16 2026, `isChurnedLab` / `countedLabs` / `labCounts` in `lib/labRollup.js`; **Transferred labs
  the same way** since Dec 17 2026 — `isOutOfBook` = Churned or Transferred, also left out of Feedback coverage): a lab with
  status Churned stays LISTED everywhere (red Churned pill) but is left out of every lab COUNT — Total Labs / Dashboard tiles (Total, Parent,
  Child, Active, Inactive — it no longer counts as Inactive — and Lab Health counts), Dashboard's By CSM labs, Financial Reports clients / labs
  (CSM share, location tables, segment count matrix), the Adoption / Expansion Clients tile and KPI's Total Labs / no-check-in list. Feedback
  coverage already left them out. NOT changed: `clientGroups` (KPI Retention and Collection still need the churned labs' data), the Churn
  Report's own "labs at the period start", and money totals (a confirmed churn's MRR is 0 anyway).
- **Lab-wise MRR** (Financial Reports, third tab; decision Dec 16 2026; migration 0057; `lib/monthlyMrr.js`, `components/LabWiseMrr.jsx`):
  - One MRR figure per CLIENT (parent lab) per calendar month in `lab_monthly_mrr` (unique lab + month), typed in INR or USD; the other
    side is converted with the live ECB rate (`getUsdInrInfo`) AT SAVE TIME and stored with it (rate, direction, date, source) — never
    recalculated. It is its own record: it **never changes `labs.mrr`** (four independent sections).
  - Seeded by 0057 for Nov 2026 (each lab's last `mrr_snapshot` before 1 Dec IST) and Dec 2026 (current MRR), rolled up per client by the
    Billing Mode rule; no MRR history exists before 17 Nov 2026, so earlier months start empty and are typed in (owner's decision).
  - Edit: a Lead / Manager / Admin edits every client, a CSM only their own (RLS, same shape as 0056). Optimistic locking: each update must
    set `version` = old + 1 (DB trigger; `saveMonthlyMrr` sends `.eq("version")`), else `MrrConflictError` → "Reload this month". Who / when
    are set by the trigger. Every insert / update / delete writes `lab_monthly_mrr_audit` (trigger only; read-only to people, RLS-scoped);
    optional reason via `change_reason`. **Future months are editable too** (decision Dec 16 2026: 6-month / yearly payments received in
    advance are entered as they come in); the cards still compare the latest STARTED period, and a future period in the Quarterly / Half /
    Yearly view shows only what was entered in advance.
  - Rules: missing month = missing (never 0, never "no change"); % N/A when the base is 0 or missing; period-end = the last started month
    of the period, average = months with a figure (labelled "n/3 mo" when partial); **a client's own change (Trend column, period
    cells, the Increased / Decreased / No Change counts, export %) is measured in its BILLING currency** — USD for ROW, INR for Domestic
    (decision Dec 16 2026: in INR a $4,000 → $4,000 client read −0.3% because the saved rate moved); totals and Net MRR Change summed in INR, USD totals add each month's stored
    USD (never INR + USD). Calendar (Jan–Dec) or Financial (Apr–Mar) year; comparison Monthly (editable cells) / Quarterly / Half Year /
    Yearly (read-only, end + avg + change). Cards (Total Labs, Increased, Decreased, No Change, Net MRR Change) compare the latest started
    period with the previous one (MoM / QoQ / HoH) or the same period last year (YoY) and show the denominator; churned clients are listed
    and in the money but not in the lab counts. Chart: Total (blue), Average per client (green, right axis), Previous Year (grey dashed), gaps
    kept. The table is ONE list, no pages (decision Dec 16 2026), with a count under it. Excel export (`exceljs`, loaded only on export): Summary, Monthly MRR, Quarterly, Half-Yearly, Yearly, Audit History (what RLS
    lets the person see). Session keys `reports.mrr*`. Demo mode keeps saves in memory (starts empty).
  - **Dec 28 2026 additions**: Monthly cells show ▲ / ▼ vs the month before (billing currency, hover for the %); a **Total <year>** column
    after Trend (the year's months added up, INR + USD, sortable). Comparison buttons in Monthly: MoM, YoY and **3-mo / 6-mo / 12-mo avg**
    (rolling: the average of the last N months up to the latest started month vs the N months before — `ROLLING`, `windowEnding` in
    `LabWiseMrr.jsx`). Quarterly / Half / Yearly cells show **end ▲x · avg ▲y**; there, and with the rolling buttons, the Trend column, cards,
    counts and Net MRR Change use the AVERAGE (`avgBased`); plain MoM / YoY stay on period-end. The export carries the same (end + avg %
    columns per period, Total columns).
- **Lab identity, split on purpose**: `labs.id` is the internal primary key, set once at creation,
  referenced by every other table's `lab_id` foreign key — it is never renamed. `labs.lab_code` is
  the separate, freely-editable, user-facing "Lab ID" (unique; case-sensitive at the DB level,
  checked case-insensitively in the UI) — this is what Add Lab, search, and Lab Details actually
  show and let you edit as "Lab ID."
- **Adoption model v2 (Oct 2026) — supersedes the old "in scope" rules below where they conflict.** Every lab
  sees the whole template (no module/parameter "In scope" switches). Per lab, per parameter: **In plan** (=
  Adoption, tracked by rollout status) or **Not in plan** (= Expansion: pitch stages → purchased → rollout).
  Default: In plan when the lab's Plan includes it AND its template category is Adoption (`param_states.in_plan`
  NULL = default). **Scoring = TWO pipelines (decision Oct 30 2026, `ROLLOUT_SCORE` / `PITCH_SCORE` in `lib/adoption.js`)**:
  **Adoption pipeline** = In-plan parameters + purchased add-ons (`param_states.status`, `STATUS_ORDER`): To-Do 0 ·
  In Discussion / Demo 10 · Trial 15 · Onboarding / Setup 35 · Live 1 50 · Live 2 60 · Live 3 70 · Live 4 80 · Adopted 100 ·
  Did Not Meet Requirements 0 · Not Required / Not Applicable left OUT. **Expansion pipeline** = Not-in-plan parameters
  (`pitch_status.status`, `PITCH_STATUSES`): To-Do 0 · Pitching 10 · Trial 15 · **Purchased 100** · Lost in Expansion /
  Lost after Purchase 0 · Not Required / Not Applicable left out. A purchased add-on counts in BOTH (100 in Expansion, its
  rollout in Adoption — it joins the In-plan list at **Onboarding / Setup = 35**, `PURCHASED_START_STATUS`); a lost one only
  in Expansion (0). Each pipeline = weighted avg (params by weight in a module, modules by module weight); **Overall =
  simple average of the two** (just one if the other has nothing counted); **Mandatory** = the same using only Mandatory
  parameters. `computeLabScores` returns `overallPct, adoptionPct, expansionPct, mandatoryPct` (+ the same per module);
  each resolved parameter has `adoptionScore`, `expansionScore` and `score` (the one for the list it's on now). **Both
  pipeline scores are shown wherever performance is measured** (Oct 30 2026): Adoption tab header + module rows, My Portfolio lab
  and module rows + charts (KPIs, band tooltips, module table), Dashboard tiles / By CSM / lab list, Log Check-in snapshot —
  `components/PipelineScores.jsx`, `fmtScore` / `averageScores` in `lib/adoption.js` (a lab with nothing in a pipeline is left
  out of that pipeline's average). A purchased add-on keeps its Expansion 100 while its Adoption score climbs. On the
  Adoption tab the Adoption-pipeline pie says how many of its parameters came from Expansion and their own rollout score
  (`subsetScore`), hover lists tag them "purchased", and "Show details" has a "…of which from Expansion" column. **The
  In-plan list only moves forward** (`statusOptions` / `setParamStatus` in `lib/adoption.js`, used by the Adoption tab
  and Tasks). Since Oct 28 2026 anyone may **skip ahead** (new labs need their current stage set directly) and there
  are **no waiting times** (the 7-day Live steps and the 30-day wait before Adopted were removed). Adopted's comment is
  the adoption note; `param_states.live_started_at` (set when an item first enters any Live step) only feeds My
  Portfolio's Live monitoring ("days in Live");
  Not Required / Not Applicable / Did Not Meet Requirements can be set from any stage; only a CSM Lead / Admin can step
  back (UI-enforced, not a DB trigger). (Expansion "Onboarding / Setup" removed Oct 26 2026; 0040 moved those rows to
  Trial.) **Purchased moves the feature onto the In-plan list** at Onboarding / Setup (data-wise it stays
  `in_plan=false, included=true`).
  Old names (Not Started / In Progress / To Do / Added / Expansion Onboarding) are mapped on read (`normalizeStatus` /
  `normalizePitch`). The Adoption tab header shows Overall · Adoption pipeline · Expansion pipeline · Mandatory, and four pies
  — Overall, Mandatory, Adoption pipeline (In plan + purchased), Expansion pipeline (every Not-in-plan parameter, with a
  Purchased slice) — sliced by stage group (`STAGE_GROUPS` / `EXPANSION_GROUPS` / `stageGroupOf` / `expansionGroupOf`),
  slice = parameter COUNT, centre = that group's score from `computeLabScores`; hover a slice or legend row for the exact
  stages and parameters; "Show details" = count-per-stage table (`components/AdoptionPies.jsx`); plus a stage filter.
  My Portfolio analytics live in `components/PortfolioCharts.jsx`: KPI row, Labs by adoption band, Pitch pipeline and
  Adoption by module (stage-split bars, weakest first, chart/table toggle) — every mark has a hover card with the
  labs / parameters behind it (`lib/useChartTooltip.jsx` + `components/ChartTooltip.jsx`). A "Live monitoring" list
  shows every item in Live 1–4 by lab with how many days it has been in Live (longest first). **Chart colours** (Oct 27 2026) are CSS
  variables defined for light AND dark in `index.css`: To-Do pale blue (`--stg-plan-1`) → Discussion / Trial indigo →
  Onboarding teal → **Live light green** (`--stg-plan-4`) → **Adopted dark green** (`--stg-plan-5`); Not in plan coral
  (`--stg-notin`); closed grey; the Not-in-plan pie uses the orange `--stg-exp-1…3`. Each has a `-ink` label colour.
  Checked for colour-blind separation; Closed sits between Adopted and Not in plan so green and coral never touch. Every change
  on a lab's Adoption tab needs a comment and saves immediately (`param_changes` audit trail; newest comment
  shown under the parameter; click the name for the history). The Adoption tab lives in
  `components/LabAdoptionTab.jsx`. Log Check-in's Adoption Snapshot marks modules and/or parameters as
  *discussed* (`visits.flagged_modules` / `visits.discussed_params`) — it no longer creates follow-up tasks.
- **Engagement** (Oct 2026): every check-in / logged visit must be marked **Proactive** or **Reactive**
  (`visits.engagement`; older rows NULL). Log Check-in's Duration starts at 0 min and the Check-in Type starts unselected and is required (Nov 26 2026); so is the **Sentiment** (no default, required — decision Dec 2 2026; it feeds Lab Health). **Time spent on a lab** = sum of its check-ins' Duration
  (`lib/labEngagement.js`), shown on the lab page header and Lab History tiles with the Proactive/Reactive split.
- **Module docs & training links** (`module_resources`, `components/ModuleResources.jsx`): per MODULE, shared by
  all labs; anyone can add from the Adoption Template or a lab's Adoption tab; the adder or a Lead/Admin can
  edit/remove (DB-enforced).
- "Tasks for Today" (Dashboard / My Portfolio, `components/TasksPanel.jsx`) and the Tasks page both have a lab filter. Since Nov 23 2026 Tasks for Today also cuts long titles / lab names with … and clicking a row opens the same task panel as the Tasks page (`TaskDrawer`; no item-stage dropdown there, that stays on Tasks); the tick box and lab link still do their own thing.
- **Tasks page** (redesigned Oct 30 2026 from a reference layout; migration 0043; `views/TasksView.jsx`,
  `components/TaskDrawer.jsx`, `lib/taskStats.js`):
  - **Task fields**: `status` Open / In Progress / On Hold / Done ("Overdue" / "Due Today" are shown from the due date, not
    stored — `taskStatusLabel`), `priority` High / Medium / Low (default Medium), `source` Manual / Adoption / Expansion,
    `details` (description; `description` is the title), `completed_at`, and `module_key` / `param_name` for item tasks.
    `done` is kept in step with status = Done (`setTaskStatus` / `toggleTaskDone` in `lib/tasks.js`) — the sidebar counter
    and Tasks for Today still read it. Recurring tasks keep "done for today" (`last_done_date`) and have no TAT.
  - **Adoption / Expansion item tasks**: when a parameter gets under way (In plan: In Discussion / Demo … Live 4; Not in plan:
    Pitching, Trial) it gets ONE task (Source Adoption / Expansion, owner = the lab's CSM, NO due date unless one is given).
    The stage-change dialogs offer an optional "Task due date" (`components/TaskDueField.jsx`); otherwise it's added later on
    Tasks. Moving between under-way stages keeps the task (title "<param> — <stage>"); a final stage (Adopted, Purchased,
    Not Required, Lost…) marks it Done; Purchased closes the Expansion task and opens an Adoption one at Onboarding / Setup.
    All via `syncItemTask` / `closeItemTasks`, called from `setParamStatus`, `setParamInPlan` and `applyPitchStageChange`.
    The item's stage can also be changed from the task panel (Related Items).
  - **Sort** (Nov 4 2026): default Newest first, one list by `created_at` with Done folded away; also Oldest first, and Due date, which brings back the groups below. Created column added. **Status** sort (Nov 23 2026; click the Status header, click again for Newest first): Overdue → Due Today → Open → In Progress → On Hold, earliest due first within each.
  - **Fixed widths** (Nov 23 2026): Task and Lab columns are cut with … (full text on hover and in the task panel); dates show without the year when it's this year; TAT column is "2.0d". Fits without sideways scroll at 1440px with the sidebar open.
  - **Due time** (`tasks.due_time`, 0048, optional, only with a due date): set in Add Task and the task panel, shown under the due date and used to order tasks due the same day. **Overdue goes by the time** (decision Nov 23 2026, `taskDueBucket` in `lib/tasks.js`): due today with a time = Overdue once that time has passed, without a time = due all day; the Tasks page, Tasks for Today, tiles and the Task Closure KPI all use it, and the lists re-check every minute. (The connector's `list_tasks` overdue flag is still date-only.) Time can also be set (decision Nov 23 2026) on Log Check-in's next follow-up, a check-in's follow-up when edited from Lab History, Visits & Meetings' Plan a Visit / Edit Planned Visit, and a logged visit's Next Visit (log or edit); the follow-up time is kept on the check-in too (`visits.next_followup_time`, 0049) and copied to its linked task by `syncFollowupTaskForVisit`. Log Check-in action items and the stage-change "Task due date" stay date-only by decision (a time can be added later in the task panel). `addTask` sends `due_time` only when set.
  - **Add Task** popup (`components/AddTaskModal.jsx`, Nov 23 2026): grouped as the task, Who and where (Priority, Assign To, Lab), When (Repeat, date, time); wider (560px). The Dashboard / My Portfolio "+ Add Task" button is green (btn-primary).
  - **Period** (decision Nov 26 2026, `taskPeriod` / `TASK_PERIODS` / `periodNumbers` in `lib/taskStats.js`, session key `tasks.periodKind`): a
    dropdown in the My Labs / Team View row after All CSMs / All Lab Types (`ScopeToggle`'s `extra`; that row's Clear filters resets it; no
    explanation line) — **All time (default)**, This week (Mon–today), Last week, This month, Last month, Last 90 days, Custom. The period picks the
    tasks **created** in it and EVERY number counts only those: all six tiles, TAT by source, status distribution, Overdue Aging, Team TAT Summary and
    Source-wise Completion. Arrows compare with the tasks created in the same number of days just before; All time shows no arrows. The task table
    and its own filters are not affected.
  - **Page**: KPI tiles (Total, Overdue, Due Today, Completed / Avg Resolution TAT / On-time %, all for the period), Resolution TAT by source, status distribution, overdue aging; filters (lab, type, status,
    priority, source, due-date range, search); table grouped Overdue / Due Today / Upcoming / No due date / Done (Done
    collapsed), sortable by due date, tick rows for bulk Mark as Done; Team TAT Summary (Team View, Lead / Admin) and Task
    Source Wise Completion. TAT = completed_at − created_at; on-time = completed on or before the due date.
  - **Side panel**: owner or Lead / Admin can edit title, description, priority, owner, status, due date (or remove it) and
    delete (the due date and time are a draft with **Save / Cancel**, Enter / Esc — decision Dec 14 2026; saving on every
    keystroke turned the first digit of "14" into a saved "01" and the box jumped); anyone who can see the task can comment (`task_updates`, kind comment / event — every change is an activity
    entry). Tabs: Comments & Updates, Activity History, Related Items; plus a timeline. Edit rights are UI-enforced (the
    tasks RLS policy still lets the assigner update too).
  - Sidebar Tasks shows a green unread count of the signed-in person's tasks created since they last opened Tasks
    (`lib/taskNotifications.js`, remembered per browser).
- **Feedback & NPS** (sidebar, `views/FeedbackView.jsx`, `lib/feedback.js`, tables `lab_feedback` / `lab_testimonials`):
  labs give feedback OFFLINE (Google Form, Email, WhatsApp — the sources offered) and the CSM records each response
  manually — NPS 0–10 and/or rating 1–5 (at least one), given by (picked from the lab's POCs, or a new POC added from
  the form), source, comment, optional supporting link. PARENT labs only (child-lab rows count under the parent).
  **Cadence (decision Nov 24 2026)**: every client gives FEEDBACK (a 1–5 rating) once a calendar month and NPS once a calendar quarter; a response with a
  rating counts for its month, one with an NPS score for its quarter (rules in `supabase/functions/_shared/feedbackCoverage.js`, re-exported by
  `lib/feedback.js`, also used by the connector's `feedback_summary`). Coverage leaves out Inactive / Churned clients. The **Report** opens with a
  headline in words (avg NPS vs the period before, detractors, this month's feedback and this quarter's NPS still due), six tiles, NPS-by-quarter
  (6) and rating-by-month (12) trends (`ScaleTrend` in `components/Analytics.jsx`; all filters except dates). Order (Nov 24 2026): headline, tiles,
  NPS breakdown + ratings, the two trends, By CSM, By designation, By lab, and LAST the "Monthly feedback & quarterly NPS" list of clients still
  due (highest MRR first, + Record) — recorded data first, the to-do list after. **Every tile, bar and row clicks through** to Responses (`drill`;
  NPS-group / star filters show as chips). Dates are a preset select (This month, Last 30 days, This quarter, Last quarter, This year, All time,
  Custom). Demo mode has fake responses and 28 testimonials (`buildDemoFeedback` in `lib/demoSeed.js`; saves last until reload).
  **Layout (Nov 24 2026)**: ONE sidebar item (no sub-items, by decision); five tabs on the page — 1. Overview (headline, tiles, NPS breakdown +
  ratings, the two trends, By designation), 2. Lab-wise Report (every client: responses, avg / latest NPS, rating, this month's feedback and this
  quarter's NPS ✓ / Due; "Judge by" Feedback + NPS / Feedback only / NPS only and "Show" Done and due / Done only / Due only; a **Done** section first, then
  **Still due** with + Record; replaces the old By lab + still-due list), 3. CSM Performance
  (avg NPS, feedback coverage and NPS coverage per CSM, then By CSM), 4. Response Details (the responses list + search), 5. Testimonials. The period
  picker is in the header (top right) and applies to every tab. Session keys `feedback.view` (old "report" → Overview), `feedback.labWhat` / `feedback.labState`, `feedback.search`, `feedback.t.*`.
  Opens on Team View for a Lead / Admin (like every scoped screen) and on Overview.
  Lists are newest first, one line per row; clicking a row opens a side panel with the full details and Edit / Delete (`FeedbackDetail`, `TestimonialDetail`).
  **Testimonials** (`components/TestimonialsTab.jsx`, rules + topic list in `supabase/functions/_shared/testimonials.js` re-exported by
  `lib/testimonials.js`, migration 0051): format Video / Written; Written needs a source (Email, WhatsApp, Google Form, or Other + `source_detail` saying what it was —
  decision Nov 24 2026); topics (one or more, saved as keys "group:key"; Product & Module Experience = Overall + a FIXED module list `PRODUCT_TOPICS` (not the template); plus
  Technical & Integration, Customer Support & Service, Implementation & Adoption, Business Impact & Value, Relationship & Brand); optional rating
  1–5 in half steps; status Pending → In Review → Approved → Published; consent Not Requested / Requested / Received; **Approved / Published need
  consent = Received** (UI-enforced). The CSM always comes from the lab. Status changes log to Lab History (`updateTestimonial`). Rows from before
  0051 read as Video with status / consent "Not set". Topic groups start collapsed in the form. Tiles (total, video, written, designations, topics, avg rating, approved / published), charts
  (format, designation split video / written, topic, written by source) all click through; table with ↗ link, 👁 details, ⋮ Edit / Move to / Delete.
- **Check-ins** (sidebar, under Visits & Meetings; `views/CheckinsView.jsx`, rules in `lib/checkinCadence.js`; decision Nov 24 2026): every POC
  with a "Minimum Proactive Check-ins per Month" target. The target also sets the cadence: every 30 ÷ target days, rounded down (**4 = weekly**,
  2 = every 15 days, 1 = monthly). Next due = the POC's last Proactive check-in (Person Contacted matching the name) + that gap; never contacted =
  from the POC's `created_at`. **Once this month's target is met** (decision Dec 28 2026) the POC is "Done for <Mon>" (green), not due before the 1st of
  next month (next due = the later of last + gap and the 1st), out of the Overdue / Due-soon tiles and sorted last. Status Overdue / Due today / In 1–3d / In Nd / Done. Tiles: POCs with a target, Overdue, Due in 3 days, Done this month
  (what the KPI counts — the KPI itself is unchanged, monthly). Filters: search, status, show POCs without a target, sort (most urgent first).
  **Log check-in** opens the normal Log Check-in with the lab + person filled in and Proactive pre-picked, and returns to Check-ins after saving
  (`openLogCheckinFor` in App.jsx, sessionStorage `logcheckin.prefill`, `prefill` prop on `LogCheckinView`). Logging from the lab page counts the same.
- **Inbox** (sidebar, **every CSM since Nov 26 2026** — a CSM sees their own labs (visits RLS already scopes it), a Lead / Manager / Admin the team on
  Team View; `views/InboxView.jsx`, `lib/inbox.js`, migration 0052 `visit_reads`; decision Nov 24 2026): check-ins and logged visits (the `visits` table — not other Lab History), newest first, grouped by lab (3 per lab, "Show all").
  Opening an entry shows everything logged (side panel) and marks it read **for that person** (`visit_reads`, RLS: own rows only). Mark read per
  lab, Mark all read, Mark unread. Filters: search, kind (Check-in / Visit), Everything / Unread only, **check-in sentiment** (the entry's own Positive / Neutral /
  At Risk / Not set) and **lab health** (the lab's Lab Health bucket, shown on each lab card) — two separate filters, **date range** on the check-in date (Today, Yesterday, Last 7 days = default, Last 2 weeks,
  Last 1 month, All dates, Custom), lab, Team View + CSM, Lab Type. Entries created before `INBOX_START` (2026-11-24) count as read, and so does anything
  you logged yourself (`visits.csm_id` = you; for a check-in that's who logged it, for a Visits & Meetings visit the lab's CSM). Sidebar shows the unread count (`useInboxUnread`, refreshed every 5 min). **Hidden unread** (Dec 2 2026): the badge counts every unread entry, but the date range goes by the check-in date, so a backdated check-in can be unread yet filtered out; every inbox then shows a note "N unread entries aren't shown with these filters" with **Show them** (All dates + Unread only, other filters cleared) and **Mark them read**. Mark all read itself still marks only what the filters show.
  **Four inboxes (decision Nov 27 2026)** — plus a fifth tab, **Approvals** (`#/inbox-approvals`, Dec 17 2026, see Churn Report): Inbox stays ONE sidebar item (no dropdown, by decision); on the page, tabs Check-ins & Visits
  (`#/inbox`, the above), **Adoption** (`#/inbox-adoption`), **Expansion** (`#/inbox-expansion`), **Account** (`#/inbox-account`), each with its
  own unread count (`components/InboxTabs.jsx`, `views/InboxUpdatesView.jsx`, `lib/inboxUpdates.js`). The Adoption, Expansion and Account inboxes are ALSO an
  "Inbox" tab on the Adoption, Expansion and Financial Reports pages respectively (`embedded`, same read marks). Nothing new is tracked: they read Lab
  History (`activity_log`) by kind (`UPDATE_SEGMENTS`): Adoption = "Adoption Updated" (In plan stage and In plan ⇄ Not in plan); Expansion = Pitch
  Updated, Expansion Converted, Expansion Update, Expansion Opportunity Added / Updated; Account = MRR Updated, Invoice Uploaded, Plan Changed, Lab
  Reassigned, Status Changed, Billing Mode Changed, Lab Churned, Contraction Logged, Churn Requested, Churn Rejected, Churn Reversed,
  Churn Updated, Feedback Recorded, Collections Reminder. **A new event that should reach an inbox
  must write `activity_log` with one of those kinds (or add its kind there).** Changes by one person on one lab within 10 min are ONE entry
  ("5 adoption updates", `groupBursts`); opening it lists every change and marks them all read (`activity_reads`, 0054, own rows only). Before
  `UPDATES_START` (2026-11-27) and your own changes count as read. The sidebar Inbox badge = the total of all four.
- **POC designation** is a dropdown (`POC_DESIGNATIONS` in `lib/labContacts.js`, `components/DesignationSelect.jsx`,
  with "Other…" to type one); older free-text values are kept until edited. **POCs are always listed in that designation order** (decision
  Nov 26 2026, `sortContacts` / `designationRank`, applied by `fetchLabContacts` / `fetchAllLabContacts`): Owner first … Inventory Manager, then
  unlisted / "Other" designations, then none; same designation by name. A POC added later slots into its place. Used on Points of Contact, Log Check-in
  and the Feedback "+ Add POC".
- **Refresh keeps your place** (Oct 2026): the current screen is in the address bar (`#/tasks`, `#/lab/<id>/<tab>`,
  `#/lab/<id>/<tab>/log-checkin` — `parseHash` / `hashFor` in App.jsx; Back/Forward work), and every screen's filters,
  sorts, searches, sub-tabs and My Labs / Team View choice are kept in sessionStorage per browser tab
  (`lib/useSessionState.js`, keys like `tasks.fLab`; `useScopedCsm(viewer, "<page>")`). New screens / filters should
  use `useSessionState` for anything the user would expect to survive a refresh. Clicking Total Labs in the sidebar
  still clears its search.
- **Team View's CSM dropdown** (and Total Labs' CSM filter) lists only people who have labs (`viewer.csmsWithLabs`,
  `teamNames` from `useScopedCsm`) and, since Dec 28 2026, only ACTIVE ones (disabled in User Management = hidden).
- **InfoTip** (ⓘ) bubbles render in a portal on `<body>` (fixed, flip above near the bottom, long text scrolls), so
  a module row or card can't cut them off.
- **City** (Add Lab / Lab Details) is a type-to-filter dropdown that follows the State (`components/CityPicker.jsx`):
  India from the built-in `lib/indiaCities.js`, other countries from countriesnow.space (`fetchCities` in
  `lib/geography.js`, cached, 6s timeout), always plus cities already on our labs; any typed city is allowed.
  Changing Country / State clears City.
- **Financial Reports** opens on **MRR Breakdown**, the first tab; Churn Report is second, Lab-wise MRR third (Dec 16 2026), then Inbox (the Account inbox, Nov 27 2026) (Nov 23 2026, session key `reports.view`). MRR by Country, by State and by City are three separate full-width tables, one under another (`LocationTable` in `ReportsView.jsx`), each with: Clients, Labs, MRR, % of MRR, ARR (no Avg MRR / client), no paging or sideways scroll; it scrolls down inside the card (max 420px) with the header and a Total row pinned, and has a checkbox filter with search (`components/MultiSelectFilter.jsx`, empty = all; remembered per table). Use MultiSelectFilter for any new tick-several filter.
- **Financial Reports → MRR Breakdown** has Region, Country, State and City filters (each only offers what exists inside the choices
  before it; they narrow every table except CSM share) and
  "MRR by State" / "MRR by City" tables (clients, labs, MRR, % of MRR, avg per client, ARR).
- **SearchSelect** renders its list in a portal on `<body>` (fixed, re-measured every frame while open) so popups
  and scrolling cards can't clip it. Modals scroll when taller than the screen.
- **Adoption Health** (Dashboard; decision Nov 4 2026, was Score Health on Overall): clients by Adoption pipeline score, 75%+ Healthy, 40–74% Needs Push, under 40% At Risk; a client with nothing counted is in no band. Other Overall-based bands (My Portfolio's labs by band, the Dashboard lab rings) are unchanged.
- **Financial Reports → MRR Breakdown** starts with "CSM share of the book": per CSM, clients (parent labs, by the parent's CSM)
  and MRR handled, each as % of the whole company, plus ARR and a Grand Total row (Nov 2026; no lab count). Since Dec 28 2026 only
  ACTIVE CSMs are listed and the % is of what active CSMs handle.
- **Resources** (sidebar, `views/ResourcesView.jsx`, table `resources`): team-wide docs / training links + a
  roll-up of every module's links. Each resource has a **Region** — All / Domestic / ROW (0041); the region filter
  for Domestic or ROW also shows "All regions" resources.
- **Total Labs**: default sort MRR high → low (in INR); columns Lab ID, Lab Name, Type, CSM Name, MRR, MRR %, Segment, Credit Days (Dec 11 2026), Payment Cycle (Dec 28 2026),
  Region, Lab Type, Status, Health, Lab Health (Sentiment), City, State, Country; the first columns stay frozen when scrolling sideways.
  **The Status filter starts on "All except Transferred"** (decision Dec 17 2026; session key `labs.filters.v2`): transferred labs (and transferred
  child labs) are hidden from the list until Status is set to All Status / Transferred; a "N transferred labs hidden · Show" line says so; Clear
  filters goes back to hiding them. Churned labs stay listed. Lab-wise MRR (Financial Reports) still lists transferred clients.
  **Every column can be resized** by dragging its header edge (Nov 26 2026; double-click = default, "Reset column widths" next to Clear all;
  `lib/useColumnWidths.js` + `components/ColResizer.jsx`, remembered per signed-in person in that browser's localStorage); Lab Name starts at 280px. Total Labs keeps this React
  version (`.col-sized`); every OTHER table gets resizable columns automatically:
- **Resizable columns everywhere** (Nov 26 2026, `lib/useResizableTables.js`, mounted once in App.jsx): every table with a one-row header gets a
  drag handle on each header cell (header cells show a divider). A table keeps its automatic layout until dragged; then it switches to fixed widths
  (long text cut with …; cells holding a tick box / button never show …), saved per signed-in person in this browser, per table (key = person +
  screen + header texts) — never shared with anyone else. The last column has no handle and fills the leftover room, so a table always fills its card.
  Double-click a handle = that table back to automatic.
  Skipped: `.col-sized` (Total Labs), `.no-resize`, multi-row / merged headers. Nothing to add for a new table.
- **Pinned table headers** (Nov 26 2026, `lib/useFloatingTableHeads.js`, mounted once in App.jsx): on every screen and side panel, a table's
  header row stays at the top while you scroll through that table, scrolls away at its end, and the next table's header takes over. Done with a
  transform on the header cells (CSS sticky can't escape the sideways-scrolling `.table-scroll` box). Tables already pinning their own header
  (`.rep-scroll`, `.tmpl-list`) are skipped; add `.no-float-head` to opt a table out.
  No Consolidated / Per-Branch label in the list (it lives on the lab's Child Labs tab). Tiles include Needs Attention and At Risk
  (Lab Health) counts; filters include Lab Type and Lab Health.
- **Segments** (Oct 30 2026, `SEG_BANDS` in `lib/format.js`, by MRR in INR): A Enterprise ₹1,00,000+ · B Premium ₹50,000+ · C Advance
  ₹25,000+ · D Standard ₹0–₹24,999 (four bands since Dec 14 2026; E Essential removed). Computed, not stored.
- **Lab Type** (`labs.lab_type`, 0042; `LAB_TYPES` in `lib/labs.js`): Pathology / Radiology / Pathology + Radiology, NULL = not set
  (all existing labs). Required when adding a Parent lab, optional for a Child (carried over from its parent); editable in Lab Details.
  It is NOT `labs.type` (Parent / Child, shown as "Hierarchy" in Lab Details). The Lab Type filter is in `ScopeToggle`
  (`labType` from `useScopedCsm`, remembered per screen) and applied with `filterLabsByLabType` on Dashboard, My Portfolio,
  Collections, Expansion, Visits, Tasks, Financial Reports and Feedback; Total Labs has its own. A child with no type counts as its
  parent's; a Parent stays listed when it or any child matches.
- **Lab Health (Sentiment)** (`supabase/functions/_shared/labHealth.js`, re-exported by `lib/labHealth.js`, so the connector agrees): from each check-in's sentiment (Positive 100 / Neutral 50 / At Risk 0) — **75% the
  last 5, 25% all-time**; ≥75 Healthy, 40–74 Needs Attention, <40 At Risk, none = Not Assessed. Separate from the manual Health
  status set by "Log Health Check".
- **POC designations** (Oct 30 2026): 12 roles — Owner / Founder / Managing Director; Lab Director - Pathology / - Radiology; IT Manager
  / System Administrator; Signing Doctor - Pathology / - Radiology; Laboratory Manager / Technical Manager; Radiology Manager / Imaging
  Center Manager; Front Office / Billing Supervisor; Quality Manager; Finance / Accounts Manager; Inventory Manager. Older wording is kept
  until edited. **Minimum Proactive Check-ins per Month** is a number typed PER POC (`lab_contacts.min_proactive_per_month`, 0042;
  null = no target). **Only a CSM Lead / Manager / Admin sets or changes it** (decision Dec 28 2026): the box is disabled / hidden for a plain CSM
  on Points of Contact, Log Check-in's new POC, Feedback's + Add POC and the Testimonials POC picker (`canSetTarget` on
  `addLabContact` / `updateLabContact`), and the trigger `lab_contacts_target_lead_only` (0060) rejects a CSM insert with a target or a CSM
  update that changes it. Editing a POC writes "Contact Updated" to Lab History with each field old → new (`contactChanges`, `details.changes`). Done this month = the lab's Proactive check-ins in the current month whose Person Contacted matches the POC's name
  (`pocMonthStatus` / `pocCompliance` in `lib/labContacts.js`); shown as done / left on the Points of Contact tab and as a per-CSM
  compliance table on the Dashboard (done is capped at each POC's target).
- **Check-in dates** — back ON from Dec 28 2026 (`ALLOW_BACKDATED_CHECKINS = false` in `lib/dates.js`; it was relaxed in Nov 2026 while earlier data was entered). The rule (Oct 30 2026): Log Check-in, a logged offline visit, and edits to either can only be dated **today or yesterday**
  (`checkinDateBounds` / `isCheckinDateAllowed` in `lib/dates.js`; UI-enforced, no database check). An edit keeps its existing date
  unless the date is changed. Applies to Proactive and Reactive alike; Leads / Admins are not exempt.
- **Dashboard churn tiles** (overall and per CSM): Churn Count, MRR Churned, ARR Churned, MRR Contraction, MRR
  Churn % (= MRR Churned ÷ current Total MRR of the view), from **confirmed** `churn_log` events, by the lab's CSM. A **year picker**
  (Dec 28 2026, session key `dashboard.churnYear`): this year (default), earlier years with events, All time; the By CSM table follows it.
  MRR Churn % always divides by TODAY's Total MRR (owner's choice, no MRR history before Nov 2026).
- Financial Reports hides people with no labs.
- **Adoption vs Expansion (per lab)**: In plan = Adoption (tracked only by rollout status, never pitched);
  Not in plan = Expansion (pitched through To Do → Pitching → In Progress → Added → Not Required, plus the
  terminal Lost in Expansion / Lost after Purchase). The template's category is only the DEFAULT; each lab's
  CSM sets In plan / Not in plan per parameter on the lab's Adoption tab (adoption model v2 above).
- **Rollout status** of an In-plan or purchased parameter: see the Adoption-pipeline ladder above. "Partially Adopted" was
  removed (migration 0018).
- **Mandatory vs Optional** (Adoption Template, per parameter): the lab's *Mandatory* score uses only
  Mandatory parameters; the overall *Adoption score* uses all of them. Both use the same v2 ladder and
  weighting (parameters by parameter weight within a module; modules by module weight).
- **Weights total exactly 100%**: all module weights together, and all parameter weights inside one
  module, must each total exactly 100%. A weight may be **0**. Adding a module that would push the total past 100
  opens "Make room" (other modules pre-reduced proportionally, editable). Parameters can be dragged into order
  (`module_params.sort_order`, saved with Save Changes). Deleting a module keeps its Collections entries (FK set
  null, 0038). Edits are allowed while working (e.g. adding a parameter), but any
  group that isn't 100 shows a red warning with "Rescale to 100%". **Rescale keeps what you touched** (decision
  Oct 26 2026): parameters added or whose weight was changed in the current draft — and, for modules, modules added or
  re-weighted this visit — stay exactly as set (🔒); the untouched ones are scaled in their current ratio to fill the
  rest (`rescaleKeeping` in `lib/catalog.js`; e.g. 40/30/30 + new 20 → 32/24/24/20). It opens an editable preview
  first (parameters apply to the draft; modules apply on Apply). Nothing is rescaled automatically. Only a CSM Lead / Admin can see or edit the template (decision Nov 16 2026: the Template tab and `#/adoption-template` are hidden from CSMs, who are sent to Adoption's analytics; DB: 0024 blocks CSM writes).
- **Pitch-stage changes** (My Portfolio, Tasks → Pitch Reminders, and each lab's own Adoption tab —
  all three go through `applyPitchStageChange` in `lib/pitch.js`, so they always agree) open a confirm
  dialog with a **required** comment, and every change is written to Lab History as a check-in-sourced
  entry and to the parameter's own history (`param_changes`). "Lost in Expansion" only records the outcome (and is not offered once a feature has been bought; a bought feature already at either Lost stage counts as lost — score 0, no charges/rollout). "Lost after Purchase" also asks for a **reason**
  (`CHURN_REASONS`) and adds the feature's charge (its purchase record on the Expansion tab — older purchases: the newest priced
  Collections entry) to the Churn Report as a Contraction (a request for a Lead when a plain CSM did it). It **doesn't change the lab's MRR** (Dec 4 2026).
- **Visits & Meetings = offline visits only** (type "Visit"). A past visit is logged to Lab
  History; a future one is *planned* as a task (`tasks.type = 'planned-visit'`, due on the visit
  date, owned by the lab's CSM). Calls/emails/WhatsApp/notes are logged only via Log Check-in.
- **Log Check-in → Tasks**: each action item becomes a task (`type = 'action-item'`) and the next
  follow-up date becomes a follow-up task. **Auto task titles carry no lab name** (decision Nov 24 2026, `autoTaskTitle` in `lib/tasks.js`; 0053 tidied older ones):
  an action item = its own text, "Follow-up: <reason>", "Planned visit: <purpose>" — the Lab and Type columns show the rest. The follow-up task (the only one carrying `source_visit_id`, so editing the visit keeps
  it in sync). Adoption Snapshot ticks only mark what was *discussed* — they create no tasks.
- **Description boxes** (decision Nov 25 2026): example text sits inside each description / notes box and disappears when you type (`HINTS` in
  `lib/hints.js`, used as the textarea placeholder; a short `.field-hint` line under the main ones). **Notes are required** on Log Check-in, on
  Visits & Meetings' Log Visit / Edit Visit, and when editing a check-in or visit from Lab History; the **reason is required** for churn /
  contraction. Everything else stays optional. UI-enforced; old rows without notes are untouched.
- **Clear filters** (decision Nov 26 2026, `components/ClearFilters.jsx`): every filter row has "✕ Clear filters" — always shown, greyed out
  until a filter is set, then resets that row's filters (not sorts, except Total Labs where it also resets the sort as before). The My Labs / Team
  View row (`ScopeToggle`) has its own for the CSM and Lab Type filters; KPI, the Adoption / Expansion analytics, Inbox (back to Last 7 days),
  Check-ins, Resources, Feedback's Lab-wise Report and every older screen use it too. Tasks for Today's lab filter shows "Clear" only once
  set (tight card header). Any new filter row should add `<ClearFilters active={…} onClear={…} />`.
- **Searchable dropdowns**: every lab picker (parents *and* children), country and state uses
  `components/SearchSelect.jsx` (type to filter). Any new picker should use it too.
- **MRR editing**: any lab (parent or child) can have its own MRR edited in Lab Details. Which
  value is *counted* still follows billing mode — Consolidated = the parent's own MRR, Per-Branch = sum
  of the children. ARR = MRR × 12 everywhere. This manual value is the lab's MRR — nothing else moves it except a confirmed churn (→ 0).
- **Total Labs and Dashboard tiles**: Total Labs, Parent Labs (Clients), Child Labs.
- **Due dates & overdue** (Oct 2026): due date = LAST day to pay = start date + credit days − 1 (`dueDateFor` in
  `lib/dates.js`). Invoice Oct 1 + 7 credit days → due Oct 7; Oct 8 = 1 day overdue. Collections items use the
  same rule from their added date. Migration 0029 shifted existing invoice due dates.
- **Collection status** (decision Dec 14 2026, `labDueSummary` / `collectionStatusFor` / `dueText` / `AGING_COLORS` in `lib/collections.js`):
  each lab's status comes from its OLDEST unpaid invoice or item and that due date — **Paid up** (nothing outstanding, green), **Upcoming**
  (due date still ahead, blue), **Due today** (amber, `--coll-today`), **Overdue** (1–29 days past, orange, `--coll-overdue`), **Critical**
  (30+ days past, red; `CRITICAL_DAYS`). Replaced the old days-late buckets (Current / Due Soon / Overdue / Critical at 45), where an unpaid
  invoice due today read "Current" like a paid-up lab. Collections columns: Lab, Outstanding, Latest Invoice (newest invoice date, paid or not;
  hover for number, total, due date), Next Due Date, Status, Due ("Due in 5 days" / "Due today" / "12 days overdue"), Last Payment, Last Reminder; sorted most overdue first, then due today, then upcoming; tiles Total Outstanding · Overdue Labs · Critical · Due This Week (an
  unpaid amount due today … 6 days ahead). A lab's Collections tab shows the same. The Dashboard's Collections Aging chart uses it too and now
  counts invoices (it used to read only the old manual items). Due today is not counted as Overdue. The connector's `collections_overview`
  gives each open invoice the same status.
- **Collections tabs** (decision Dec 28 2026; ONE sidebar item, four tabs, session key `collections.tab`; rules in `lib/collectionReport.js` (pure,
  tested on their own), screens in `components/CollectionReport.jsx`, page `views/CollectionsView.jsx`). Read only from invoices — nothing new stored,
  no migration, never touches MRR (until the central-dashboard API fills the same invoices). **Lab-wise View**: one row per CLIENT (child labs'
  invoices in the parent's row), one cell per month of the year (Year picker in the scope row, `collections.year`): Paid / Part paid ("$x due") /
  Upcoming / Due today / Overdue / Critical (same status rules as above), **Covered** (months after a Quarterly / Half-Yearly / Annual invoice's own
  month, before the next is due — `coversMonth`; a Monthly covers only its month), **To be raised** (up to the current month, from the client's FIRST
  invoice on record — labs were added in Nov 2026 but invoices go back to Jan — not covered, no invoice; never for Churned / Transferred / Inactive).
  Every amount is in full, **USD big with INR in brackets under it** (owner, Dec 28 2026; `Money` in `CollectionReport.jsx`), never compacted. Avg TAT /
  Credit chip ("12 / 15"; red when over): **TAT = settlement date − invoice date** for fully collected invoices with a settlement date. Tiles: Total
  Billed, Collected (% of billed), Outstanding, Overdue, Due This Week, Avg Collection TAT vs avg credit. Filters: search, status (+ "Has a month to be
  raised"), TAT, payment cycle, segment; sortable; Total row; Excel export. Clicking a month opens its invoices (Log Reminder, Record payment → the
  lab's Collections tab); "To be raised" opens the lab's Collections tab with **Enter Manually pre-filled** (that month, the last invoice's type and
  amounts; sessionStorage `collections.raiseInvoice`, read in LabDetailView). **CSM-wise Summary**: billed vs collected bars, where the clients stand
  today, TAT by settlement month, and a table per active CSM (Coll. % = collected ÷ billed for the year's invoices — separate from the KPI's
  Collection, which goes by due date; Avg TAT / credit; overdue labs; open "Payment follow-up" tasks; **Excellent** 90%+ and within credit · **On
  track** 80%+ and within credit · **At risk** otherwise — `performanceOf`); row click → that CSM's Lab-wise View. **Aging Analysis**: every unpaid
  invoice today (any year) in Not due yet / 1–15 / 16–29 / 30–60 / 61–90 / 90+ days, tiles + by CSM + the invoice list (click to narrow).
  **Follow-ups** = the earlier Collections list, unchanged. **Region → Country → State → City** filters (session `collections.region/country/state/city`, each offering only what exists inside the choices before it, by the client's location) sit above the tabs and narrow all four tabs and their tiles. Demo mode now shows Collections with sample invoices (`buildDemoInvoices`, memory only).
- **Dec 31 2026 batch** (migration 0061):
  - **Collections Lab-wise View**: the first four columns (Lab, CSM, Cycle · Credit, Avg TAT / Credit) stay frozen while scrolling sideways
    (`.cr-frozen` / `.cr-fz0..3`). Credit days are read as a NUMBER (`buildClientRow`; labs map them as text, which once added up to "1.8e+262" /
    Infinity). A Part-paid cell also says how late it is ("Part · $1,089 due · 32 days overdue"), coloured by status; overdue counts from the due date.
  - **Invoices in £ / €** (ROW labs only): the PDF reader picks up £ / € / GBP / EUR ("Pound Sterling", "Euro") and the form has an **Invoice
    Currency** select. Amounts are typed as printed and converted to USD at the ECB rate of the INVOICE DATE (`fetchRateOn` in `lib/fx.js`,
    Frankfurter historical; a weekend uses the last working day), then LOCKED: the invoice stores `orig_currency`, `orig_sub_total`, `orig_total`,
    `orig_collected`, `fx_rate`, `fx_date`. Payments are typed in £ / € and converted at the same rate. A future-dated invoice gets the latest rate,
    `fx_estimated = true` ("est."), and is re-priced at its own date's rate once that date arrives (`repriceEstimatedInvoices`, run when invoices
    load). `INVOICE_CURRENCIES`, `currencySymbol`, `convertAt` in `lib/invoiceRules.js`.
  - **Invoice types** add `Years2`…`Years5` (24–60 months) and **Custom** (years 0–5 + months 0–11, stored `Months:<n>`, max 71); the PDF's
    "Invoice for 2 year(s)" / "24 months" → `Years2`. **Payment Cycle** adds "2 Years"…"5 Years" and Custom (stored "<n> Months"); shown with
    `cycleLabel` ("1 yr 6 mo"). Pickers: `InvoiceTypeSelect` / `PaymentCycleSelect` (`components/PeriodSelect.jsx`).
  - **Credit Days are locked** after a lab is created: only a CSM Lead / Manager / Admin changes them (Lab Details; a CSM sees them read-only with a
    🔒 note); DB trigger `labs_credit_days_lead_only` (0061). Add Lab still sets them.
  - **Lab History** table scrolls sideways and keeps Performed By in view (`.activity-table`, fixed column widths, `no-resize`).
  - **Child lab**: "← Back to Main Lab" opens the parent; the breadcrumb names the parent.
  - **Delete on Expansion → Deals & Purchases** (reason required, logged to Lab History): a Manual deal by its CSM or a Lead
    (`deleteExpansionOpportunity`); a Feature purchase by a Lead / Admin only (`deleteFeaturePurchase` in `lib/pitch.js`) — the purchase record goes
    and the feature returns to **Trial** (param_change "Stage: Purchased → Trial", Adoption task closed, Expansion task at Trial).
  - **Visits & Meetings** notes keep their line breaks, cut to 6 lines with Show more.
  - **MRR by Segment × CSM / Client Count** tables list only active CSMs. **Adoption / Expansion pages** leave out Churned / Transferred clients
    (`liveGroups` in `lib/labRollup.js`, as KPI does).
  - **Feedback & NPS**: the period picker sits in the My Labs / Team View row (with the CSM filter) and offers **Last month**.
- **Adoption Template editing**: changes to a module (name, weight, description) and its parameters (type,
  category, weight, name, description, add/remove) are a DRAFT until "Save Changes"; "Discard" reverts. Plan
  ticks ("Apply Rules"/"Plans") and the module-total Rescale still apply straight away. Modules are ordered by
  `modules.sort_order` (drag ⠿ or ▲▼ in the Module Builder) and labs show them in that order. Module and
  parameter descriptions show as ⓘ on each lab's Adoption tab (keeping the line breaks typed in the template — `InfoTip pre`).
- **Pitch stage comment is mandatory** (every stage change, incl. Mark purchased).
- **Visits & Meetings**: the "Next Visit" on a logged visit becomes a planned visit (Upcoming); planned visits can
  be edited (date, purpose). City column + city filter on both lists.
- **Labs**: `yearly_visits_required` (required when adding a Parent lab, optional for Child). Total Labs has
  Country / State / City type-to-filter dropdowns and a City column.
- **Points of contact** (`lab_contacts`, their own "Points of Contact" tab on the lab page) feed Log Check-in's "Person Contacted"
  (pick or type; a new name can be saved as a POC). **Documents** tab per lab = links only (`lab_documents`).
- Check-in types include **GMeet**. The old "Reports" screen is now **Financial Reports**.
- **Dates**: build `YYYY-MM-DD` strings with `lib/dates.js` (`todayISO`, `addDaysISO`, `daysFromTodayISO`) —
  never `toISOString().slice(0, 10)`, which is UTC and gives yesterday's date in India.
- **Display mode**: Light / System / Dark toggle in the top bar (`lib/theme.js`, saved per browser). Colours must
  come from the CSS variables in `index.css` (`var(--surface)`, `--surface-2/3`, `--text`, …) — never hard-code
  `#fff` or light greys for backgrounds, or that spot stays white in dark mode. Dark values live under
  `:root[data-theme="dark"]`.
- **Plans** are a real named entity, each with a default module/param set. **Renamed to regions Dec 31 2026 (0062, names only)**: Domestic
  (id `starter`), ROW (`growth`), Africa (`advance`), Middle East (`premium`), Europe (`enterprise`) — the ids keep the old tier words. No lab was
  moved: CSMs / Leads put each lab on its right plan with Lab Details → Change Plan (anyone who can see the lab; logged "Plan Changed"). All five
  plans hold the same 9 modules, so a plan change doesn't move scores. **A newly created module joins every Plan** (`handleAddModule` in App.jsx), so its
  Adoption-category parameters default to In plan; a Lead / Admin can untick Plans in "Apply Rules". A lab's Plan only decides each parameter's DEFAULT In plan / Not in plan; the lab's
  CSM can change any parameter (with a comment) without renaming or forking the Plan.
- **Purchasing an Expansion feature** ("Added" stage, or "Mark purchased" on the Adoption tab) asks
  **Priced or Trial** (+ monthly charge if priced), marks it purchased (it stays Not in plan, now tracked by
  rollout status), records the purchase on the **Expansion tab** and logs to Lab History. The feature then shows a "Priced ₹X/mo" or "Trial" tag (Adoption tab, My
  Portfolio); a trial has "Add charges". Neither purchasing nor adding charges changes MRR.
  **Collections is invoice-driven only (Oct 30 2026):** a purchase, added charges or Lost after Purchase never write to
  Collections. They live in `feature_purchases` (0042, `lib/purchases.js`): deal-won date, Priced / Trial, charges-added date,
  Active / Lost + lost date and reason, shown in Expansion → "Features purchased". Purchases made before this still have their
  Collections row, which is only read as a fallback for the charge. The manual "Add item" and trial→chargeable conversion in
  Collections still exist for those older / manual rows.
- **Lab History** (`activity_log`) is meant to capture everything that happens to a lab, whether
  logged manually (a check-in) or as a side effect of any other action anywhere in the app. Long details are cut to 2 lines with
  "Show more" (Dec 28 2026, `ActivityDetails` in `LabDetailView.jsx`) so Performed By stays in view; an entry with `details.changes` lists each
  field old → new.
- **Apply to child labs** (Dec 28 2026, `LabAdoptionTab.jsx` `applyStatusToChildren`): on a PARENT's Adoption tab, an In-plan stage change can
  tick "Apply to child labs (N)" (off by default): the same stage + comment goes to each child where that parameter is In plan / purchased and
  behind that stage (forward-only — a child already there or ahead, Not in plan or lost is skipped and named in the toast). Only the parent gets
  a task: children's changes pass `noNewTask` (`setParamStatus` → `syncItemTask(…, createIfMissing = false)`), an existing child task is still
  updated / closed.
  **Also for Not-in-plan stages and the In plan ⇄ Not in plan switch** (decision Dec 28 2026, `forEachChild` / `pitchToChild` in
  `LabAdoptionTab.jsx`, `childCount` on `PitchStageModal`): a stage goes only to children where the item is Not in plan too and not there yet —
  a child further along the open ladder (To-Do → Pitching → Trial), at a closed stage, purchased or lost is skipped (Lost after Purchase goes only
  to purchased children). **Purchased**: the child gets no purchase record and no charge (`applyPitchStageChange(…, { fromParent })` →
  `markFeatureAdded(…, { fromParent })`, logged "charged on the parent lab"), so Expansion MRR counts it once. **Lost after Purchase**: the
  Contraction is logged on the parent only; a child with its own priced charge is skipped ("mark it on that lab"). The switch skips children
  already on that side and purchased / lost ones. Children get no new task (`setParamInPlan(…, { noNewTask })`).
- **CSM scoping**: a CSM sees only their own labs; a Lead / Manager / Admin **opens on Team View** on every screen
  (decision Nov 25 2026, `useScopedCsm`'s default) and can switch to My Labs or filter by CSM; the choice is remembered per screen for the browser tab. This pattern (`useScopedCsm`) is used consistently across
  Dashboard, My Portfolio, Collections, Expansion, Visits, and Tasks — any new portfolio-wide
  screen should follow it too.

- **Claude connector (MCP)** — **LIVE since Oct 30 2026**: `csm-mcp` is deployed (Supabase OAuth 2.1 server on) and connects
  from claude.ai as "CSM 360" (`https://fviorzjezigvjevlsdrv.supabase.co/functions/v1/csm-mcp`). Redeploy after changing
  the function or `_shared/scoring.js`: `supabase functions deploy csm-mcp --project-ref fviorzjezigvjevlsdrv --use-api`.
  Decision: claude.ai connector, READ-ONLY, each person's own login:
  `supabase/functions/csm-mcp/index.ts` (Supabase Edge Function, `@modelcontextprotocol/server` + `@supabase/server`'s
  `withOAuthProtectedResource` / `withSupabase({ auth: 'user' })`), so every query runs as the signed-in person under RLS.
  Tools only SELECT. Consent page = `src/components/OAuthConsentScreen.jsx` at `/oauth/consent` (App.jsx renders it after
  sign-in; `vercel.json` rewrites `/oauth/*` to the app). **Scoring rules live in `supabase/functions/_shared/scoring.js`**
  (constants, `resolveParam`, `computeLabScores`, `averageScores`, `subsetScore`, `planIncludesParam`, …) — pure JS, no
  imports; `src/lib/adoption.js` and `src/lib/plans.js` re-export from it. Change scoring THERE so the app and the connector
  stay identical. **`how_it_works(topic)`** (Nov 3 2026) explains each number and rule from `_shared/howItWorks.js`: its score
  ladders are built from `scoring.js`, the rest is hand-written, so **when a rule changes in the app, update that file too and
  redeploy**. It explains KPIs and reads the live weights / targets, but returns nobody's KPI score (that calculation lives in
  the app's `lib/kpi.js` and `lib/useKpiData.js`). Setup steps (OAuth server, authorization path, dynamic registration, deploy, add the connector) are in
  README → "Claude connector (MCP)". Adding a write tool later = a new decision (writes must keep the app's rules:
  comments, Lab History, task sync).

- **Client-level scores** (decision Nov 2 2026): every portfolio-wide screen (My Portfolio, Dashboard, Adoption, Expansion, KPI, connector `portfolio_scores`) counts each CLIENT once: each score = the simple average across the parent and its child labs (`groupScores` in `_shared/scoring.js`; `clientGroups` in `lib/labRollup.js`), narrowed to a CSM's own labs when scoped to that CSM; a lab with nothing counted in a score is left out of that average. Parents have a **Lab Overall Adoption** tab (`components/LabOverallAdoptionTab.jsx`): the four scores and pies for the group, by-lab and by-module tables. The parent's own data stays on its Adoption tab.
- **Adoption** (sidebar, one item, `views/AdoptionView.jsx`; Oct/Nov 2026) has tabs Analytics, CSM Performance (Lead / Admin), Module-wise, Template (Lead / Admin only; the Adoption Template, address `#/adoption-template`). **Expansion** (`views/ExpansionView.jsx`) has the same three analytics tabs plus Deals & Purchases (the old screen). Both use `components/PipelineAnalytics.jsx` + `components/Analytics.jsx` (charts) + `lib/useKpiData.js`; Year, Monthly / Quarterly / Half-Yearly / Yearly (`lib/periods.js`, calendar quarters), CSV export. Each page shows only its own pipeline score, the average across clients; Overall and Mandatory are deliberately not offered there because they mix the two pipelines (decision Nov 3 2026; Overall stays on lab pages, My Portfolio and Dashboard). The Change figures (tile, Comparison box, first takeaway, CSM table) compare only clients scored in BOTH periods and say how many (`compareClients`), so a new client doesn't read as a fall; the two period averages shown beside them still cover every scored client.
- **Expansion MRR / ARR** (decision Nov 5 2026, `_shared/expansionRevenue.js`, re-exported by `lib/expansion.js`): only revenue from expansion, never a lab's total MRR. = priced `feature_purchases` from when priced until lost + `expansion_opportunities` at Live from their live date (`expected_live_date`, labelled Live Date once a Manual deal is Live; ignored while in the future), else won date, else added date (decision Dec 3 2026: earlier deals entered late land in their own month). ARR = feature charge × 12 + the deal's own annual value. Trials, Pipeline, Onboarding, Lost add nothing. Not tied to invoices or `labs.mrr`, so it can differ from them. Every Expansion tab shows it instead of total MRR, as at the chosen period's end (`money` in `PipelineAnalytics`); the Adoption page keeps total MRR. **Deals & Purchases** (`components/ExpansionInsights.jsx`, `lib/expansionItems.js`, `views/ExpansionView.jsx`): tiles and charts, then one list. Type **Feature** = from a lab's Adoption tab, once Not in plan at Pitching or beyond (Pitching = Pipeline, Trial = Onboarding, priced purchase = Live, purchased trial = Onboarding, Lost stages = Lost); type **Manual** = added with Add Expansion. Every row edits in `components/ExpansionDrawer.jsx`: Manual fully; a Feature's title and module are read-only, its status is its stage and goes through `PitchStageModal` / `applyPitchStageChange`, it can set an expected live date and description (`pitch_status`, 0047) and change its charge, which moves Expansion MRR only. Owner is always the lab's CSM. Manual deals have a title and module (0046). **Recurring / One-time** (decision Dec 2 2026, migration 0055 `billing_type` / `one_time_value`, `lib/oneTime.js`,
  `components/OneTimeRevenue.jsx`): a Manual deal picks Billing in the form. Recurring = as before. One-time = one value (usually a small service, not a
  module), **never in Expansion MRR or ARR** (stored with monthly / annual 0; `expansionRows` gives it no live revenue). It's dated by its Deal Won Date
  (the form fills in today when left empty) and totalled in the **One-time revenue** tile on Deals & Purchases (the last of 8 tiles, 4 per row; hover lists the deals), with its own small period select (All time,
  This / Last week, This / Last month, Last 90 days, This year Jan–Dec, This financial year Apr–Mar, Custom; session key `expansion.oneTimePeriod`);
  Lost deals are left out, every other status counts. The list has Billing and One-time Value columns and a Billing filter; Analytics shows it only as a
  faint "+ One-time <year>" line under the Expansion MRR tile. Feature purchases are always Recurring. **Expansion Tasks** there is `TasksView` itself with `fixedSource="Expansion"`, so it can't drift from Tasks.
- **Score history**: there is no snapshot table and no scheduled job. A past score = today's `param_states` / `pitch_status` with every later `param_changes` row undone (`lib/scoreHistory.js`), scored by the normal rules with TODAY's template weights and Plans, so changing a weight changes past numbers too. A lab counts only from `labs.created_at`. Any new code that changes a parameter's stage or In plan must keep writing `param_changes` in the formats that file parses.
- **KPI Management** (sidebar, `views/KpiView.jsx`, `lib/kpi.js`, migration 0044 `kpi_settings` / `kpi_csm_targets`; decision Nov 2 2026). Starting weight / target: Adoption 30 / 75, POC Check-in 10 / 90, Retention 20 / 100, Expansion 15 / 70, Collection 15 / 95, Task Closure 10 / 90. Adoption and Expansion = average pipeline score of the clients at period end. POC Check-in = Proactive check-ins done ÷ owed from each POC's monthly minimum (done capped per POC per month; a running month's full minimum counts). Retention = 1 − (confirmed MRR Churned + Contraction in the period) ÷ MRR at the period's start (from `mrr_snapshot`, billing-mode aware, INR). Collection = invoices due in the period so far, plus later ones in the period already fully collected (an early payment counts straight away — decision Dec 11 2026): collected ÷ total, INR. Clicking the Collection tile's "N invoices due · view" (team or CSM) or a client's Collection cell opens the invoices behind it (`CollectionDrawer` in `KpiView.jsx`): counted ones with collected / pending / status, then those due later in the period, not counted yet. Task Closure = the owner's one-off tasks: Done ÷ (Done + past due). With a due date it belongs to the period it's due in (closed early counts straight away, open counts once Overdue — after its due date, or today after its due time); with none it counts in the period it was closed (decision Nov 4 2026), and not while open; recurring left out. **Feedback** (Dec 28 2026, migration 0060 adds `'feedback'` to the `kpi_settings` key check; weight 0 / target 90 to start) = client-months with a feedback rating (1–5, NPS not counted) ÷ client-months owed in the period, live clients only, from the client's `created_at`. **Churned / Transferred labs** (`isOutOfBook`) are left out of the client counts, the client-wise table, Adoption, Expansion, POC Check-in, Feedback and Task Closure (Dec 28 2026); they stay in Retention and Collection. **Disabled CSMs** (`profiles.active = false`) are hidden from KPI (CSM count, scores, scorecard, per-CSM targets — saving targets drops their overrides) and from every Team View CSM dropdown (`viewer.csmsWithLabs` filters them, App.jsx); User Management still lists them. Points = min(actual ÷ target, 100%) × weight; KPI score = points ÷ weights counted × 100, a KPI with nothing to measure is left out. Weights (total exactly 100) and team targets are Lead / Admin editable, with optional per-CSM target overrides; not versioned, so a new target also re-reads past periods. If those tables can't be read, the defaults in `lib/kpi.js` apply. A plain CSM sees only their own report. No photos of people. The sidebar's Planned section (Automation, Settings) was removed.

- **Sidebar icons** (Nov 2026): `components/NavIcons.jsx`, inline SVG glyphs on coloured tiles (`--ic-*` in `index.css`), not emoji. New sidebar items add a glyph there.

## Development workflow rules

1. **Research before writing code.** Ground every change in the actual current code — grep/read
   the real files, and check the live Supabase schema directly when it matters — rather than
   assuming or guessing.
2. **Ask before anything ambiguous or genuinely high-consequence** — schema changes touching a
   primary key, money/financial logic, anything that could corrupt real customer data. Don't ask
   for routine, clearly-scoped changes — just build them and move fast.
3. **Verify before calling anything done.** `npm run build`, `npm run lint` and `npm run test:e2e` should be clean —
   don't introduce new warnings (pre-existing ones in the codebase are fine to leave). Use a
   Playwright smoke pass for anything touching a core flow or the adoption-scoring engine.
4. **Migrations**: one new file per schema change, `migrations/NNNN_description.sql`, sequential
   numbering, never edit an already-run migration. Default is that the file gets run manually in
   Supabase's SQL Editor — only apply it directly via Supabase MCP tools if explicitly asked to.
5. Prefer a migration design that's **provably safe against existing data** over one that merely
   seems likely to work, especially when you can't directly verify what the live data looks like
   — this runs on real customer data, not a sandbox.
6. **Keep the docs current.** Update this file and `README.md` when behaviour, rules, structure or
   status change — don't let them drift from the code.

## Git / commit / deploy rules (confirmed Oct 2026)

- **Default is code changes only.** Write/edit files directly in the repo. Do **not** run
  `git add`, `git commit`, or `git push` unless explicitly asked to, in that specific moment.
- Staging, committing, and pushing is the owner's call — he does it himself unless he says
  otherwise. Approval for one commit/push doesn't carry over to the next.
- Pushing to `main` deploys to Vercel (auto-build on push), so a push is a production release.
  Never push without being told to.
- Claude sessions have no access to Vercel itself (no CLI/connector) and no `gh` CLI; git over SSH
  works from the owner's machine.
- (Historical context: earlier Claude sessions running in a sandboxed cloud container couldn't
  push at all — SSH was blocked. That restriction doesn't apply to a session running directly on
  his own machine, but the "don't commit/push unless asked" rule applies regardless.)

## Where things stand (as of Oct 2026)

- **Fully built & live**: Customer Master (labs, add/list, parent-child hierarchy), Adoption
  Template (seeded from the real module/param catalog), Plans, My Portfolio, Collections
  (invoice upload, Mark Fully Collected, direct MRR editing that
  respects billing mode, Average MRR card), Dashboard, Tasks, Visits & Meetings, Adoption analytics, Expansion (analytics, deal
  tracking with Onboarding/Pipeline/Lost/Live MRR + Live ARR tiles), KPI Management, editable Lab Name and Lab ID.
- **Still conceptual / not real yet**: Zoho Books sync for Collections (currently simulated/
  manual), full Plan CRUD beyond toggling module/param membership. **Support & Tickets** is a sidebar link that opens
  Flow (https://creliohealthflow.vercel.app/, the CS ↔ Product escalation tracker) in a new tab.
- Latest migration: `0062_rename_plans_regional.sql` (plan names → Domestic / ROW / Africa / Middle East / Europe) — **applied Dec 31 2026**,
  with `0061_invoice_periods_fx_credit_days_lock.sql` (invoice types Years2–5 / Months:n, £ / € columns on invoices, Credit Days
  Lead-only trigger) — **applied Dec 31 2026**; 0001–0062 are applied. Before them: `0060_poc_target_lead_only_feedback_kpi.sql` (POC target Lead-only trigger + `feedback` KPI key) — **applied Dec 28 2026**;
  0001–0060 are applied. Also run Dec 28 2026: `scripts/one-off/2026-12-28_delete_six_labs.sql` (deleted 6 unwanted child labs of
  Hrushikesh Shinde — 11520, 2703, 3974, 469, 470, 12851 — with guards; not a migration). Before that: `0059_contraction_approval.sql` (trigger: every CSM entry incl. contractions is a request) — **applied Dec 17 2026**;
  (0057 on Dec 16, 0058 and 0059 on Dec 17 2026.) After 0035 the RLS helpers are `private.current_profile_id()`, `private.is_lead_or_admin()`,
  `private.is_admin()` (not API-exposed) — new policies must call those, not `public.*`. Applied
  migrations are now listed in `supabase_migrations.schema_migrations` — when you run a new file, also add its row
  there (see the note at the top of 0026).
- Leaked-password protection is NOT on — it needs Supabase's Pro plan.
- **Roles**: CSM, CSM Lead (`Lead`), **Manager** (`Manager`, 0050, Nov 23 2026: exactly a Lead's access everywhere, only the label differs — `hasLeadAccess` in `lib/roles.js` and `private.is_lead_or_admin()` in the database both include it; wherever these notes say "Lead / Admin", Manager is included) and Admin. Only the Admin can change a team member's role (UI locks the field; DB trigger in 0021).
- Template weights: 0019 scaled the over-100 groups to 100; 0023 scales any remaining group (Branding
  Solutions, 55%) to exactly 100. Weights are stored with 2 decimals (e.g. 8.47).
- **Reassign CSM** is Lead/Admin only (UI hides it for CSMs; DB trigger in 0024). Besides the button at the bottom of Lab Details, a **Change CSM** button appears in the "CSM Name" row only in Lab Details' Edit mode, for a Lead / Admin (Nov 23 2026); it opens the same dialog, titled "Edit CSM". Nothing about it shows outside Edit mode.
- **Reminders live in the app only** (decision, Oct 2026): Tasks, Dashboard "Tasks for Today" and Pitch
  Reminders. No email or Slack sending — the earlier Email/Slack reminder feature was removed from the code, and
  its `notification_prefs` table was dropped by migration 0027 (applied).
- **Filters & paging**: Tasks (lab/type/status), Collections (lab/aging), Expansion (lab/status), Visits
  (lab) and Lab History (type) have filters; long lists page 25 at a time (`components/Pager.jsx`).
- **Tests**: `npm run test:e2e` runs the Playwright smoke tests in `tests/` against demo mode (no database).

## If you're a different Claude session reading this

If another Claude session (e.g. a Cowork session) might be working on this same repo at the same
time: avoid editing the same files simultaneously, and pull the latest commit before starting so
you're not working from a stale copy.
