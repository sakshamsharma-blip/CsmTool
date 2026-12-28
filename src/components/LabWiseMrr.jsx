import { useEffect, useMemo, useState } from "react";
import Modal from "./Modal";
import SearchSelect from "./SearchSelect";
import ClearFilters from "./ClearFilters";
import { Card } from "./Analytics";
import { TipCard } from "./ChartTooltip";
import { useChartTooltip } from "../lib/useChartTooltip";
import { useSessionState } from "../lib/useSessionState";
import { computeLabRollup, isOutOfBook } from "../lib/labRollup";
import { fetchChurnLog, transferDates } from "../lib/churn";
import { fmtINR, fmtUSD } from "../lib/format";
import { fmtCompactINR, fmtCompactUSD } from "../lib/analyticsFormat";
import { getUsdInrInfo } from "../lib/fx";
import { todayISO } from "../lib/dates";
import {
  YEAR_MODES, COMPARE_GRANS, yearMonths, periodsOf, previousOf, lastYearOf, referencePeriod, periodStats, compareValues,
  summarizeChanges, convertAmount, fetchMonthlyMrr, saveMonthlyMrr, fetchMrrAudit, shiftMonth, currentMonth, monthLabel,
  yearLabel, MrrConflictError,
} from "../lib/monthlyMrr";

// Financial Reports → Lab-wise MRR (decision Dec 16 2026). One row per client (parent lab); each month's MRR is typed in INR
// or USD and stored with the rate used. Rules in lib/monthlyMrr.js. Churned clients stay listed (with their pill) and their MRR
// is in the totals, but they're not counted in the lab counts (decision Dec 16 2026).

