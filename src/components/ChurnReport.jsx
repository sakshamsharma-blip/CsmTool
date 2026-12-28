import { useEffect, useMemo, useState } from "react";
import { SUPABASE_CONFIGURED } from "../supabaseClient";
import { useSessionState } from "../lib/useSessionState";
import { useChartTooltip } from "../lib/useChartTooltip";
import { TipCard } from "./ChartTooltip";
import { Card, Donut } from "./Analytics";
import ChurnDrawer from "./ChurnDrawer";
import SearchSelect from "./SearchSelect";
import ClearFilters from "./ClearFilters";
import Paginated from "./Pager";
import InfoTip from "./InfoTip";
import { fmtMoney, fmtAmount, fmtUSD, toINR, toUSD } from "../lib/format";
import { fmtCompactUSDFromINR, downloadCsv } from "../lib/analyticsFormat";
// Full amounts everywhere in the report — "$1,400 (₹1,30,000)", not "$1.4K" (decision Dec 16 2026). Only chart axes, and the
// labels on top of bars in the 24-month chart, stay short so they don't overlap; hovering a bar shows the full amount.
const fullUSD = (inr) => fmtUSD(toUSD(inr || 0, "Domestic"));
import { labSelectOptions } from "../lib/selectOptions";
import { todayISO } from "../lib/dates";
import { fetchAllMrrSnapshots } from "../lib/labs";
import { openingMrrINR } from "../lib/kpi";
import {
  fetchChurnLog, ensureDemoChurn, addChurnEvent, updateChurnEvent, confirmChurn, rejectChurn, reverseChurn, deleteChurnEvent,
  churnTotals, transferTotals, savedMessage, confirmMessage, updatedMessage, churnTypeLabel, churnWhy, quarterOf, isCounted, isExit, CHURN_REASONS, CONFIRMATION_LABEL,
} from "../lib/churn";

const C_CHURN = "var(--stg-plan-2)";
const C_CONTRACTION = "var(--stg-exp-2)";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const QUARTERS = ["Q1", "Q2", "Q3", "Q4"];
const TABS = [["overview", "Overview"], ["labwise", "Lab-wise Churn & Contraction"], ["csm", "CSM Performance"], ["reasons", "Reason Analysis"], ["trends", "Historical Trends"]];

// The window a year (and optional quarter) covers.
function windowOf(year, quarter) {
  if (!quarter) return { start: `${year}-01-01`, end: `${year}-12-31`, label: String(year) };
  const q = Number(quarter.slice(1));
  const sm = (q - 1) * 3 + 1, em = sm + 2;
  const last = new Date(year, em, 0).getDate();
  return { start: `${year}-${String(sm).padStart(2, "0")}-01`, end: `${year}-${String(em).padStart(2, "0")}-${last}`, label: `${quarter} ${year}` };
}
const inWin = (e, w) => e.effectiveDate >= w.start && e.effectiveDate <= w.end;
const pctChange = (cur, prev) => (prev ? ((cur - prev) / prev) * 100 : null);

// More loss is worse: an increase shows red ▲, a fall green ▼.
function Delta({ cur, prev }) {
  const p = pctChange(cur, prev);
  if (p == null) return null;
  const r = Math.round(p);
  const color = r > 0 ? "var(--bad)" : r < 0 ? "var(--ok)" : "var(--text-dim)";
  return <b style={{ color, whiteSpace: "nowrap" }}> {r > 0 ? "▲ +" : r < 0 ? "▼ " : "– "}{r}%</b>;
}

function ChurnTile({ label, value, sub, tone, onClick, bind }) {
  const money = typeof value === "string" && value.match(/^(.*?) (\(₹.*\))$/);
  return (
    <div className={`stile an-tile churn-tile${tone ? ` churn-tile-${tone}` : ""}${onClick ? " an-click" : ""}`} onClick={onClick} {...(bind || {})}
      role={onClick ? "button" : undefined}>
      <div className="slabel">{label}</div>
      <div className="sval">{money ? <>{money[1]}<span className="tval-sub">{money[2]}</span></> : value}</div>
      {sub && <div className="an-tile-sub">{sub}</div>}
    </div>
  );
}

// Bars of churn and contraction MRR (INR) per period. `stacked` piles contraction on churn; otherwise side by side.
// `items` = [{ key, label, churn, contraction, onClick, tip }].
function LossBars({ items, stacked, bind }) {
  // Many bars (months) get a wider drawing so labels keep their size in a full-width card.
  const W = items.length > 8 ? 1100 : 520, H = 220, L = 56, R = 10, T = 22, B = 26;
  const max = Math.max(1, ...items.map((it) => (stacked ? it.churn + it.contraction : Math.max(it.churn, it.contraction))));
  const y = (v) => T + (1 - v / max) * (H - T - B);
  const band = (W - L - R) / Math.max(items.length, 1);
  const bw = Math.min(stacked ? 46 : 26, band * (stacked ? 0.55 : 0.32));
  const ticks = [0, max / 2, max];
  const has = items.some((it) => it.churn + it.contraction > 0);
  return (
    <div>
      <div className="modseg-legend"><span><i style={{ background: C_CHURN }} />Churn MRR</span><span><i style={{ background: C_CONTRACTION }} />Contraction MRR</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={items.map((it) => `${it.label}: churn ${fullUSD(it.churn)}, contraction ${fullUSD(it.contraction)}`).join("; ")}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
            <text x={L - 6} y={y(t)} textAnchor="end" dominantBaseline="central" fontSize="10" fill="var(--text-faint)">{fmtCompactUSDFromINR(t)}</text>
          </g>
        ))}
        {items.map((it, i) => {
          const cx = L + band * i + band / 2;
          const total = it.churn + it.contraction;
          return (
            <g key={it.key} onClick={it.onClick} style={{ cursor: it.onClick ? "pointer" : undefined, outline: "none" }} {...(bind && it.tip ? bind(it.tip) : {})}>
              <rect x={cx - band / 2} y={T} width={band} height={H - T - B} fill="transparent" />
              {stacked ? (
                <>
                  <rect x={cx - bw / 2} y={y(it.churn)} width={bw} height={Math.max(0, H - B - y(it.churn))} fill={C_CHURN} rx="2" />
                  <rect x={cx - bw / 2} y={y(total)} width={bw} height={Math.max(0, y(it.churn) - y(total))} fill={C_CONTRACTION} rx="2" />
                </>
              ) : (
                <>
                  <rect x={cx - bw - 1} y={y(it.churn)} width={bw} height={Math.max(0, H - B - y(it.churn))} fill={C_CHURN} rx="2" />
                  <rect x={cx + 1} y={y(it.contraction)} width={bw} height={Math.max(0, H - B - y(it.contraction))} fill={C_CONTRACTION} rx="2" />
                </>
              )}
              {total > 0 && <text x={cx} y={y(stacked ? total : Math.max(it.churn, it.contraction)) - 6} textAnchor="middle" fontSize={items.length > 12 ? 9 : 10} fontWeight="700" fill="var(--text)">{fullUSD(total)}</text>}
              <text x={cx} y={H - 8} textAnchor="middle" fontSize="10.5" fill="var(--text-dim)">{it.label}</text>
            </g>
          );
        })}
      </svg>
      {!has && <div className="an-empty">No churn or contraction in this range.</div>}
    </div>
  );
}