const pair = (inr, usd) => (inr == null ? "—" : `${fmtUSD(usd)} (${fmtINR(inr)})`);
const signed = (v, f) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${f(Math.abs(v))}`);
const pctText = (p) => (p == null ? "N/A" : `${p > 0 ? "+" : p < 0 ? "−" : ""}${(Math.abs(p) * 100).toFixed(1)}%`);
const sharePct = (p) => (p == null ? "N/A" : `${(p * 100).toFixed(1)}%`);
// A client's own change is measured in the currency it's billed in (decision Dec 16 2026): USD for ROW, INR for Domestic. Comparing
// a ROW client in INR made the exchange rate look like a change ($4,000 → $4,000 read −0.3% when the saved rate moved 92.31 → 92.00).
// Totals still add up in INR. `which` = the stats field pair to compare.
const billedInUsd = (lab) => lab?.region === "ROW";
const nativeChange = (lab, cur, base) => (billedInUsd(lab) ? compareValues(cur.endUsd, base.endUsd) : compareValues(cur.end, base.end));
// The same, on the period AVERAGES (decision Dec 28 2026): Quarterly / Half Year / Yearly cells show both the end and the
// average change, the cards go by the average, and the rolling 3 / 6 / 12-month buttons compare averages only.
const nativeAvgChange = (lab, cur, base) => (billedInUsd(lab) ? compareValues(cur.avgUsd, base.avgUsd) : compareValues(cur.avg, base.avg));
// Rolling-average comparisons on the Monthly view (Dec 28 2026): the last N months (ending at the latest started month) vs
// the N months before. 12-mo = this 12 months vs the 12 before.
const ROLLING = { r3: 3, r6: 6, r12: 12 };
const windowEnding = (endMonth, n) => Array.from({ length: n }, (_, i) => shiftMonth(endMonth, i - n + 1));
const rangeLabel = (ms) => `${monthLabel(ms[0], true)}–${monthLabel(ms[ms.length - 1], true)}`;
const BASIS_NAME = { Monthly: "MoM", Quarterly: "QoQ", "Half-Yearly": "HoH", Yearly: "YoY" };
const ARROW = { up: "▲", down: "▼", same: "▬", missing: "·" };

function defaultYear(mode) {
  const t = todayISO();
  const y = Number(t.slice(0, 4));
  return mode === "financial" && Number(t.slice(5, 7)) < 4 ? y - 1 : y;
}

export default function LabWiseMrr({ labs, scopeCsm, scopeLabel, viewer, idByName, onOpenLab, showToast }) {
  const [mode, setMode] = useSessionState("reports.mrrYearMode", "calendar");
  const [year, setYear] = useSessionState("reports.mrrYear", defaultYear("calendar"));
  const [gran, setGran] = useSessionState("reports.mrrGran", "Monthly");
  const [basis, setBasis] = useSessionState("reports.mrrBasis", "prev"); // prev | ly | r3 | r6 | r12 (rolling averages, Monthly only)
  const [search, setSearch] = useSessionState("reports.mrrSearch", "");
  const [fRegion, setFRegion] = useSessionState("reports.mrrRegion", "");
  const [fCountry, setFCountry] = useSessionState("reports.mrrCountry", "");
  const [fState, setFState] = useSessionState("reports.mrrState", "");
  const [fCity, setFCity] = useSessionState("reports.mrrCity", "");
  const [fChange, setFChange] = useSessionState("reports.mrrChange", "");
  const [sort, setSort] = useSessionState("reports.mrrSort", { key: "current", dir: "desc" });

  const [loaded, setLoaded] = useState({ key: "", records: null, error: "" }); // records: Map "labId|month" → record
  const [reloadKey, setReloadKey] = useState(0);
  const [editing, setEditing] = useState(null); // { lab, month }
  const [exporting, setExporting] = useState(false);
  const { bind, tooltip } = useChartTooltip();

  const months = useMemo(() => yearMonths(year, mode), [year, mode]);
  // 24 months back: the 12-month rolling average compares the last 12 months with the 12 before them.
  const fromMonth = shiftMonth(months[0], -24), toMonth = months[11];
  const loadKey = `${fromMonth}|${toMonth}|${reloadKey}`;
  useEffect(() => {
    let live = true;
    fetchMonthlyMrr(fromMonth, toMonth)
      .then((m) => { if (live) setLoaded({ key: loadKey, records: m, error: "" }); })
      .catch((e) => { if (live) setLoaded({ key: loadKey, records: null, error: e.message }); });
    return () => { live = false; };
  }, [fromMonth, toMonth, loadKey]);
  // Transferred to Support (Dec 17 2026): months after the transfer month aren't CS's any more — shown, not editable.
  const [movedOn, setMovedOn] = useState({});
  useEffect(() => {
    let live = true;
    fetchChurnLog().then((ev) => { if (live) setMovedOn(transferDates(ev)); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const movedMonth = (labId) => (movedOn[labId] ? `${movedOn[labId].slice(0, 7)}-01` : null);
  const fresh = loaded.key === loadKey;
  const records = fresh ? loaded.records : null;
  const loadError = fresh ? loaded.error : "";
  const setRecords = (fn) => setLoaded((l) => ({ ...l, records: typeof fn === "function" ? fn(l.records) : fn }));

  const nameById = useMemo(() => Object.fromEntries(Object.entries(idByName || {}).map(([n, id]) => [id, n])), [idByName]);
  const today = currentMonth();

  // ---- clients in view ----
  const scoped = useMemo(() => {
    const rows = computeLabRollup(labs);
    return scopeCsm ? rows.filter((r) => r.csm === scopeCsm || r.children.some((c) => c.csm === scopeCsm)) : rows;
  }, [labs, scopeCsm]);
  const inRegion = scoped.filter((r) => !fRegion || r.region === fRegion);
  const countryOptions = [...new Set(inRegion.map((r) => r.country).filter((v) => v && v !== "—"))].sort();
  const inCountry = inRegion.filter((r) => !fCountry || r.country === fCountry);
  const stateOptions = [...new Set(inCountry.map((r) => r.state).filter((v) => v && v !== "—"))].sort();
  const cityOptions = [...new Set(inCountry.filter((r) => !fState || r.state === fState).map((r) => (r.city || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  const periods = useMemo(() => periodsOf(year, mode, gran), [year, mode, gran]);
  const ref = referencePeriod(periods, today);
  const yearly = gran === "Yearly";
  const rollN = gran === "Monthly" ? ROLLING[basis] || 0 : 0;
  const useLy = yearly || basis === "ly";
  const base = useLy ? lastYearOf(ref) : previousOf(ref);
  // Which figure the change is measured on: the period average (period views, rolling buttons) or the period end (MoM / YoY).
  const avgBased = rollN > 0 || gran !== "Monthly";
  const refMonths = rollN ? windowEnding(ref.months[0], rollN) : ref.months;
  const baseMonths = rollN ? windowEnding(shiftMonth(ref.months[0], -rollN), rollN) : base.months;
  const basisName = rollN ? `${rollN}-mo avg` : useLy ? "YoY" : BASIS_NAME[gran];
  const refName = rollN ? rangeLabel(refMonths) : gran === "Monthly" ? monthLabel(ref.months[0], true) : `${ref.label} ${yearLabel(year, mode)}`;
  const baseName = rollN ? rangeLabel(baseMonths) : useLy ? (gran === "Monthly" ? monthLabel(base.months[0], true) : `${ref.label} ${yearLabel(year - 1, mode)}`)
    : gran === "Monthly" ? monthLabel(base.months[0], true) : `previous ${gran === "Quarterly" ? "quarter" : "half"} (${monthLabel(base.months[0], true)}–${monthLabel(base.months[base.months.length - 1], true)})`;
  const measureText = rollN ? `average MRR of the months with a figure (last ${rollN} vs the ${rollN} before)` : avgBased ? "average MRR (period-end change on hover)" : "period-end MRR";

  const rec = (labId, m) => records?.get(`${labId}|${m}`) || null;
  // `asOf` = the last month counted; a period not started yet is read to its end (figures entered in advance).
  const statsOf = (labId, ms, asOf = today) => {
    const inr = periodStats((m) => rec(labId, m)?.inr ?? null, ms, asOf);
    const usd = periodStats((m) => rec(labId, m)?.usd ?? null, ms, asOf);
    return { ...inr, endUsd: usd.end, avgUsd: usd.avg };
  };

  // A client's total for the year shown (Dec 28 2026): every month of it with a figure, months entered in advance included.
  const yearTotal = (labId) => {
    let inr = 0, usd = 0, n = 0;
    months.forEach((m) => { const x = rec(labId, m); if (x) { inr += x.inr; usd += x.usd; n += 1; } });
    return n ? { inr, usd, n } : null;
  };
  const allRows = !records ? [] : scoped.map((lab) => {
      const cur = statsOf(lab.id, refMonths), prev = statsOf(lab.id, baseMonths);
      // In the client's billing currency. `change` drives the cards, the Change filter and the sort; `changeEnd` is the
      // period-end change, shown beside the average one in the period views.
      const changeEnd = nativeChange(lab, cur, prev), changeAvg = nativeAvgChange(lab, cur, prev);
      const change = avgBased ? changeAvg : changeEnd;
      const k = avgBased ? "avgUsd" : "endUsd";
      // `churned` = out of the CS book (Churned or Transferred): listed and in the money, not in the lab counts.
      return { lab, churned: isOutOfBook(lab), cur, prev, change, changeEnd, changeAvg, total: yearTotal(lab.id),
        usdDiff: cur[k] != null && prev[k] != null ? cur[k] - prev[k] : null,
        canEdit: viewer.isHead || lab.csm === viewer.myName };
  });

  const q = search.trim().toLowerCase();
  const rows = allRows
    .filter(({ lab }) => !q || (lab.labCode || "").toLowerCase().includes(q) || (lab.name || "").toLowerCase().includes(q))
    .filter(({ lab }) => !fRegion || lab.region === fRegion)
    .filter(({ lab }) => !fCountry || lab.country === fCountry)
    .filter(({ lab }) => !fState || lab.state === fState)
    .filter(({ lab }) => !fCity || (lab.city || "").trim().toLowerCase() === fCity.toLowerCase())
    .filter((r) => !fChange || r.change.state === fChange);
  const dir = sort.dir === "asc" ? 1 : -1;
  const nullLast = (a, b) => (a == null && b == null ? 0 : a == null ? 1 : b == null ? -1 : (a - b) * dir);
  const sorted = [...rows].sort((a, b) => {
    switch (sort.key) {
      case "code": return String(a.lab.labCode || "").localeCompare(String(b.lab.labCode || ""), undefined, { numeric: true }) * dir;
      case "name": return a.lab.name.localeCompare(b.lab.name) * dir;
      case "csm": return (a.lab.csm || "").localeCompare(b.lab.csm || "") * dir;
      case "change": return nullLast(a.change.pct ?? (a.change.state === "missing" ? null : 0), b.change.pct ?? (b.change.state === "missing" ? null : 0)); // % — the diffs are in different currencies
      case "total": return nullLast(a.total?.inr ?? null, b.total?.inr ?? null);
      default: return nullLast(a.cur.end, b.cur.end);
    }
  });
  const filtersActive = !!(search || fRegion || fCountry || fState || fCity || fChange);

  // ---- cards: counts leave churned clients out; Net MRR Change covers every client in view ----
  const counted = rows.filter((r) => !r.churned);
  // Counts go by each client's own currency; Net MRR Change (below) is money, so it adds up in INR.
  const native = (r, st) => (avgBased ? (billedInUsd(r.lab) ? st.avgUsd : st.avg) : (billedInUsd(r.lab) ? st.endUsd : st.end));
  const s = summarizeChanges(counted.map((r) => ({ cur: native(r, r.cur), base: native(r, r.prev) })));
  const net = summarizeChanges(rows.map((r) => (avgBased ? { cur: r.cur.avg, base: r.prev.avg } : { cur: r.cur.end, base: r.prev.end })));
  const netUsd = rows.reduce((t, r) => t + (r.usdDiff ?? 0), 0);
  const churnedInView = rows.length - counted.length;

  // ---- chart: total (INR) per month of the year, team average per client with a figure, previous year ----
  const visibleIds = rows.map((r) => r.lab.id);
  const monthTotal = (m) => {
    let inr = 0, usd = 0, n = 0;
    visibleIds.forEach((id) => { const r = rec(id, m); if (r) { inr += r.inr; usd += r.usd; n += 1; } });
    return n ? { inr, usd, n } : null;
  };
  const chartPoints = months.map((m) => ({ m, cur: monthTotal(m), ly: monthTotal(shiftMonth(m, -12)) }));

  function setSortKey(key) {
    setSort((s0) => (s0.key === key ? { key, dir: s0.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "code" || key === "name" || key === "csm" ? "asc" : "desc" }));
  }
  const sortMark = (key) => (sort.key === key ? (sort.dir === "asc" ? " ▲" : " ▼") : "");

  function onSaved(saved) {
    setRecords((m) => { const next = new Map(m); next.set(`${saved.labId}|${saved.month}`, saved); return next; });
    setEditing(null);
    showToast?.("MRR saved.");
  }

  async function exportExcel() {
    setExporting(true);
    try {
      await exportWorkbook({ rows: sorted, rec, months, year, mode, gran, refName, baseName, basisName, measureText, avgBased, s, net, netUsd,
        churnedInView, scopeLabel, nameById, today, filters: { search, fRegion, fCountry, fState, fCity, fChange } });
    } catch (e) {
      showToast?.(`Export failed — ${e.message}`);
    } finally {
      setExporting(false);
    }
  }

  const yearOptions = [];
  for (let y = defaultYear(mode) + 1; y >= 2024; y -= 1) yearOptions.push(y);

  return (
    <div className="lwm">
      <div className="lwm-head">
        <div>
          <h2 className="lwm-title">Lab-wise MRR</h2>
          <div className="lwm-sub">Each client's MRR month by month for <b>{scopeLabel}</b>. Totals are in INR with USD beside; each month keeps the rate it was saved with.</div>
        </div>
        <div className="lwm-head-ctrl">
          <select className="dash-select" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year">
            {yearOptions.map((y) => <option key={y} value={y}>{yearLabel(y, mode)}</option>)}
          </select>
          <select className="dash-select" value={mode} onChange={(e) => { setMode(e.target.value); setYear(defaultYear(e.target.value)); }} aria-label="Year type">
            {YEAR_MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
          <button className="btn btn-ghost" onClick={exportExcel} disabled={!records || exporting}>{exporting ? "Exporting…" : "⬇ Export (Excel)"}</button>
        </div>
      </div>

      <div className="filters">
        <input type="text" placeholder="Search Lab ID or name…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search labs" style={{ minWidth: 190 }} />
        <select value={fRegion} onChange={(e) => { setFRegion(e.target.value); setFCountry(""); setFState(""); setFCity(""); }} aria-label="Region">
          <option value="">All regions</option><option value="Domestic">Domestic</option><option value="ROW">ROW</option>
        </select>
        <span style={{ minWidth: 150 }}><SearchSelect value={fCountry} onChange={(v) => { setFCountry(v); setFState(""); setFCity(""); }} options={countryOptions.map((n) => ({ value: n, label: n }))} emptyLabel="All countries" placeholder="All countries" /></span>
        <span style={{ minWidth: 150 }}><SearchSelect value={fState} onChange={(v) => { setFState(v); setFCity(""); }} options={stateOptions.map((n) => ({ value: n, label: n }))} emptyLabel="All states" placeholder="All states" /></span>
        <span style={{ minWidth: 150 }}><SearchSelect value={fCity} onChange={setFCity} options={cityOptions.map((n) => ({ value: n, label: n }))} emptyLabel="All cities" placeholder="All cities" /></span>
        <select value={fChange} onChange={(e) => setFChange(e.target.value)} aria-label="Change">
          <option value="">Any change</option><option value="up">Increased</option><option value="down">Decreased</option><option value="same">No change</option><option value="missing">No data</option>
        </select>
        <ClearFilters active={filtersActive} onClear={() => { setSearch(""); setFRegion(""); setFCountry(""); setFState(""); setFCity(""); setFChange(""); }} />
      </div>

      {loadError ? (
        <div className="error-banner">Couldn't load monthly MRR — {loadError} <button className="btn btn-ghost" onClick={() => setReloadKey((k) => k + 1)}>Try again</button></div>
      ) : !records ? (
        <div className="lwm-empty">Loading monthly MRR…</div>
      ) : (
        <>
          <div className="lwm-compare">
            <span>Comparing <b>{refName}</b> with <b>{baseName}</b> · {measureText}</span>
            {!yearly && (
              <span className="lwm-seg" role="group" aria-label="Compare with">
                <button className={basis === "prev" || (gran !== "Monthly" && ROLLING[basis]) ? "on" : ""} onClick={() => setBasis("prev")}>{BASIS_NAME[gran]} · previous {gran === "Monthly" ? "month" : gran === "Quarterly" ? "quarter" : "half"}</button>
                <button className={basis === "ly" ? "on" : ""} onClick={() => setBasis("ly")}>YoY · same {gran === "Monthly" ? "month" : "period"} last year</button>
                {gran === "Monthly" && Object.entries(ROLLING).map(([key, n]) => (
                  <button key={key} className={basis === key ? "on" : ""} onClick={() => setBasis(key)}
                    title={`Average MRR of the last ${n} months vs the ${n} months before`}>{n}-mo avg · {n === 3 ? "quarter" : n === 6 ? "6 months" : "12 months"}</button>
                ))}
              </span>
            )}
          </div>
          <div className="an-tiles lwm-tiles">
            <MrrCard label="Total Labs" value={s.total} sub={`${s.comparable} with both figures · ${s.missing} without${churnedInView ? ` · ${churnedInView} churned / transferred not counted` : ""}`} />
            <MrrCard tone="good" label={`Increased MRR (${basisName})`} value={s.up} sub={`${sharePct(s.upPct)} of ${s.comparable} lab${s.comparable === 1 ? "" : "s"}`} />
            <MrrCard tone="bad" label={`Decreased MRR (${basisName})`} value={s.down} sub={`${sharePct(s.downPct)} of ${s.comparable} lab${s.comparable === 1 ? "" : "s"}`} />
            <MrrCard label={`No Change (${basisName})`} value={s.same} sub={`${sharePct(s.samePct)} of ${s.comparable} lab${s.comparable === 1 ? "" : "s"}`} />
            <MrrCard tone={net.net > 0 ? "good" : net.net < 0 ? "bad" : ""} label={`Net MRR Change (${basisName})`}
              value={net.comparable ? `${signed(netUsd, fmtCompactUSD)} (${signed(net.net, fmtCompactINR)})` : "—"}
              sub={net.comparable ? `${pctText(net.netPct)} on a ${fmtCompactINR(net.baseSum)} base · ${net.comparable} lab${net.comparable === 1 ? "" : "s"}${churnedInView ? " incl. churned" : ""}` : "No lab has both figures"} />
          </div>

          <Card title={`Monthly MRR Trend – ${yearLabel(year, mode)}`} info="Total = the sum of every client in view with a figure that month (INR, USD beside). Average per client = that total ÷ the clients with a figure (right-hand axis). Previous Year = the same months a year earlier. A month with no figures is left as a gap, not 0.">
            <MrrTrendChart points={chartPoints} bind={bind} />
          </Card>

          <div className="lwm-compare" style={{ marginTop: 16 }}>
            <span className="lwm-seg" role="group" aria-label="Comparison">
              {COMPARE_GRANS.map((g) => <button key={g} className={gran === g ? "on" : ""} onClick={() => setGran(g)}>{g === "Half-Yearly" ? "Half Year" : g}</button>)}
            </span>
            <span style={{ fontSize: 12, color: "var(--text-dim)" }}>
              {gran === "Monthly" ? "Click ✎ on a month to enter or change its MRR — future months too, for payments received in advance." : "Each period: period-end MRR, then the average of the months with a figure. Read-only — edit months in Monthly."}
            </span>
            {/* Same search as the filter row above, right by the table (Dec 16 2026). */}
            <span className="lwm-tsearch">
              <input type="text" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search this table — Lab ID or name" aria-label="Search the table" />
              {search && <button type="button" onClick={() => setSearch("")} aria-label="Clear search">✕</button>}
            </span>
          </div>

          <div className="table-card">
            <div className="table-scroll">
              <table className="lwm-table freeze-cols no-resize">
                <thead>
                  <tr>
                    <th className="fz lwm-c1 sortable" onClick={() => setSortKey("code")}>Lab ID{sortMark("code")}</th>
                    <th className="fz lwm-c2 sortable" onClick={() => setSortKey("name")}>Lab Name{sortMark("name")}</th>
                    <th className="fz lwm-c3 sortable" onClick={() => setSortKey("csm")}>CSM{sortMark("csm")}</th>
                    {periods.map((p) => <th key={p.key} className={`num${p.key === ref.key ? " lwm-ref" : ""}`}>{gran === "Monthly" ? monthLabel(p.months[0], mode === "financial" && p.months[0].slice(5, 7) <= "03") : p.label}</th>)}
                    <th className="sortable num" onClick={() => setSortKey("current")} title={`Period-end MRR of ${refName}`}>{refName}{sortMark("current")}</th>
                    <th className="sortable" onClick={() => setSortKey("change")} title={`Change vs ${baseName}`}>Trend ({basisName}){sortMark("change")}</th>
                    <th className="sortable num" onClick={() => setSortKey("total")} title={`Sum of every month of ${yearLabel(year, mode)} with a figure`}>Total {yearLabel(year, mode)}{sortMark("total")}</th>
                  </tr>
                </thead>
                <tbody>
                  {sorted.length === 0 && (
                    <tr><td colSpan={periods.length + 6} className="lwm-empty">{scoped.length ? "No labs match these filters." : "No labs in this view."}</td></tr>
                  )}
                  {sorted.map((r) => (
                    <tr key={r.lab.id}>
                      <td className="fz lwm-c1">{r.lab.labCode || r.lab.id}</td>
                      <td className="fz lwm-c2"><span className="lab-name clickable" onClick={() => onOpenLab?.(r.lab.id)} title={r.lab.name}>{r.lab.name}</span>{r.churned && <span className={`status-pill status-${r.lab.status} lwm-pill`}>{r.lab.status}</span>}</td>
                      <td className="fz lwm-c3">{r.lab.csm || "—"}</td>
                      {periods.map((p) => gran === "Monthly"
                        ? <MonthCell key={p.key} r={rec(r.lab.id, p.months[0])} before={rec(r.lab.id, shiftMonth(p.months[0], -1))} usd={billedInUsd(r.lab)} future={p.months[0] > today} isRef={p.key === ref.key}
                            moved={!!movedMonth(r.lab.id) && p.months[0] > movedMonth(r.lab.id)} canEdit={r.canEdit && !(movedMonth(r.lab.id) && p.months[0] > movedMonth(r.lab.id))}
                            onEdit={() => setEditing({ lab: r.lab, month: p.months[0] })} />
                        : p.months[0] > today
                          ? <PeriodCell key={p.key} lab={r.lab} st={statsOf(r.lab.id, p.months, p.months[p.months.length - 1])} prev={statsOf(r.lab.id, previousOf(p).months, p.months[0])} future isRef={p.key === ref.key} />
                          : <PeriodCell key={p.key} lab={r.lab} st={statsOf(r.lab.id, p.months)} prev={statsOf(r.lab.id, previousOf(p).months)} isRef={p.key === ref.key} />)}
                      <td className="num lwm-cell"><div>{r.cur.end == null ? <span className="lwm-missing">No data</span> : fmtUSD(r.cur.endUsd)}</div>{r.cur.end != null && <div className="lwm-inr">{fmtINR(r.cur.end)}</div>}
                        {avgBased && r.cur.avg != null && <div className="lwm-avg" title={`Average of the ${r.cur.monthsWithData} month${r.cur.monthsWithData === 1 ? "" : "s"} with a figure`}>avg {fmtCompactUSD(r.cur.avgUsd)}</div>}</td>
                      <td>{avgBased && !rollN
                        ? <><div><Trend change={r.changeAvg} usd={billedInUsd(r.lab)} prefix="avg " /></div><div className="lwm-mini" style={{ fontWeight: 400 }}><Trend change={r.changeEnd} usd={billedInUsd(r.lab)} prefix="end " /></div></>
                        : <Trend change={r.change} usd={billedInUsd(r.lab)} />}</td>
                      <td className="num lwm-cell" title={r.total ? `${r.total.n} month${r.total.n === 1 ? "" : "s"} with a figure` : "No figures this year"}>{r.total ? <><div>{fmtUSD(r.total.usd)}</div><div className="lwm-inr">{fmtINR(r.total.inr)}</div></> : <span className="lwm-missing">—</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="act-pagination">
              {/* One list, no pages (decision Dec 16 2026); the header stays pinned while scrolling. */}
              <span>{sorted.length === allRows.length ? `${sorted.length} lab${sorted.length === 1 ? "" : "s"}` : `${sorted.length} of ${allRows.length} labs`}</span>
            </div>
          </div>
        </>
      )}

      {editing && (
        <MrrEditModal lab={editing.lab} month={editing.month} advance={editing.month > today} record={rec(editing.lab.id, editing.month)} viewer={viewer} nameById={nameById}
          onClose={() => setEditing(null)} onSaved={onSaved}
          onReload={async () => { const m = await fetchMonthlyMrr(fromMonth, toMonth); setRecords(m); return m.get(`${editing.lab.id}|${editing.month}`) || null; }} />
      )}
      {tooltip}
    </div>
  );
}

function MrrCard({ label, value, sub, tone }) {
  return (
    <div className={`stile an-tile${tone ? ` an-tile-${tone}` : ""}`}>
      <div className="sval">{value}</div>
      <div className="slabel">{label}</div>
      {sub && <div className="an-tile-sub">{sub}</div>}
    </div>
  );
}

// `before` = the month before's record: a small ▲ green / ▼ red shows the change from it, in the client's billing currency
// (Dec 28 2026). Same figure, or nothing the month before = no arrow.
function MonthCell({ r, before, usd, future, moved, canEdit, isRef, onEdit }) {
  const ch = r && before ? compareValues(usd ? r.usd : r.inr, usd ? before.usd : before.inr) : null;
  const arrow = ch && (ch.state === "up" || ch.state === "down")
    ? <span className={`lwm-arrow lwm-${ch.state}`} title={`vs the month before: ${signed(ch.diff, usd ? fmtUSD : fmtINR)}${ch.pct == null ? "" : ` (${pctText(ch.pct)})`}`}>{ARROW[ch.state]}</span> : null;
  const title = moved ? "Transferred to Support before this month — no longer in the CS book" : r ? `${pair(r.inr, r.usd)} · typed in ${r.inputCurrency} · $1 = ₹${r.fxRate} (${r.fxSource})${r.status === "seeded" ? " · filled from MRR history" : ""}` : future ? "Month not reached yet — a payment received in advance can be entered" : "No figure for this month";
  return (
    <td className={`num lwm-cell${isRef ? " lwm-ref" : ""}${future ? " lwm-future" : ""}`} title={title}>
      <div className="lwm-cellbox">
        <div>
          {r ? <><div>{arrow}{fmtUSD(r.usd)}</div><div className="lwm-inr">{fmtINR(r.inr)}</div></> : <span className="lwm-missing">{moved ? "Transferred" : "—"}</span>}
        </div>
        {canEdit && <button type="button" className="lwm-pencil" onClick={onEdit} aria-label="Edit MRR">✎</button>}
      </div>
    </td>
  );
}

function PeriodCell({ lab, st, prev, future, isRef }) {
  // A period not started yet shows only what was entered in advance (no "No data" for it).
  if (st.monthsElapsed === 0 || (future && st.monthsWithData === 0)) return <td className={`num lwm-cell lwm-future${isRef ? " lwm-ref" : ""}`}><span className="lwm-missing">—</span></td>;
  const ch = nativeChange(lab, st, prev), chAvg = nativeAvgChange(lab, st, prev);
  const partial = st.monthsWithData < st.monthsInPeriod;
  return (
    <td className={`num lwm-cell${isRef ? " lwm-ref" : ""}`}>
      <div title="Period-end MRR">{st.end == null ? <span className="lwm-missing">No data</span> : fmtUSD(st.endUsd)}</div>
      {st.end != null && <div className="lwm-inr">{fmtINR(st.end)}</div>}
      {st.avg != null && (
        <div className="lwm-avg" title={`Average of the ${st.monthsWithData} month${st.monthsWithData === 1 ? "" : "s"} with a figure: ${pair(st.avg, st.avgUsd)}`}>
          avg {fmtCompactUSD(st.avgUsd)}{partial ? ` · ${st.monthsWithData}/${st.monthsInPeriod} mo` : ""}
        </div>
      )}
      {(ch.state !== "missing" || chAvg.state !== "missing") && (
        <div className="lwm-mini lwm-both" title="vs the period before — end = last month vs last month, avg = average vs average">
          <span className={`lwm-${ch.state}`}>end {ch.state === "missing" ? "N/A" : `${ARROW[ch.state]} ${pctText(ch.pct)}`}</span>
          <span className="lwm-dot"> · </span>
          <span className={`lwm-${chAvg.state}`}>avg {chAvg.state === "missing" ? "N/A" : `${ARROW[chAvg.state]} ${pctText(chAvg.pct)}`}</span>
        </div>
      )}
    </td>
  );
}

function Trend({ change, usd, prefix = "" }) {
  if (change.state === "missing") return <span className="lwm-missing">{prefix}No data</span>;
  return (
    <span className={`lwm-trend lwm-${change.state}`} title={`${signed(change.diff, usd ? fmtUSD : fmtINR)} — measured in ${usd ? "USD (billed in USD)" : "INR"}`}>
      {prefix}{ARROW[change.state]} {change.state === "same" ? "No change" : pctText(change.pct)}
    </span>
  );
}

// Total (blue) and Previous Year (grey dashed) on the left axis, Average per client (green) on the right axis. Gaps stay gaps.
function MrrTrendChart({ points, bind }) {
  const W = 760, H = 230, L = 58, R = 58, T = 16, B = 26;
  const hasAny = points.some((p) => p.cur || p.ly);
  if (!hasAny) return <div className="an-empty">No monthly MRR recorded for this year yet.</div>;
  const leftMax = Math.max(1, ...points.flatMap((p) => [p.cur?.inr || 0, p.ly?.inr || 0])) * 1.1;
  const avgs = points.map((p) => (p.cur ? p.cur.inr / p.cur.n : null));
  const rightMax = Math.max(1, ...avgs.filter((v) => v != null)) * 1.1;
  const x = (i) => L + (i * (W - L - R)) / 11;
  const yL = (v) => T + (1 - v / leftMax) * (H - T - B);
  const yR = (v) => T + (1 - v / rightMax) * (H - T - B);
  // Drawn back to front: Previous Year, Average per client, then Total on top (when every client has a figure each month, the
  // average follows the same shape as the total on its own axis, so Total must stay visible over it).
  const series = [
    { name: "Previous Year", color: "var(--text-faint)", vals: points.map((p) => p.ly?.inr ?? null), y: yL, dash: "6 5" },
    { name: "Average per client (right axis)", color: "var(--ok)", vals: avgs, y: yR },
    { name: "Total MRR", color: "var(--accent)", vals: points.map((p) => p.cur?.inr ?? null), y: yL, width: 2.5 },
  ];
  const legend = [series[2], series[1], series[0]];
  const runs = (vals, y) => {
    const out = []; let run = [];
    vals.forEach((v, i) => { if (v == null) { if (run.length) out.push(run); run = []; } else run.push(`${x(i)},${y(v)}`); });
    if (run.length) out.push(run);
    return out;
  };
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div>
      <div className="modseg-legend">
        {legend.map((s) => <span key={s.name}><i style={{ background: s.color, ...(s.dash ? { opacity: 0.7 } : {}) }} />{s.name}</span>)}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Monthly MRR: ${points.map((p) => `${monthLabel(p.m)} ${p.cur ? fmtINR(p.cur.inr) : "no data"}`).join(", ")}`}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={L} x2={W - R} y1={yL(leftMax * t)} y2={yL(leftMax * t)} stroke="var(--border)" strokeWidth="1" />
            <text x={L - 6} y={yL(leftMax * t)} textAnchor="end" dominantBaseline="central" fontSize="10" fill="var(--text-faint)">{fmtCompactINR(leftMax * t)}</text>
            <text x={W - R + 6} y={yR(rightMax * t)} textAnchor="start" dominantBaseline="central" fontSize="10" fill="var(--ok)">{fmtCompactINR(rightMax * t)}</text>
          </g>
        ))}
        {points.map((p, i) => <text key={p.m} x={x(i)} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--text-dim)">{monthLabel(p.m)}</text>)}
        {series.map((s) => (
          <g key={s.name}>
            {runs(s.vals, s.y).map((r, i) => r.length > 1
              ? <polyline key={i} points={r.join(" ")} fill="none" stroke={s.color} strokeWidth={s.width || 2} strokeDasharray={s.dash} strokeLinejoin="round" />
              : null)}
            {s.vals.map((v, i) => v != null && <circle key={i} cx={x(i)} cy={s.y(v)} r="3.5" fill={s.color} stroke="var(--surface)" strokeWidth="1.5" />)}
          </g>
        ))}
        {points.map((p, i) => (
          <rect key={p.m} x={x(i) - (W - L - R) / 22} y={T} width={(W - L - R) / 11} height={H - T - B} fill="transparent"
            {...bind(<TipCard title={monthLabel(p.m, true)} rows={[
              ["Total MRR", p.cur ? pair(p.cur.inr, p.cur.usd) : "No data"],
              ["Clients with a figure", p.cur ? p.cur.n : 0],
              ["Average per client", p.cur ? pair(p.cur.inr / p.cur.n, p.cur.usd / p.cur.n) : "No data"],
              ["Previous year", p.ly ? pair(p.ly.inr, p.ly.usd) : "No data"],
            ]} />)} />
        ))}
      </svg>
    </div>
  );
}