// Financial Reports → Churn Report (decision Dec 4 2026). Everything here comes from the churn events alone; only confirmed
// events count in totals. `labs` is already narrowed by Lab Type; `scopeCsm` narrows to one CSM (null = the whole team).
export default function ChurnReport({ allLabs, labs, scopeCsm, scopeLabel, viewer, idByName, onOpenLab, onPatchLab, showToast }) {
  const thisYear = Number(todayISO().slice(0, 4));
  const [tab, setTab] = useSessionState("reports.churnTab", "overview");
  const [year, setYear] = useSessionState("reports.churnYear", thisYear);
  const [compareYear, setCompareYear] = useSessionState("reports.churnCompare", thisYear - 1);
  const [quarter, setQuarter] = useSessionState("reports.churnQuarter", "");
  const [fType, setFType] = useSessionState("reports.churnType", "");
  const [fStatus, setFStatus] = useSessionState("reports.churnStatus", "");
  const [fLab, setFLab] = useSessionState("reports.churnLab", "");
  const [search, setSearch] = useSessionState("reports.churnSearch", "");
  const [fReason, setFReason] = useSessionState("reports.churnReason", "");
  const [fRowType, setFRowType] = useSessionState("reports.churnRowType", ""); // the Lab-wise table's own Type filter
  // "All years" in Reporting Year — offered on the Lab-wise tab only, where it lists every year's entries (Dec 17 2026).
  // The other tabs always need one year to compare, so they keep using `year`.
  const [listAll, setListAll] = useSessionState("reports.churnAllYears", false);
  const allYears = listAll && tab === "labwise";
  const [pickedCsm, setPickedCsm] = useSessionState("reports.churnCsm", "");

  const [events, setEvents] = useState([]);
  const [snaps, setSnaps] = useState([]);
  const [loading, setLoading] = useState(SUPABASE_CONFIGURED);
  const [error, setError] = useState(null);
  const [drawer, setDrawer] = useState(null); // { event } | { adding: true }
  const [timelineLab, setTimelineLab] = useState(null);
  const [saving, setSaving] = useState(false);
  const { bind, tooltip } = useChartTooltip();

  const isLead = viewer.isHead;
  const actorId = idByName?.[viewer.myName] || idByName?.[viewer.currentCSM] || null;

  async function load() {
    if (!SUPABASE_CONFIGURED) ensureDemoChurn(allLabs);
    setError(null);
    try {
      const [ev, sn] = await Promise.all([fetchChurnLog({ all: true }), SUPABASE_CONFIGURED ? fetchAllMrrSnapshots().catch(() => []) : []]);
      setEvents(ev); setSnaps(sn);
    } catch (err) { setError(err.message || "Failed to load the churn report."); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const labsById = useMemo(() => Object.fromEntries(allLabs.map((l) => [l.id, l])), [allLabs]);
  const inTypeSet = useMemo(() => new Set(labs.map((l) => l.id)), [labs]);
  const nameById = useMemo(() => Object.fromEntries(Object.entries(idByName || {}).map(([n, id]) => [id, n])), [idByName]);
  // An event belongs to the CSM responsible when it happened (falling back to the lab's CSM today).
  const csmOf = (e) => nameById[e.csmId] || labsById[e.labId]?.csm || "—";

  const scoped = useMemo(() => events.filter((e) => inTypeSet.has(e.labId) && (!scopeCsm || csmOf(e) === scopeCsm)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [events, inTypeSet, scopeCsm, nameById, labsById]);
  const typed = scoped.filter((e) => !fType || e.churnType === fType);
  // Loss figures use churn and contraction only: a transfer to Support is never revenue lost (Dec 17 2026). Transfers are
  // listed with the other entries and have their own tile.
  const counted = typed.filter((e) => isCounted(e) && e.churnType !== "Transferred");
  const transfersIn = (w) => transferTotals(scoped.filter((e) => inWin(e, w)), labsById);
  const win = windowOf(year, quarter);
  const cmpWin = windowOf(compareYear, quarter);
  const cur = churnTotals(counted.filter((e) => inWin(e, win)), labsById);
  const prev = churnTotals(counted.filter((e) => inWin(e, cmpWin)), labsById);
  const pendingCount = scoped.filter((e) => e.confirmation === "pending" && !e.parentEventId).length;
  const inr = (e) => toINR(e.mrrLost, labsById[e.labId]?.region);

  // Rates against the start of the period: churn rate = labs churned ÷ labs that were customers at the start; contraction
  // rate = contraction MRR ÷ MRR at the start (billing-mode aware, from MRR history, as the Retention KPI does).
  const scopedLabs = useMemo(() => labs.filter((l) => !scopeCsm || l.csm === scopeCsm), [labs, scopeCsm]);
  // Labs that can be picked when adding an entry: a CSM only ever gets their own labs (scopeCsm is always set for them);
  // a Lead / Admin gets the CSM chosen in Team View, or every lab.
  const pickLabs = useMemo(() => allLabs.filter((l) => !scopeCsm || l.csm === scopeCsm), [allLabs, scopeCsm]);
  const snapsByLab = useMemo(() => { const o = {}; snaps.forEach((s) => { (o[s.labId] = o[s.labId] || []).push(s); }); return o; }, [snaps]);
  function rates(w) {
    // Labs that left before the period (churned or transferred to Support) weren't customers of CS at its start.
    const churnedBefore = new Set(events.filter((e) => isCounted(e) && isExit(e.churnType) && e.effectiveDate < w.start).map((e) => e.labId));
    const opening = scopedLabs.filter((l) => (!l.createdAt || l.createdAt.slice(0, 10) <= w.start) && !churnedBefore.has(l.id));
    const openIds = new Set(opening.map((l) => l.id));
    const churned = new Set(counted.filter((e) => inWin(e, w) && e.churnType === "Churned" && openIds.has(e.labId)).map((e) => e.labId)).size;
    const openMrr = openingMrrINR(opening, { allLabs, snapsByLab }, w);
    const contraction = counted.filter((e) => inWin(e, w) && e.churnType === "Contraction").reduce((s, e) => s + inr(e), 0);
    return { churnRate: opening.length ? (churned / opening.length) * 100 : null, contractionRate: openMrr > 0 ? (contraction / openMrr) * 100 : null, opening: opening.length, openMrr };
  }
  const rCur = rates(win), rPrev = rates(cmpWin);

  function openLabwise(patch = {}) {
    if (patch.quarter !== undefined) setQuarter(patch.quarter);
    if (patch.year !== undefined) { setYear(patch.year); setListAll(false); }
    if (patch.type !== undefined) setFType(patch.type);
    if (patch.status !== undefined) setFStatus(patch.status);
    if (patch.reason !== undefined) setFReason(patch.reason);
    setTab("labwise");
  }

  // ---- actions ----
  function applyPatches(patches) { Object.entries(patches || {}).forEach(([id, p]) => onPatchLab?.(id, p)); }
  async function run(fn, ok) {
    setSaving(true);
    try { const res = await fn(); applyPatches(res?.patches); await load(); setDrawer(null); showToast(typeof ok === "function" ? ok(res) : ok); }
    catch (err) { showToast(`⚠ ${err.message}`); }
    finally { setSaving(false); }
  }
  const ctx = { labsById, idByName, actorId, isLead, events };
  const onSave = (form) => (drawer?.event
    ? run(() => updateChurnEvent(drawer.event, form, ctx), updatedMessage)
    : run(() => addChurnEvent(form, ctx), savedMessage(form.churnType, isLead)));
  const onConfirm = (e) => run(() => confirmChurn(e, ctx), confirmMessage(e));
  const onReject = (e, reason) => run(() => rejectChurn(e, reason, ctx), `${churnTypeLabel(e.churnType)} request rejected.`);
  const onReverse = (e) => {
    const note = window.prompt(`Reverse this ${churnTypeLabel(e.churnType).toLowerCase()}? The lab gets back its earlier status and its previous MRR. Add a note (optional):`, "");
    if (note === null) return;
    run(() => reverseChurn(e, note.trim(), ctx), `${churnTypeLabel(e.churnType)} reversed.`);
  };
  const onDelete = (e) => {
    if (!window.confirm(`Delete this ${churnTypeLabel(e.churnType).toLowerCase()} entry?`)) return;
    run(() => deleteChurnEvent(e, ctx), "Entry deleted.");
  };

  if (loading) return <div style={{ padding: 30, textAlign: "center", color: "var(--text-faint)" }}>Loading churn report…</div>;
  if (error) return <div className="error-banner">Couldn't load the churn report — {error}</div>;

  const years = [...new Set([thisYear, thisYear - 1, thisYear - 2, ...events.map((e) => Number(e.effectiveDate.slice(0, 4)))])].sort((a, b) => b - a);
  const filtersActive = !!(quarter || fType || year !== thisYear || compareYear !== thisYear - 1 || allYears);

  // ---- shared pieces ----
  const yearItems = [year - 2, year - 1, year].map((y) => {
    const evs = counted.filter((e) => inWin(e, windowOf(y, "")));
    const t = churnTotals(evs, labsById);
    return { key: y, label: String(y), churn: t.churnedMrr, contraction: t.contractionMrr, onClick: () => openLabwise({ year: y, quarter: "" }),
      tip: <TipCard title={String(y)} rows={[["Churn MRR", fmtAmount(t.churnedMrr)], ["Contraction MRR", fmtAmount(t.contractionMrr)], ["Total", fmtAmount(t.totalMrr)], ["Churned labs", t.churnedLabs], ["Contraction labs", t.contractionLabs]]} /> };
  });
  const quarterItems = QUARTERS.map((q) => {
    const evs = counted.filter((e) => inWin(e, windowOf(year, q)));
    const t = churnTotals(evs, labsById);
    return { key: q, label: q, churn: t.churnedMrr, contraction: t.contractionMrr, onClick: () => openLabwise({ quarter: q }),
      tip: <TipCard title={`${q} ${year}`} rows={[["Churn MRR", fmtAmount(t.churnedMrr)], ["Contraction MRR", fmtAmount(t.contractionMrr)], ["Events", evs.length]]}
        list={evs.slice(0, 6).map((e) => `${labsById[e.labId]?.name || e.labId} · ${churnTypeLabel(e.churnType)}`)} listTitle="Labs" more={evs.length - 6} /> };
  });

  const winCounted = counted.filter((e) => inWin(e, win));
  const sumBy = (keyOf, list = winCounted) => {
    const m = {};
    list.forEach((e) => { const k = keyOf(e) || "Not set"; const g = (m[k] = m[k] || { key: k, events: 0, labs: new Set(), mrr: 0, list: [] }); g.events += 1; g.labs.add(e.labId); g.mrr += inr(e); g.list.push(e); });
    return Object.values(m).sort((a, b) => b.mrr - a.mrr);
  };
  const byCsm = sumBy(csmOf);
  const byReason = sumBy((e) => e.reasonCategory);
  const byCategory = sumBy((e) => e.category, winCounted.filter((e) => e.churnType === "Contraction"));
  const topQuarter = [...quarterItems].sort((a, b) => b.churn + b.contraction - (a.churn + a.contraction))[0];

  const filterRow = (
    <div className="filters" style={{ alignItems: "center" }}>
      <label className="churn-flt">Reporting Year
        <select className="dash-select" value={allYears ? "all" : year} onChange={(e) => { if (e.target.value === "all") setListAll(true); else { setYear(Number(e.target.value)); setListAll(false); } }} aria-label="Reporting Year">
          {tab === "labwise" && <option value="all">All years</option>}
          {years.map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
      </label>
      <label className="churn-flt">Compare With
        <select className="dash-select" value={compareYear} onChange={(e) => setCompareYear(Number(e.target.value))} aria-label="Compare With">{years.filter((y) => y !== year).map((y) => <option key={y} value={y}>{y}</option>)}</select>
      </label>
      <label className="churn-flt">Quarter
        <select className="dash-select" value={quarter} onChange={(e) => setQuarter(e.target.value)} aria-label="Quarter"><option value="">All Quarters</option>{QUARTERS.map((q) => <option key={q} value={q}>{q}</option>)}</select>
      </label>
      <label className="churn-flt">Event Type
        <select className="dash-select" value={fType} onChange={(e) => setFType(e.target.value)} aria-label="Event Type"><option value="">All</option><option value="Churned">Churn</option><option value="Contraction">Contraction</option><option value="Transferred">Transfer</option></select>
      </label>
      <ClearFilters active={filtersActive} onClear={() => { setYear(thisYear); setCompareYear(thisYear - 1); setQuarter(""); setFType(""); setListAll(false); }} />
      <button className="btn btn-primary" style={{ marginLeft: "auto" }} onClick={() => setDrawer({ adding: true })}>+ Add Churn / Contraction / Transfer</button>
    </div>
  );

  return (
    <div>
      <p className="page-sub" style={{ marginTop: 0 }}>
        Labs that churned or reduced their subscription, the MRR lost, why, and recovery — for <b>{scopeLabel}</b>. Labs moved to the Support team are listed as transfers, never as a loss. Entered here by hand (Lost after Purchase adds a contraction on its own); nothing else changes these numbers.
      </p>
      <div className="tabbar churn-subtabs">
        {TABS.map(([k, label]) => (
          <button key={k} className={`tabbtn${tab === k ? " active" : ""}`} onClick={() => setTab(k)}>
            {label}{k === "labwise" && pendingCount > 0 ? ` (${pendingCount} pending)` : ""}
          </button>
        ))}
      </div>
      {filterRow}

      {tab === "overview" && (
        <>
          <div className="churn-tiles">
            <ChurnTile tone="bad" label="Churned Labs" value={cur.churnedLabs} sub={<>vs {prev.churnedLabs} in {compareYear}<Delta cur={cur.churnedLabs} prev={prev.churnedLabs} /></>} onClick={() => openLabwise({ type: "Churned", status: "confirmed" })} />
            <ChurnTile tone="warn" label="Contraction Labs" value={cur.contractionLabs} sub={<>vs {prev.contractionLabs} in {compareYear}<Delta cur={cur.contractionLabs} prev={prev.contractionLabs} /></>} onClick={() => openLabwise({ type: "Contraction", status: "confirmed" })} />
            <ChurnTile tone="bad" label="Churned MRR" value={fmtAmount(cur.churnedMrr)} sub={<>vs {fullUSD(prev.churnedMrr)}<Delta cur={cur.churnedMrr} prev={prev.churnedMrr} /></>} />
            <ChurnTile tone="warn" label="Contraction MRR" value={fmtAmount(cur.contractionMrr)} sub={<>vs {fullUSD(prev.contractionMrr)}<Delta cur={cur.contractionMrr} prev={prev.contractionMrr} /></>} />
            <ChurnTile tone="info" label="Total MRR Impact" value={fmtAmount(cur.totalMrr)} sub={<>ARR {fullUSD(cur.totalMrr * 12)} · vs {fullUSD(prev.totalMrr)}<Delta cur={cur.totalMrr} prev={prev.totalMrr} /></>} />
            <ChurnTile tone="good" label="Recovered MRR" value={fmtAmount(cur.recoveredMrr)} sub={`${cur.recoveredCount} recovered · vs ${fullUSD(prev.recoveredMrr)}`} />
            <ChurnTile label="Churn Rate" value={rCur.churnRate == null ? "—" : `${rCur.churnRate.toFixed(1)}%`} sub={<>of {rCur.opening} labs at the start · {compareYear}: {rPrev.churnRate == null ? "—" : `${rPrev.churnRate.toFixed(1)}%`}</>} />
            <ChurnTile label="Contraction Rate" value={rCur.contractionRate == null ? "—" : `${rCur.contractionRate.toFixed(1)}%`} sub={<>of MRR at the start · {compareYear}: {rPrev.contractionRate == null ? "—" : `${rPrev.contractionRate.toFixed(1)}%`}</>} />
            <ChurnTile tone={pendingCount ? "warn" : ""} label="Pending Confirmation" value={pendingCount} sub={pendingCount ? (isLead ? "Churn / contraction / transfer requests to confirm or reject" : "Waiting for a CSM Lead") : "Nothing waiting"} onClick={pendingCount ? () => openLabwise({ status: "pending" }) : undefined} />
            {(() => { const t = transfersIn(win), tp = transfersIn(cmpWin); return (
              <ChurnTile label="Transferred to Support" value={t.labs} onClick={() => openLabwise({ type: "Transferred", status: "confirmed" })}
                sub={<>MRR at transfer {fmtAmount(t.mrr)} · not a loss · {compareYear}: {tp.labs}</>} />
            ); })()}
          </div>

          <div className="churn-grid">
            <Card title="MRR Loss — Yearly Comparison" info="Confirmed churn and contraction MRR per year, in USD (INR in the hover). Click a year to list its entries.">
              <LossBars items={yearItems} bind={bind} />
            </Card>
            <Card title={`Quarter-wise MRR Loss — ${year}`} info="Churn and contraction MRR per quarter of the reporting year. Click a quarter to list its entries.">
              <LossBars items={quarterItems} stacked bind={bind} />
            </Card>
            <Card title="What is Churn & Contraction?">
              <div className="churn-explain churn-explain-churn">
                <b>Churn</b> <span className="status-pill status-Inactive">Full revenue loss</span>
                <div>The lab stops its CrelioHealth subscription completely. Previous MRR ₹25,000 → current ₹0 = churned MRR ₹25,000. A CSM Lead confirms it; then the lab is marked Churned and its MRR set to 0.</div>
              </div>
              <div className="churn-explain churn-explain-contraction">
                <b>Contraction</b> <span className="status-pill status-AtRisk">Partial revenue loss</span>
                <div>The lab keeps using the software but pays less — a module, branch or logins dropped. Previous ₹50,000 → current ₹30,000 = contraction ₹20,000. The lab's MRR isn't changed.</div>
              </div>
              <div className="churn-explain churn-explain-transfer">
                <b>Transfer</b> <span className="status-pill churn-pill-transfer">Not a loss</span>
                <div>The lab moves from CS to the Support team. Once a CSM Lead confirms it, the lab is marked Transferred and its MRR is 0 from the transfer date, so it leaves CS totals — but it never counts as churn. Contractions from the CS months are logged separately.</div>
              </div>
            </Card>
          </div>

          <Card title="Quick insights" style={{ marginTop: 14 }}>
            <ul className="churn-insights">
              <li>Highest revenue loss: <b>{byCsm[0] ? `${byCsm[0].key} — ${fmtAmount(byCsm[0].mrr)}` : "—"}</b></li>
              <li>Most common reason: <b>{[...byReason].sort((a, b) => b.events - a.events)[0]?.key || "—"}</b></li>
              <li>Quarter with the highest loss: <b>{topQuarter && topQuarter.churn + topQuarter.contraction > 0 ? `${topQuarter.label} ${year} — ${fmtAmount(topQuarter.churn + topQuarter.contraction)}` : "—"}</b></li>
              <li>Biggest contraction category: <b>{byCategory[0] ? `${byCategory[0].key} — ${fmtAmount(byCategory[0].mrr)}` : "—"}</b></li>
              <li>Recovered accounts: <b>{cur.recoveredCount}</b>{cur.recoveredCount ? ` (${fmtAmount(cur.recoveredMrr)})` : ""}</li>
            </ul>
          </Card>

          <EventTable title={`Latest in ${win.label}`} rows={typed.filter((e) => inWin(e, win)).slice(0, 8)} labsById={labsById} csmOf={csmOf}
            onRow={(e) => setDrawer({ event: e })} onLab={setTimelineLab} right={<button className="btn btn-ghost" onClick={() => openLabwise()}>View all</button>} />
        </>
      )}

      {tab === "labwise" && (() => {
        const q = search.trim().toLowerCase();
        const rows = typed
          .filter((e) => (fStatus === "pending" ? e.confirmation === "pending" : allYears ? !quarter || quarterOf(e.effectiveDate) === quarter : inWin(e, win)))
          .filter((e) => !fStatus || e.confirmation === fStatus)
          .filter((e) => !fLab || e.labId === fLab)
          .filter((e) => !fReason || (e.reasonCategory || "Not set") === fReason)
          .filter((e) => !fRowType || e.churnType === fRowType)
          .filter((e) => {
            if (!q) return true;
            const l = labsById[e.labId];
            return [l?.name, l?.labCode, csmOf(e), e.category, e.reasonCategory, churnWhy(e)].some((v) => (v || "").toLowerCase().includes(q));
          });
        const csv = () => downloadCsv(`churn-report-${todayISO()}.csv`, [
          ["Lab ID", "Lab Name", "CSM", "Type", "Category", "Previous MRR", "Current MRR", "MRR Impact", "Currency", "% Change", "Effective Date", "Quarter", "Reason", "Explanation", "Recovery", "Recovery MRR", "Status"],
          ...rows.map((e) => { const l = labsById[e.labId]; return [l?.labCode || e.labId, l?.name, csmOf(e), churnTypeLabel(e.churnType), e.category, e.previousMrr ?? "", e.currentMrr ?? "", e.mrrLost, l?.region === "ROW" ? "USD" : "INR", e.previousMrr && e.churnType !== "Transferred" ? `${Math.round(-(e.mrrLost / e.previousMrr) * 100)}%` : "", e.effectiveDate, quarterOf(e.effectiveDate), e.reasonCategory, churnWhy(e), e.recoveryStatus, e.recoveryMrr ?? "", CONFIRMATION_LABEL[e.confirmation]]; }),
        ]);
        return (
          <>
            <div className="filters" style={{ alignItems: "center" }}>
              <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by lab name, ID, CSM, reason…" aria-label="Search churn entries" style={{ minWidth: 240 }} />
              <span style={{ minWidth: 220 }}><SearchSelect value={fLab} onChange={setFLab} options={labSelectOptions(scopedLabs)} emptyLabel="All labs" placeholder="All labs" /></span>
              <select className="dash-select" value={fRowType} onChange={(e) => setFRowType(e.target.value)} aria-label="Type">
                <option value="">All Types</option><option value="Churned">Churn</option><option value="Contraction">Contraction</option><option value="Transferred">Transfer</option>
              </select>
              <select className="dash-select" value={fStatus} onChange={(e) => setFStatus(e.target.value)} aria-label="Status">
                <option value="">All Status</option>{Object.entries(CONFIRMATION_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
              <select className="dash-select" value={fReason} onChange={(e) => setFReason(e.target.value)} aria-label="Reason">
                <option value="">All Reasons</option>{[...CHURN_REASONS, "Not set"].map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <ClearFilters active={!!(search || fLab || fStatus || fReason || fRowType)} onClear={() => { setSearch(""); setFLab(""); setFStatus(""); setFReason(""); setFRowType(""); }} />
              <button className="btn btn-ghost" style={{ marginLeft: "auto" }} onClick={csv}>⬇ Export</button>
            </div>
            {fStatus === "pending" && <div className="info-banner">Showing every request waiting for confirmation, whatever its date.{isLead ? " Open one to confirm or reject it." : ""}</div>}
            <EventTable title={`Lab-wise Churn & Contraction${allYears ? " — all years" : ""} (${new Set(rows.map((e) => e.labId)).size} labs, ${rows.length} entries)`} rows={rows} labsById={labsById} csmOf={csmOf}
              onRow={(e) => setDrawer({ event: e })} onLab={setTimelineLab} paged />
          </>
        );
      })()}

      {tab === "csm" && (() => {
        const names = [...new Set(scoped.map(csmOf))].sort();
        const rows = names.map((n) => {
          const mine = counted.filter((e) => csmOf(e) === n);
          const t = churnTotals(mine.filter((e) => inWin(e, win)), labsById);
          const p = churnTotals(mine.filter((e) => inWin(e, cmpWin)), labsById);
          return { name: n, t, p, pending: scoped.filter((e) => csmOf(e) === n && e.confirmation === "pending" && !e.parentEventId).length };
        }).sort((a, b) => b.t.totalMrr - a.t.totalMrr);
        const sel = pickedCsm && names.includes(pickedCsm) ? pickedCsm : "";
        const selEvents = counted.filter((e) => csmOf(e) === sel);
        // Total row = the whole team in this view (labs counted once each, even if two CSMs logged entries on one lab).
        const tot = churnTotals(counted.filter((e) => inWin(e, win)), labsById);
        const totPrev = churnTotals(counted.filter((e) => inWin(e, cmpWin)), labsById);
        const share = (v) => (tot.totalMrr > 0 ? `${((v / tot.totalMrr) * 100).toFixed(1)}%` : "—");
        return (
          <>
            <div className="table-card">
              <div className="table-scroll"><table className="child-mini">
                <thead><tr><th>CSM</th><th className="num">Churn Labs</th><th className="num">Contraction Labs</th><th className="num">Churn MRR</th><th className="num">Contraction MRR</th><th className="num">Total Loss</th><th className="num" title="This CSM's total loss as a share of the team's total loss">% of Total Loss</th><th>vs {compareYear}</th><th className="num">Recovered</th><th className="num">Pending</th></tr></thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.name} className="an-click" onClick={() => setPickedCsm(r.name === sel ? "" : r.name)} style={r.name === sel ? { background: "var(--accent-dim)" } : undefined}>
                      <td><b>{r.name}</b></td><td className="num">{r.t.churnedLabs}</td><td className="num">{r.t.contractionLabs}</td>
                      <td className="num mrr-cell">{fmtAmount(r.t.churnedMrr)}</td><td className="num mrr-cell">{fmtAmount(r.t.contractionMrr)}</td>
                      <td className="num mrr-cell"><b>{fmtAmount(r.t.totalMrr)}</b></td>
                      <td className="num">{share(r.t.totalMrr)}</td>
                      <td>{fullUSD(r.p.totalMrr)}<Delta cur={r.t.totalMrr} prev={r.p.totalMrr} /></td>
                      <td className="num mrr-cell">{fmtAmount(r.t.recoveredMrr)}</td><td className="num">{r.pending || "—"}</td>
                    </tr>
                  ))}
                  {!rows.length && <tr><td colSpan={10} style={{ textAlign: "center", color: "var(--text-faint)" }}>No churn or contraction for {scopeLabel}.</td></tr>}
                  {rows.length > 0 && (
                    <tr className="churn-total-row">
                      <td><b>Total</b></td><td className="num"><b>{tot.churnedLabs}</b></td><td className="num"><b>{tot.contractionLabs}</b></td>
                      <td className="num mrr-cell"><b>{fmtAmount(tot.churnedMrr)}</b></td><td className="num mrr-cell"><b>{fmtAmount(tot.contractionMrr)}</b></td>
                      <td className="num mrr-cell"><b>{fmtAmount(tot.totalMrr)}</b></td>
                      <td className="num"><b>{tot.totalMrr > 0 ? "100%" : "—"}</b></td>
                      <td><b>{fullUSD(totPrev.totalMrr)}</b><Delta cur={tot.totalMrr} prev={totPrev.totalMrr} /></td>
                      <td className="num mrr-cell"><b>{fmtAmount(tot.recoveredMrr)}</b></td><td className="num"><b>{rows.reduce((s, r) => s + r.pending, 0) || "—"}</b></td>
                    </tr>
                  )}
                </tbody>
              </table></div>
            </div>
            <div className="an-tile-sub" style={{ margin: "6px 2px 14px" }}>Click a CSM for month-wise, quarterly and yearly figures, reasons and their entries. {win.label} vs {cmpWin.label}. % of Total Loss = the CSM's total loss ÷ the team's. Labs are counted once each in the Total row.</div>
            {sel && (
              <>
                <div className="churn-grid churn-grid-2">
                  <Card title={`${sel} — month-wise ${year}`}>
                    <LossBars stacked bind={bind} items={MONTHS.map((m, i) => {
                      const mm = String(i + 1).padStart(2, "0");
                      const evs = selEvents.filter((e) => e.effectiveDate.startsWith(`${year}-${mm}`));
                      const t = churnTotals(evs, labsById);
                      return { key: m, label: m, churn: t.churnedMrr, contraction: t.contractionMrr, tip: <TipCard title={`${m} ${year}`} rows={[["Churn", fmtAmount(t.churnedMrr)], ["Contraction", fmtAmount(t.contractionMrr)]]} /> };
                    })} />
                  </Card>
                  <Card title={`${sel} — by year`}>
                    <LossBars bind={bind} items={[year - 2, year - 1, year].map((y) => {
                      const t = churnTotals(selEvents.filter((e) => inWin(e, windowOf(y, quarter))), labsById);
                      return { key: y, label: quarter ? `${quarter} ${y}` : String(y), churn: t.churnedMrr, contraction: t.contractionMrr };
                    })} />
                  </Card>
                </div>
                <ReasonTable groups={sumBy((e) => e.reasonCategory, selEvents.filter((e) => inWin(e, win)))} total={churnTotals(selEvents.filter((e) => inWin(e, win)), labsById).totalMrr} />
                <EventTable title={`${sel}'s entries in ${win.label}`} rows={typed.filter((e) => csmOf(e) === sel && inWin(e, win))} labsById={labsById} csmOf={csmOf} onRow={(e) => setDrawer({ event: e })} onLab={setTimelineLab} paged />
              </>
            )}
          </>
        );
      })()}

      {tab === "reasons" && (() => {
        const total = winCounted.reduce((s, e) => s + inr(e), 0);
        const colors = ["var(--stg-plan-2)", "var(--stg-exp-2)", "var(--stg-plan-3)", "var(--stg-exp-1)", "var(--stg-plan-5)", "var(--stg-notin)", "var(--stg-plan-1)", "var(--stg-exp-3)", "var(--stg-plan-4)", "var(--stg-closed)", "var(--text-faint)"];
        return (
          <>
            <div className="churn-grid churn-grid-2">
              <Card title={`Reasons — ${win.label}`} info="Share of confirmed entries by reason. Hover for the MRR and labs.">
                <Donut centre={winCounted.length} centreLabel="entries" bind={bind}
                  slices={byReason.map((g, i) => ({ key: g.key, label: g.key, count: g.events, color: colors[i % colors.length],
                    tip: <TipCard color={colors[i % colors.length]} title={g.key} rows={[["Entries", g.events], ["Labs", g.labs.size], ["MRR lost", fmtAmount(g.mrr)]]} list={[...g.labs].slice(0, 6).map((id) => labsById[id]?.name || id)} listTitle="Labs" more={g.labs.size - 6} /> }))} />
              </Card>
              <Card title="Contraction by category" info="What was reduced, for contractions in this period.">
                <ReasonTable groups={byCategory} total={byCategory.reduce((s, g) => s + g.mrr, 0)} label="Category" bare />
              </Card>
            </div>
            <ReasonTable groups={byReason} total={total} onPick={(k) => openLabwise({ reason: k })} />
          </>
        );
      })()}

      {tab === "trends" && (() => {
        const months = [];
        const end = new Date(year, 11, 1);
        for (let i = 23; i >= 0; i--) { const d = new Date(end.getFullYear(), end.getMonth() - i, 1); months.push([d.getFullYear(), d.getMonth()]); }
        const monthItems = months.map(([y, m]) => {
          const key = `${y}-${String(m + 1).padStart(2, "0")}`;
          const t = churnTotals(counted.filter((e) => e.effectiveDate.startsWith(key)), labsById);
          return { key, label: m === 0 ? `${MONTHS[m]} ${String(y).slice(2)}` : MONTHS[m], churn: t.churnedMrr, contraction: t.contractionMrr, tip: <TipCard title={`${MONTHS[m]} ${y}`} rows={[["Churn MRR", fmtAmount(t.churnedMrr)], ["Contraction MRR", fmtAmount(t.contractionMrr)], ["Entries", t.churnEvents + t.contractionEvents]]} /> };
        });
        const allYears = [...new Set(counted.map((e) => Number(e.effectiveDate.slice(0, 4))))].sort();
        const names = [...new Set(scoped.map(csmOf))].sort();
        // Historical Trends tables (Dec 28 2026): separate churned / contraction lab counts, a Change column on Year on year,
        // and the same two tables split by the lab's region (Domestic / ROW).
        const regionOf = (e) => (labsById[e.labId]?.region === "ROW" ? "ROW" : "Domestic");
        const groups = (byRegion) => (byRegion ? ["Domestic", "ROW"].map((r) => ({ label: r, events: counted.filter((e) => regionOf(e) === r) })) : [{ label: "", events: counted }]);
        const quarterTable = (byRegion) => (
          <div className="table-scroll"><table className="child-mini">
            <thead><tr>{byRegion && <th>Region</th>}<th>Quarter</th><th className="num">{compareYear}</th><th className="num">{year}</th><th>Change</th>
              <th className="num">Churned labs {compareYear}</th><th className="num">Contraction labs {compareYear}</th><th className="num">Churned labs {year}</th><th className="num">Contraction labs {year}</th></tr></thead>
            <tbody>{groups(byRegion).flatMap((g) => QUARTERS.map((q, qi) => {
              const a = churnTotals(g.events.filter((e) => inWin(e, windowOf(compareYear, q))), labsById);
              const b = churnTotals(g.events.filter((e) => inWin(e, windowOf(year, q))), labsById);
              return (
                <tr key={`${g.label}-${q}`} className={byRegion && qi === 0 && g.label === "ROW" ? "row-group-start" : undefined}>
                  {byRegion && <td style={{ fontWeight: qi === 0 ? 700 : 400, color: qi === 0 ? "var(--text)" : "var(--text-faint)" }}>{qi === 0 ? g.label : ""}</td>}
                  <td>{q}</td><td className="num mrr-cell">{fmtAmount(a.totalMrr)}</td><td className="num mrr-cell">{fmtAmount(b.totalMrr)}</td>
                  <td>{pctChange(b.totalMrr, a.totalMrr) == null ? <span style={{ color: "var(--text-faint)" }}>—</span> : <Delta cur={b.totalMrr} prev={a.totalMrr} />}</td>
                  <td className="num">{a.churnedLabs}</td><td className="num">{a.contractionLabs}</td><td className="num">{b.churnedLabs}</td><td className="num">{b.contractionLabs}</td>
                </tr>
              );
            }))}</tbody>
          </table></div>
        );
        const yearTable = (byRegion) => (
          <div className="table-scroll"><table className="child-mini">
            <thead><tr>{byRegion && <th>Region</th>}<th>Year</th><th className="num">Churn MRR</th><th className="num">Contraction MRR</th><th className="num">Total</th><th>Change</th><th className="num">Recovered</th><th className="num">Churned labs</th><th className="num">Contraction labs</th></tr></thead>
            <tbody>{allYears.length ? groups(byRegion).flatMap((g) => allYears.map((y, yi) => {
              const t = churnTotals(g.events.filter((e) => inWin(e, windowOf(y, ""))), labsById);
              const prev = yi > 0 ? churnTotals(g.events.filter((e) => inWin(e, windowOf(allYears[yi - 1], ""))), labsById) : null;
              const change = prev && pctChange(t.totalMrr, prev.totalMrr) != null;
              return (
                <tr key={`${g.label}-${y}`} className={byRegion && yi === 0 && g.label === "ROW" ? "row-group-start" : undefined}>
                  {byRegion && <td style={{ fontWeight: yi === 0 ? 700 : 400, color: yi === 0 ? "var(--text)" : "var(--text-faint)" }}>{yi === 0 ? g.label : ""}</td>}
                  <td>{y}</td><td className="num mrr-cell">{fmtAmount(t.churnedMrr)}</td><td className="num mrr-cell">{fmtAmount(t.contractionMrr)}</td>
                  <td className="num mrr-cell"><b>{fmtAmount(t.totalMrr)}</b></td>
                  <td title={prev ? `vs ${allYears[yi - 1]}` : "No earlier year to compare with"}>{change ? <Delta cur={t.totalMrr} prev={prev.totalMrr} /> : <span style={{ color: "var(--text-faint)" }}>—</span>}</td>
                  <td className="num mrr-cell">{fmtAmount(t.recoveredMrr)}</td><td className="num">{t.churnedLabs}</td><td className="num">{t.contractionLabs}</td>
                </tr>
              );
            })) : <tr><td colSpan={byRegion ? 9 : 8} style={{ textAlign: "center", color: "var(--text-faint)" }}>Nothing recorded yet.</td></tr>}</tbody>
          </table></div>
        );
        return (
          <>
            <Card title={`Monthly MRR loss — 24 months to Dec ${year}`}>
              <LossBars stacked items={monthItems} bind={bind} />
            </Card>
            {/* One table per row (Dec 28 2026): side by side, the count and Change columns needed a sideways scroll. */}
            <Card style={{ marginTop: 14 }} title={`Quarterly — ${year} vs ${compareYear}`} info="Total MRR lost (churn + contraction) per quarter in each year, and how many labs churned or had a contraction in each quarter (a lab counts once per column).">
              {quarterTable(false)}
            </Card>
            <Card style={{ marginTop: 14 }} title="Year on year" info="Each year's MRR lost, how many labs churned or had a contraction (a lab counts once per column), and the change in total MRR lost vs the year before.">
              {yearTable(false)}
            </Card>
            <Card style={{ marginTop: 14 }} title={`Quarterly by region — ${year} vs ${compareYear}`} info="The quarterly table split by the lab's region: Domestic (India) and ROW (rest of the world).">
              {quarterTable(true)}
            </Card>
            <Card style={{ marginTop: 14 }} title="Year on year by region" info="The year-on-year table split by the lab's region: Domestic (India) and ROW (rest of the world). Change = vs the same region the year before.">
              {yearTable(true)}
            </Card>
            <Card title="CSM-wise history (total MRR lost)" style={{ marginTop: 14 }}>
              <div className="table-scroll"><table className="child-mini">
                <thead><tr><th>CSM</th>{allYears.map((y) => <th key={y} className="num">{y}</th>)}</tr></thead>
                <tbody>{names.map((n) => (
                  <tr key={n}><td>{n}</td>{allYears.map((y) => <td key={y} className="num mrr-cell">{fmtAmount(churnTotals(counted.filter((e) => csmOf(e) === n && inWin(e, windowOf(y, ""))), labsById).totalMrr)}</td>)}</tr>
                ))}</tbody>
              </table></div>
            </Card>
            <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 10 }}>
              <button className="btn btn-ghost" onClick={() => downloadCsv(`churn-monthly-${todayISO()}.csv`, [["Month", "Churn MRR (INR)", "Contraction MRR (INR)"], ...monthItems.map((m) => [m.key, Math.round(m.churn), Math.round(m.contraction)])])}>⬇ Download monthly CSV</button>
            </div>
          </>
        );
      })()}

      {tooltip}
      {drawer && (
        <ChurnDrawer key={drawer.event?.id || "new"} event={drawer.event || null} labs={pickLabs} labsById={labsById} events={events} isLead={isLead} saving={saving}
          onClose={() => setDrawer(null)} onSave={onSave} onConfirm={onConfirm} onReject={onReject} onReverse={onReverse} onDelete={onDelete} />
      )}
      {timelineLab && (
        <LabTimeline lab={labsById[timelineLab]} events={events.filter((e) => e.labId === timelineLab)} csmOf={csmOf} onClose={() => setTimelineLab(null)}
          onOpenLab={() => { onOpenLab(timelineLab); setTimelineLab(null); }} onRow={(e) => { setTimelineLab(null); setDrawer({ event: e }); }} />
      )}
    </div>
  );
}

function StatusPill({ e }) {
  const cls = e.confirmation === "pending" ? "status-AtRisk" : e.confirmation === "confirmed" ? "status-Active" : "status-Inactive";
  return <span className={`status-pill ${cls}`}>{CONFIRMATION_LABEL[e.confirmation]}</span>;
}
function TypePill({ e }) {
  const cls = e.churnType === "Churned" ? "churn-pill-churn" : e.churnType === "Transferred" ? "churn-pill-transfer" : "status-AtRisk";
  return <span className={`status-pill ${cls}`}>{churnTypeLabel(e.churnType)}</span>;
}
// A transfer has no loss: its row shows the MRR at transfer and "Not a loss".
const isTransfer = (e) => e.churnType === "Transferred";

function EventTable({ title, rows, labsById, csmOf, onRow, onLab, right, paged }) {
  const table = (list) => (
    <div className="table-scroll"><table className="child-mini churn-table">
      <thead><tr><th>Lab ID</th><th>Lab Name</th><th>CSM</th><th>Type</th><th>Category / Module</th><th className="num">Previous MRR</th><th className="num">Current MRR</th><th className="num">MRR Impact</th><th className="num">% Change</th><th>Effective Date</th><th>Reason</th><th>Recovery</th><th>Status</th></tr></thead>
      <tbody>
        {list.map((e) => {
          const l = labsById[e.labId];
          const reg = l?.region;
          return (
            <tr key={e.id} className="an-click" onClick={() => onRow(e)}>
              <td>{l?.labCode || e.labId}</td>
              <td className="lab-name clickable" onClick={(ev) => { ev.stopPropagation(); onLab(e.labId); }} title="See every entry for this lab">{l?.name || e.labId}</td>
              <td>{csmOf(e)}</td>
              <td><TypePill e={e} /></td>
              <td>{isTransfer(e) ? `To ${e.category || "Support"}` : e.category || "—"}</td>
              <td className="num mrr-cell">{e.previousMrr != null ? fmtMoney(e.previousMrr, reg) : "—"}</td>
              <td className="num mrr-cell">{e.currentMrr != null ? fmtMoney(e.currentMrr, reg) : "—"}</td>
              <td className="num mrr-cell">{isTransfer(e) ? <span style={{ color: "var(--text-faint)" }}>Not a loss</span> : <b>{fmtMoney(e.mrrLost, reg)}</b>}</td>
              <td className="num" style={{ color: "var(--bad)" }}>{!isTransfer(e) && e.previousMrr ? `${Math.round(-(e.mrrLost / e.previousMrr) * 100)}%` : "—"}</td>
              <td style={{ whiteSpace: "nowrap" }}>{new Date(e.effectiveDate + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</td>
              <td title={churnWhy(e)}>{isTransfer(e) ? "Moved to Support" : e.reasonCategory || "Not set"}<div className="an-tile-sub">{churnWhy(e).slice(0, 60)}{churnWhy(e).length > 60 ? "…" : ""}</div></td>
              <td>{e.recoveryStatus || "—"}</td>
              <td><StatusPill e={e} /></td>
            </tr>
          );
        })}
        {!list.length && <tr><td colSpan={13} style={{ textAlign: "center", color: "var(--text-faint)", padding: 20 }}>No churn or contraction entries here.</td></tr>}
      </tbody>
    </table></div>
  );
  return (
    <div className="table-card" style={{ marginTop: 14 }}>
      <div style={{ padding: "14px 18px 6px", fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <span>{title}<InfoTip>Click a row to see or edit the entry; click a lab name for every entry of that lab. Amounts show USD first with INR in brackets.</InfoTip></span>{right}
      </div>
      {paged ? <Paginated items={rows}>{table}</Paginated> : table(rows)}
    </div>
  );
}

function ReasonTable({ groups, total, onPick, label = "Reason", bare }) {
  const body = (
    <div className="table-scroll"><table className="child-mini">
      <thead><tr><th>{label}</th><th className="num">Entries</th><th className="num">Labs</th><th className="num">MRR Lost</th><th>% of loss</th></tr></thead>
      <tbody>
        {groups.map((g) => (
          <tr key={g.key} className={onPick ? "an-click" : undefined} onClick={onPick ? () => onPick(g.key) : undefined}>
            <td>{g.key}</td><td className="num">{g.events}</td><td className="num">{g.labs.size}</td><td className="num mrr-cell">{fmtAmount(g.mrr)}</td>
            <td><span className="pct-bar"><span style={{ width: `${total ? (g.mrr / total) * 100 : 0}%` }} /></span><b>{total ? `${((g.mrr / total) * 100).toFixed(1)}%` : "—"}</b></td>
          </tr>
        ))}
        {!groups.length && <tr><td colSpan={5} style={{ textAlign: "center", color: "var(--text-faint)" }}>Nothing in this period.</td></tr>}
      </tbody>
    </table></div>
  );
  if (bare) return body;
  return (
    <div className="table-card" style={{ marginTop: 14 }}>
      <div style={{ padding: "14px 18px 6px", fontSize: 13, fontWeight: 700 }}>MRR loss by {label.toLowerCase()}{onPick && <span style={{ fontWeight: 400, color: "var(--text-faint)" }}> — click a {label.toLowerCase()} to list its labs</span>}</div>
      {body}
    </div>
  );
}

// Every entry of one lab, oldest first, so a lab's history reads as a story (module removed → branches closed → churned).
function LabTimeline({ lab, events, csmOf, onClose, onOpenLab, onRow }) {
  const list = events.slice().sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  return (
    <>
      <div className="drawer-backdrop show" onClick={onClose} />
      <div className="drawer show" role="dialog" aria-label="Lab churn history">
        <div className="drawer-head">
          <div><h2>{lab?.name || "Lab"}</h2><p>Every churn, contraction and transfer entry, oldest first</p></div>
          <button className="drawer-close" onClick={onClose} aria-label="Close">&times;</button>
        </div>
        <div className="drawer-body">
          <div className="churn-timeline">
            {list.map((e) => (
              <div key={e.id} className="churn-tl-item an-click" onClick={() => onRow(e)}>
                <div className="churn-tl-date">{new Date(e.effectiveDate + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}</div>
                <div><TypePill e={e} /> <b>{isTransfer(e) ? `To ${e.category || "Support"}` : e.category || "—"}</b> · {isTransfer(e) ? `MRR at transfer ${fmtMoney(e.previousMrr || 0, lab?.region)}` : fmtMoney(e.mrrLost, lab?.region)} <StatusPill e={e} /></div>
                <div className="an-tile-sub">{e.reasonCategory || "Reason not set"} · {csmOf(e)} — {churnWhy(e)}</div>
              </div>
            ))}
            {!list.length && <div className="an-empty">No entries.</div>}
          </div>
        </div>
        <div className="drawer-foot">
          <button className="btn btn-ghost" onClick={onOpenLab}>Open lab</button>
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </>
  );
}