function MrrEditModal({ lab, month, advance, record: initial, viewer, nameById, onClose, onSaved, onReload }) {
  const [record, setRecord] = useState(initial);
  const [fx] = useState(() => getUsdInrInfo()); // the rate shown is the rate saved
  const [currency, setCurrency] = useState(initial?.inputCurrency || (lab.region === "ROW" ? "USD" : "INR"));
  const [amount, setAmount] = useState(initial ? String(initial.inputAmount) : "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [history, setHistory] = useState(null);

  const conv = amount === "" ? null : convertAmount(amount, currency, fx.rate);
  // Unchanged = the stored figure on the side being typed (switching currency shows the stored other side, not a re-conversion).
  const unchanged = !!record && amount !== "" && Number(amount) === (currency === "USD" ? record.usd : record.inr);
  // A profile id → its name; demo mode stores the name itself.
  const who = (id) => nameById[id] || (/^[0-9a-f-]{36}$/i.test(id || "") ? "Someone" : id) || "Someone";

  function switchCurrency(c) {
    if (c === currency) return;
    if (record && Number(amount) === (currency === "USD" ? record.usd : record.inr)) setAmount(String(c === "USD" ? record.usd : record.inr));
    else if (conv) setAmount(String(c === "USD" ? conv.usd : conv.inr));
    setCurrency(c);
  }
  async function save() {
    setError(""); setConflict(false);
    if (!conv) return setError("Enter an amount of 0 or more.");
    setSaving(true);
    try {
      const saved = await saveMonthlyMrr({ labId: lab.id, month, record, currency, amount, fx, reason, by: viewer.myName || viewer.currentCSM });
      onSaved(saved);
    } catch (e) {
      setError(e.message);
      setConflict(e instanceof MrrConflictError);
    } finally {
      setSaving(false);
    }
  }
  async function reload() {
    const fresh = await onReload();
    setRecord(fresh); setConflict(false); setError("");
    if (fresh) { setCurrency(fresh.inputCurrency); setAmount(String(fresh.inputAmount)); }
  }
  async function loadHistory() {
    try { setHistory(await fetchMrrAudit({ labId: lab.id, month })); } catch (e) { setHistory({ error: e.message }); }
  }
  const fxDate = fx.date ? new Date(fx.date + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null;

  return (
    <Modal open title={`MRR — ${lab.name} · ${monthLabel(month, true)}`} onClose={onClose}
      actions={[
        { label: "Cancel", onClick: onClose },
        { label: saving ? "Saving…" : "Save", className: "btn-primary", onClick: save, disabled: saving || !conv || unchanged },
      ]}>
      <div className="lwm-edit">
        <div className="lwm-edit-now">
          {record
            ? <>Now <b>{pair(record.inr, record.usd)}</b> · typed in {record.inputCurrency} at $1 = ₹{record.fxRate} ({record.fxSource}) · version {record.version}
                {record.status === "seeded" ? " · filled from MRR history" : record.updatedAt ? ` · last saved by ${who(record.updatedBy)} on ${new Date(record.updatedAt).toLocaleDateString()}` : ""}</>
            : <>No figure for this month yet.</>}
          {advance && <div style={{ marginTop: 4 }}>This month hasn't started — enter what was received in advance (e.g. a 6-month or yearly payment).</div>}
        </div>
        <label className="lwm-label">Enter the amount in</label>
        <div className="rm-chips" role="group" aria-label="Currency">
          {["INR", "USD"].map((c) => <button key={c} type="button" className={`rm-chip${currency === c ? " on" : ""}`} onClick={() => switchCurrency(c)}>{c === "INR" ? "₹ INR" : "$ USD"}</button>)}
        </div>
        <div className="lwm-amount">
          <span>{currency === "INR" ? "₹" : "$"}</span>
          <input type="number" min="0" step="0.01" value={amount} autoFocus onChange={(e) => setAmount(e.target.value)} aria-label="Monthly MRR"
            onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        </div>
        <div className="lwm-conv">
          {conv ? <>= <b>{currency === "INR" ? `$${conv.usd.toLocaleString("en-US", { minimumFractionDigits: 2 })}` : `₹${conv.inr.toLocaleString("en-IN", { minimumFractionDigits: 2 })}`}</b> </> : null}
          at <b>$1 = ₹{fx.rate}</b> {fx.live ? `· ECB (Frankfurter), ${fxDate}` : "· app fallback rate (the live ECB rate couldn't be fetched)"}. Saved with this month and not recalculated later.
        </div>
        <label className="lwm-label">Reason for the change <span style={{ fontWeight: 400, color: "var(--text-faint)" }}>(optional)</span></label>
        <textarea rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Corrected from the November invoice" />
        {error && <div className="error-banner" style={{ marginTop: 10 }}>{error} {conflict && <button className="btn btn-ghost" onClick={reload}>Reload this month</button>}</div>}
        <div style={{ marginTop: 10 }}>
          {history == null ? <button type="button" className="link-btn" onClick={loadHistory}>Show change history</button>
            : history.error ? <div className="lwm-missing">Couldn't load the history — {history.error}</div>
              : history.length === 0 ? <div className="lwm-missing">No changes recorded.</div>
                : (
                  <ul className="lwm-history">
                    {history.map((a) => (
                      <li key={a.id}>
                        <b>{a.action === "insert" ? (a.status === "seeded" ? "Filled from history" : "Entered") : a.action === "update" ? "Changed" : "Removed"}</b>
                        {a.prevInr != null && <> {pair(a.prevInr, a.prevUsd)} →</>} {a.newInr != null && pair(a.newInr, a.newUsd)}
                        {a.inputCurrency && <> · typed {a.inputCurrency}, $1 = ₹{a.fxRate}</>} · v{a.version}
                        <div className="lwm-history-meta">{a.changedBy ? who(a.changedBy) : "System"} · {new Date(a.changedAt).toLocaleString()}{a.reason ? ` — ${a.reason}` : ""}</div>
                      </li>
                    ))}
                  </ul>
                )}
        </div>
      </div>
    </Modal>
  );
}

// ---- Excel export (exceljs is loaded only when someone exports) ----
async function exportWorkbook({ rows, rec, months, year, mode, gran, refName, baseName, basisName, measureText, avgBased, s, net, netUsd, churnedInView, scopeLabel, nameById, today, filters }) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const money = "#,##0.00";
  const head = (ws) => { ws.getRow(1).font = { bold: true }; ws.views = [{ state: "frozen", xSplit: 3, ySplit: 1 }]; };
  const labCols = (r) => [r.lab.labCode || r.lab.id, r.lab.name, r.lab.csm || "", r.lab.region || "", r.lab.status || ""];
  const LAB_HEAD = ["Lab ID", "Lab Name", "CSM", "Region", "Status"];

  const sum = wb.addWorksheet("Summary");
  const f = Object.entries({ Search: filters.search, Region: filters.fRegion, Country: filters.fCountry, State: filters.fState, City: filters.fCity, Change: filters.fChange })
    .filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join("; ") || "None";
  [
    ["Lab-wise MRR report"], ["Year", yearLabel(year, mode)], ["Year type", YEAR_MODES.find((m) => m.key === mode)?.label], ["View", scopeLabel],
    ["Filters", f], ["Comparison", `${gran} · ${basisName}: ${refName} vs ${baseName} (${measureText})`], ["Generated", new Date().toLocaleString()], [],
    ["Card", "Value", "Detail"],
    ["Total Labs", s.total, `${s.comparable} with both figures, ${s.missing} without${churnedInView ? `, ${churnedInView} churned / transferred not counted` : ""}`],
    ["Labs with Increased MRR", s.up, `${sharePct(s.upPct)} of ${s.comparable}`],
    ["Labs with Decreased MRR", s.down, `${sharePct(s.downPct)} of ${s.comparable}`],
    ["No Change", s.same, `${sharePct(s.samePct)} of ${s.comparable}`],
    ["Net MRR Change (INR)", Math.round(net.net * 100) / 100, `${pctText(net.netPct)} on base ₹${Math.round(net.baseSum).toLocaleString("en-IN")}`],
    ["Net MRR Change (USD)", Math.round(netUsd * 100) / 100, "sum of each lab's stored USD change"], [],
    ["Notes"], ["Totals are summed in INR; each USD figure is the one stored with its month (its own saved rate). INR and USD are never added together."],
    ["A blank month means no figure was entered: it is not 0 and not 'no change'. % is N/A when the base is 0 or missing."],
  ].forEach((r) => sum.addRow(r));
  sum.getRow(1).font = { bold: true, size: 14 }; sum.getRow(9).font = { bold: true }; sum.getColumn(1).width = 28; sum.getColumn(2).width = 22; sum.getColumn(3).width = 60;

  const mws = wb.addWorksheet("Monthly MRR");
  mws.addRow([...LAB_HEAD, ...months.flatMap((m) => [`${monthLabel(m, true)} INR`, `${monthLabel(m, true)} USD`]), `Trend ${basisName} %${avgBased ? " (average)" : ""}`, `Total ${yearLabel(year, mode)} INR`, `Total ${yearLabel(year, mode)} USD`]);
  rows.forEach((r) => {
    mws.addRow([...labCols(r), ...months.flatMap((m) => { const x = rec(r.lab.id, m); return x ? [x.inr, x.usd] : [null, null]; }),
      r.change.state === "missing" ? "No data" : r.change.pct == null ? "N/A" : Math.round(r.change.pct * 1000) / 10,
      r.total ? Math.round(r.total.inr * 100) / 100 : null, r.total ? Math.round(r.total.usd * 100) / 100 : null]);
  });
  head(mws);
  for (let c = 6; c < 6 + months.length * 2; c += 1) mws.getColumn(c).numFmt = money;
  mws.getColumn(7 + months.length * 2).numFmt = money; mws.getColumn(8 + months.length * 2).numFmt = money;

  const periodSheet = (name, g) => {
    const ps = periodsOf(year, mode, g);
    const ws = wb.addWorksheet(name);
    ws.addRow([...LAB_HEAD, ...ps.flatMap((p) => [`${p.label} end INR`, `${p.label} end USD`, `${p.label} avg INR`, `${p.label} months with data`, `${p.label} vs previous % (end)`, `${p.label} vs previous % (avg)`, `${p.label} vs last year % (end)`, `${p.label} vs last year % (avg)`])]);
    rows.forEach((r) => {
      const cells = ps.flatMap((p) => {
        if (p.months[0] > today) return [null, null, null, null, null, null, null, null];
        const st = (ms) => ({ inr: periodStats((m) => rec(r.lab.id, m)?.inr ?? null, ms, today), usd: periodStats((m) => rec(r.lab.id, m)?.usd ?? null, ms, today) });
        const c = st(p.months), pv = st(previousOf(p).months), ly = st(lastYearOf(p).months);
        const pc = (a, b) => { const ch = compareValues(a, b); return ch.state === "missing" ? "No data" : ch.pct == null ? "N/A" : Math.round(ch.pct * 1000) / 10; };
        const k = billedInUsd(r.lab) ? "usd" : "inr"; // % in the client's billing currency
        return [c.inr.end, c.usd.end, c.inr.avg == null ? null : Math.round(c.inr.avg * 100) / 100, `${c.inr.monthsWithData}/${c.inr.monthsInPeriod}`,
          pc(c[k].end, pv[k].end), pc(c[k].avg, pv[k].avg), pc(c[k].end, ly[k].end), pc(c[k].avg, ly[k].avg)];
      });
      ws.addRow([...labCols(r), ...cells]);
    });
    head(ws);
  };
  periodSheet("Quarterly", "Quarterly");
  periodSheet("Half-Yearly", "Half-Yearly");
  periodSheet("Yearly", "Yearly");

  // Audit history: only what the person may see (RLS); left out if it can't be read.
  try {
    const ids = new Set(rows.map((r) => r.lab.id));
    const byLab = Object.fromEntries(rows.map((r) => [r.lab.id, r.lab]));
    const audit = (await fetchMrrAudit({ fromMonth: months[0], toMonth: months[11] })).filter((a) => ids.has(a.labId));
    const aws = wb.addWorksheet("Audit History");
    aws.addRow(["Lab ID", "Lab Name", "Month", "Action", "Previous INR", "Previous USD", "New INR", "New USD", "Typed in", "Typed amount", "FX rate (₹ per $)", "FX direction", "FX date", "FX source", "Version", "Changed by", "Changed at", "Reason"]);
    audit.forEach((a) => aws.addRow([byLab[a.labId]?.labCode || a.labId, byLab[a.labId]?.name || "", monthLabel(a.month, true), a.action, a.prevInr, a.prevUsd, a.newInr, a.newUsd,
      a.inputCurrency, a.inputAmount, a.fxRate, a.fxDirection, a.fxDate, a.fxSource, a.version, a.changedBy ? nameById[a.changedBy] || a.changedBy : "System", new Date(a.changedAt).toLocaleString(), a.reason || ""]));
    aws.getRow(1).font = { bold: true };
  } catch {
    // not authorised / not readable: the workbook goes out without the audit sheet
  }

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `lab-wise-mrr-${yearLabel(year, mode).replace(/\s+/g, "-")}-${todayISO()}.xlsx`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
