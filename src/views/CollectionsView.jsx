import { useEffect, useState, useMemo } from "react";
import { useSessionState } from "../lib/useSessionState";
import { SUPABASE_CONFIGURED } from "../supabaseClient";
import { fmtAmount, fmtMoney, toINR } from "../lib/format";
import { computeLabRollup, flattenRollup } from "../lib/labRollup";
import { fetchAllCollectionsItems, addCollectionsItem, fetchLatestReminders, labDueSummary, dueText, isLateStatus, daysSince, AGING_COLORS, COLLECTION_STATUSES, CRITICAL_DAYS } from "../lib/collections";
import { fetchAllInvoices, repriceEstimatedInvoices } from "../lib/invoices";
import { filterLabsByLabType } from "../lib/labs";
import { useScopedCsm } from "../lib/useScopedCsm";
import ScopeToggle from "../components/ScopeToggle";
import FxRate from "../components/FxRate";
import Modal from "../components/Modal";
import InfoTip from "../components/InfoTip";
import Paginated from "../components/Pager";
import SearchSelect from "../components/SearchSelect";
import { labSelectOptions } from "../lib/selectOptions";
import ClearFilters from "../components/ClearFilters";
import ReminderModal from "../components/ReminderModal";
import { toLocalISODate, todayISO } from "../lib/dates";
import { fetchAllTasks } from "../lib/tasks";
import { buildDemoInvoices } from "../lib/demoSeed";
import { buildClientRow, summarizeRows, agingEntries, RAISE_INVOICE_KEY } from "../lib/collectionReport";
import { LabWiseTab, CsmSummaryTab, AgingTab, ReportTiles } from "../components/CollectionReport";

// Collections tabs (decision Dec 28 2026): one sidebar item, four tabs. The first three read the invoices on each lab's
// Collections tab (lib/collectionReport.js); Follow-ups is the list this page used to be.
const TABS = [
  { key: "lab", label: "Lab-wise View" },
  { key: "csm", label: "CSM-wise Summary" },
  { key: "aging", label: "Aging Analysis" },
  { key: "followups", label: "Follow-ups" },
];


// "Past due, not reminded in 7+ days" filter: money past its due date and no reminder logged in the last week.
const REMIND_GAP_DAYS = 7;

export default function CollectionsView({ labs: allLabs, viewer, idByName, onOpenLab, showToast }) {
  const { isHead, scope, setScope, csmFilter, setCsmFilter, teamNames, scopeCsm, teamAll, labType, setLabType } = useScopedCsm(viewer, "collections");
  const labs = useMemo(() => filterLabsByLabType(allLabs, labType), [allLabs, labType]);

  const [items, setItems] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [reminders, setReminders] = useState({});
  const [reminderFor, setReminderFor] = useState(null);
  const [loading, setLoading] = useState(SUPABASE_CONFIGURED);
  const [error, setError] = useState(null);

  const [addOpen, setAddOpen] = useState(false);
  const [addLabId, setAddLabId] = useState("");
  const [addLabel, setAddLabel] = useState("");
  const [addAmount, setAddAmount] = useState("");
  const [addTrial, setAddTrial] = useState(false);
  const [addError, setAddError] = useState(false);
  const [fLab, setFLab] = useSessionState("collections.fLab", "");
  const [fBucket, setFBucket] = useSessionState("collections.fBucket", "");
  const [tab, setTab] = useSessionState("collections.tab", "lab");
  const [year, setYear] = useSessionState("collections.year", Number(todayISO().slice(0, 4)));
  const [tasks, setTasks] = useState([]);
  // Region → Country → State → City (Dec 28 2026), like Lab-wise MRR: each only offers what exists inside the choices
  // before it, and they narrow every tab and its tiles (by the client's — parent lab's — location).
  const [fRegion, setFRegion] = useSessionState("collections.region", "");
  const [fCountry, setFCountry] = useSessionState("collections.country", "");
  const [fState, setFState] = useSessionState("collections.state", "");
  const [fCity, setFCity] = useSessionState("collections.city", "");

  async function loadAll() {
    // Demo mode (no database): sample invoices kept in memory, so the report tabs can be tried.
    if (!SUPABASE_CONFIGURED) { setInvoices(buildDemoInvoices(todayISO())); setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const names = Object.fromEntries(Object.entries(idByName || {}).map(([n, id]) => [id, n]));
      const [collItems, inv, rem, tk] = await Promise.all([fetchAllCollectionsItems(), fetchAllInvoices().then((list) => repriceEstimatedInvoices(list, todayISO())), fetchLatestReminders().catch(() => ({})), fetchAllTasks(names).catch(() => [])]);
      setTasks(tk);
      setItems(collItems);
      setInvoices(inv);
      setReminders(rem);
    }
    catch (err) { setError(err.message || "Failed to load collections."); }
    finally { setLoading(false); }
  }
  useEffect(() => { loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  if (loading) return <div style={{ padding: 30, textAlign: "center", color: "var(--text-faint)" }}>Loading collections…</div>;
  if (error) return <div className="error-banner">Couldn't load collections — {error}</div>;

  const scopeLabel = teamAll ? "the whole team" : scopeCsm;

  const allRows = computeLabRollup(labs);
  const scopedRows = scopeCsm ? allRows.filter((r) => r.csm === scopeCsm || r.children.some((c) => c.csm === scopeCsm)) : allRows;
  const inRegion = scopedRows.filter((r) => !fRegion || r.region === fRegion);
  const countryOptions = [...new Set(inRegion.map((r) => r.country).filter((v) => v && v !== "—"))].sort();
  const inCountry = inRegion.filter((r) => !fCountry || r.country === fCountry);
  const stateOptions = [...new Set(inCountry.map((r) => r.state).filter((v) => v && v !== "—"))].sort();
  const cityOptions = [...new Set(inCountry.filter((r) => !fState || r.state === fState).map((r) => (r.city || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const rows = inCountry
    .filter((r) => !fState || r.state === fState)
    .filter((r) => !fCity || (r.city || "").trim().toLowerCase() === fCity.toLowerCase());
  const placeActive = !!(fRegion || fCountry || fState || fCity);
  const flat = flattenRollup(rows);
  const flatIds = new Set(flat.map((l) => l.id));
  const labsById = {};
  labs.forEach((l) => { labsById[l.id] = l; });

  const scoped = items.filter((i) => flatIds.has(i.labId));
  const scopedInvoices = invoices.filter((iv) => flatIds.has(iv.labId));

  // Group into one row per lab, matching the prototype's portfolio-wide Collections list —
  // itemized owed/collected detail (invoices, plus older purchase-created / manually added items) lives on
  // that lab's own Collections tab.
  const byLab = {};
  scoped.forEach((i) => { (byLab[i.labId] = byLab[i.labId] || []).push(i); });
  const invByLab = {};
  scopedInvoices.forEach((iv) => { (invByLab[iv.labId] = invByLab[iv.labId] || []).push(iv); });

  const labSummaries = Object.entries(labsById)
    .filter(([labId]) => flatIds.has(labId))
    .map(([labId, lab]) => {
      const labItems = byLab[labId] || [];
      const labInvoices = invByLab[labId] || [];
      if (!labItems.length && !labInvoices.length) return null;
      const due = labDueSummary(labItems, labInvoices, lab.creditDays);
      const { outstanding, openCount, oldestDue, status, daysLate, dueThisWeek, lastPayment } = due;
      // Latest Invoice = the newest invoice by invoice date, paid or not.
      const latestInvoice = labInvoices.filter((iv) => iv.invoiceDate).sort((a, b) => (a.invoiceDate < b.invoiceDate ? 1 : -1))[0] || null;
      const reminder = reminders[labId] || null;
      const reminderDay = reminder ? toLocalISODate(new Date(reminder.at)) : null;
      // Grey when the last reminder came before the oldest unpaid amount fell due — not chased since.
      const reminderStale = !!(reminder && oldestDue && reminderDay < oldestDue);
      const notRemindedLately = isLateStatus(status) && (!reminder || daysSince(reminderDay) >= REMIND_GAP_DAYS);
      return { lab, labId, items: labItems, outstanding, openCount, oldestDue, status, daysLate, dueThisWeek, lastPayment, latestInvoice, reminder, reminderStale, notRemindedLately };
    })
    .filter(Boolean)
    // Most overdue first, then due today, then upcoming by date; paid-up labs last.
    .sort((a, b) => (a.oldestDue ? 0 : 1) - (b.oldestDue ? 0 : 1) || (b.daysLate ?? 0) - (a.daysLate ?? 0) || b.outstanding - a.outstanding);

  // Labs can be in different currencies — convert each to INR before adding into the totals.
  const totalOutstanding = labSummaries.reduce((s, l) => s + toINR(l.outstanding, l.lab.region), 0);
  const overdueLabs = labSummaries.filter((l) => isLateStatus(l.status)).length;
  const criticalLabs = labSummaries.filter((l) => l.status === "Critical").length;
  const dueWeekLabs = labSummaries.filter((l) => l.dueThisWeek).length;

  const labOptions = [];
  allRows.forEach((r) => { labOptions.push(r); r.children.forEach((c) => labOptions.push(c)); });
  // A remembered pick from the old statuses (Current / Due Soon) no longer exists — read it as "All statuses".
  const bucketFilter = ["", "open", "notReminded", ...COLLECTION_STATUSES].includes(fBucket) ? fBucket : "";
  // Tiles above stay whole-portfolio; the filters only narrow the table.
  const shownSummaries = labSummaries
    .filter((l) => !fLab || l.labId === fLab)
    .filter((l) => !bucketFilter || (bucketFilter === "open" ? l.openCount > 0 : bucketFilter === "notReminded" ? l.notRemindedLately : l.status === bucketFilter));

  async function handleAddItem() {
    if (!addLabId || !addLabel.trim()) { setAddError(true); return; }
    if (!addTrial && (!addAmount || parseFloat(addAmount) <= 0)) { setAddError(true); return; }
    try {
      await addCollectionsItem({
        labId: addLabId, moduleKey: null, paramName: null, label: addLabel.trim(),
        amount: addTrial ? 0 : parseFloat(addAmount), isTrial: addTrial,
        csmId: idByName[labsById[addLabId]?.csm],
      });
      setAddOpen(false); setAddLabId(""); setAddLabel(""); setAddAmount(""); setAddTrial(false); setAddError(false);
      await loadAll();
      showToast("Collections item added.");
    } catch (err) { showToast(`⚠ ${err.message}`); }
  }

  const nameById = {};
  Object.entries(idByName || {}).forEach(([n, id]) => { nameById[id] = n; });
  const fmtDueDate = (iso) => new Date(iso + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "2-digit" });
  const fmtDay = (iso) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });

  // ---- the report tabs ----
  const tabKey = TABS.some((t) => t.key === tab) ? tab : "lab";
  const currentMonth = todayISO().slice(0, 7);
  const years = [...new Set([Number(currentMonth.slice(0, 4)), ...invoices.map((iv) => Number((iv.invoiceDate || "").slice(0, 4))).filter(Boolean)])].sort((a, b) => b - a);
  const reportYear = years.includes(Number(year)) ? Number(year) : years[0];
  // Every client in view; a churned / transferred one only when it was invoiced in the year.
  const reportRows = rows.map((c) => buildClientRow(c, invoices, reportYear, currentMonth)).filter((r) => (r.outOfBook ? r.invoiceCount > 0 : true));
  const reportNames = teamAll ? teamNames : [scopeCsm].filter(Boolean);
  const aging = agingEntries(rows, invoices);
  function openReminder(clientOrRow) {
    const id = clientOrRow.id || clientOrRow.labId;
    const s = labSummaries.find((x) => x.labId === id);
    if (s) setReminderFor(s);
    else setReminderFor({ lab: labsById[id], labId: id, outstanding: 0, status: "Paid up" });
  }
  function raiseInvoice(row, cell) {
    const last = row.latest;
    const labId = last?.labId || row.id;
    try {
      sessionStorage.setItem(RAISE_INVOICE_KEY, JSON.stringify({ labId, invoiceDate: `${cell.ym}-01`, invoiceType: last?.invoiceType || null,
        // A £ / € client: the last invoice's printed amounts and currency (the new invoice gets its own date's rate).
        subTotal: (last?.origCurrency ? last.origSubTotal : last?.subTotal) ?? null, total: (last?.origCurrency ? last.origTotal : last?.total) ?? null, currency: last?.origCurrency || null }));
    } catch { /* storage unavailable: the form just opens empty */ }
    onOpenLab(labId, "collections");
  }
  function pickCsm(name) { setScope("team"); setCsmFilter(name); setTab("lab"); }
  const yearPicker = tabKey === "lab" || tabKey === "csm" ? (
    <select className="dash-select" value={reportYear} onChange={(e) => setYear(Number(e.target.value))} aria-label="Year" title="Year">
      {years.map((y) => <option key={y} value={y}>{y}</option>)}
    </select>
  ) : null;

  return (
    <div>
      <h1 className="page-title">
        Collections
        <InfoTip>Upload a lab's invoice on its own Collections tab — the invoice date, amount and type (Monthly / Quarterly / Half-yearly / Annual, or a one-off Pro-Rata) are read automatically and you confirm before saving. Invoices track what's billed and still owed here; they don't change any lab's MRR. Due date is the last day to pay (invoice date + that lab's Credit Days − 1), so it's overdue from the next day — e.g. invoice Oct 1 with 7 credit days is due Oct 7 and 1 day overdue on Oct 8. Each lab's status comes from its oldest unpaid invoice or item: Paid up (nothing outstanding), Upcoming (due date still ahead), Due today, Overdue (1–29 days past) or Critical (30+ days past). Log Reminder only records that you chased the lab — nothing is sent.</InfoTip>
      </h1>
      <p className="page-sub">{tabKey === "lab" ? <>Every client's invoices month by month for {reportYear} — <b>{scopeLabel}</b>. Click a month for its invoices; "To be raised" adds the missing one.</>
        : tabKey === "csm" ? <>How each CSM's clients are paying in {reportYear} — <b>{scopeLabel}</b>.</>
        : tabKey === "aging" ? <>Everything unpaid today, by how long it's past its due date — <b>{scopeLabel}</b>.</>
        : <>Outstanding dues for labs assigned to <b>{scopeLabel}</b>.</>}</p>

      <ScopeToggle isHead={isHead} scope={scope} setScope={setScope} csmFilter={csmFilter} setCsmFilter={setCsmFilter} csmNames={teamNames} labType={labType} setLabType={setLabType} aside={<FxRate />} extra={yearPicker} />

      <div className="filters cr-place">
        <select value={fRegion} onChange={(e) => { setFRegion(e.target.value); setFCountry(""); setFState(""); setFCity(""); }} aria-label="Region">
          <option value="">All regions</option><option value="Domestic">Domestic</option><option value="ROW">ROW</option>
        </select>
        <span style={{ minWidth: 160 }}><SearchSelect value={fCountry} onChange={(v) => { setFCountry(v); setFState(""); setFCity(""); }} options={countryOptions.map((n) => ({ value: n, label: n }))} emptyLabel="All countries" placeholder="All countries" /></span>
        <span style={{ minWidth: 160 }}><SearchSelect value={fState} onChange={(v) => { setFState(v); setFCity(""); }} options={stateOptions.map((n) => ({ value: n, label: n }))} emptyLabel="All states" placeholder="All states" /></span>
        <span style={{ minWidth: 160 }}><SearchSelect value={fCity} onChange={setFCity} options={cityOptions.map((n) => ({ value: n, label: n }))} emptyLabel="All cities" placeholder="All cities" /></span>
        <ClearFilters active={placeActive} onClear={() => { setFRegion(""); setFCountry(""); setFState(""); setFCity(""); }} />
        {placeActive && <span style={{ fontSize: 12, color: "var(--text-dim)" }}>{rows.length} of {scopedRows.length} clients</span>}
      </div>

      <div className="tabbar">
        {TABS.map((t) => <button key={t.key} className={`tabbtn${tabKey === t.key ? " active" : ""}`} onClick={() => setTab(t.key)}>{t.label}</button>)}
      </div>

      {(tabKey === "lab" || tabKey === "csm") && <ReportTiles summary={summarizeRows(reportRows)} />}
      {tabKey === "lab" && <LabWiseTab rows={reportRows} year={reportYear} onOpenLab={onOpenLab} onRaise={raiseInvoice} onReminder={openReminder} />}
      {tabKey === "csm" && <CsmSummaryTab rows={reportRows} year={reportYear} csmNames={reportNames} tasks={tasks} onPickCsm={pickCsm} />}
      {tabKey === "aging" && <AgingTab entries={aging} csmNames={reportNames} onOpenLab={onOpenLab} onReminder={openReminder} />}

      {tabKey === "followups" && <>

      <div className="summary-grid" style={{ gridTemplateColumns: "repeat(4,1fr)", marginBottom: 18 }}>
        <div className="stile"><div className="sval">{fmtAmount(totalOutstanding)}</div><div className="slabel">Total Outstanding</div></div>
        <div className="stile"><div className="sval" style={{ color: overdueLabs > 0 ? "var(--coll-overdue)" : "var(--text)" }}>{overdueLabs}</div><div className="slabel">Overdue Labs</div></div>
        <div className="stile"><div className="sval" style={{ color: criticalLabs > 0 ? "var(--bad)" : "var(--text)" }}>{criticalLabs}</div><div className="slabel">Critical ({CRITICAL_DAYS}+ days overdue)</div></div>
        <div className="stile" title="Labs with an unpaid invoice or item falling due today or in the next 6 days"><div className="sval" style={{ color: dueWeekLabs > 0 ? "var(--accent)" : "var(--text)" }}>{dueWeekLabs}</div><div className="slabel">Due This Week</div></div>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 10, marginBottom: 10, flexWrap: "wrap" }}>
        <div className="filters" style={{ marginBottom: 0 }}>
          <SearchSelect value={fLab} onChange={setFLab} options={labSelectOptions(labOptions.filter((l) => flatIds.has(l.id)))} emptyLabel="All labs" placeholder="All labs" />
          <select value={bucketFilter} onChange={(e) => setFBucket(e.target.value)}>
            <option value="">All statuses</option>
            <option value="open">Anything outstanding</option>
            {COLLECTION_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
            <option value="notReminded">Past due, not reminded in {REMIND_GAP_DAYS}+ days</option>
          </select>
          <ClearFilters active={!!((fLab || bucketFilter))} onClear={() => { setFLab(""); setFBucket(""); }} />
        </div>
        <button className="btn btn-ghost" style={{ fontSize: 11.5, padding: "6px 12px" }} onClick={() => setAddOpen(true)}>+ Add Item</button>
      </div>

      {!shownSummaries.length ? (
        <div className="table-card" style={{ padding: 40, textAlign: "center", color: "var(--text-faint)" }}>{labSummaries.length ? "No labs match these filters." : `No collections items for ${scopeLabel} yet.`}</div>
      ) : (
        <div className="table-card"><Paginated items={shownSummaries}>{(pageRows) => (<div className="table-scroll"><table className="child-mini">
          <thead><tr><th>Lab</th><th>Outstanding</th><th>Latest Invoice</th><th>Next Due Date</th><th>Status</th><th>Due</th><th>Last Payment</th><th>Last Reminder</th><th></th></tr></thead>
          <tbody>{pageRows.map((s) => (
            <tr key={s.labId}>
              <td className="lab-name clickable" onClick={() => onOpenLab(s.labId)}>{s.lab.name}</td>
              <td className="mrr-cell">{fmtMoney(s.outstanding, s.lab.region)}</td>
              <td style={{ fontSize: 11.5, color: "var(--text-dim)", whiteSpace: "nowrap" }}
                title={s.latestInvoice ? `${s.latestInvoice.invoiceNumber || "Invoice"} · ${fmtMoney(s.latestInvoice.total, s.lab.region)}${s.latestInvoice.dueDate ? ` · due ${fmtDueDate(s.latestInvoice.dueDate)}` : ""}` : "No invoice uploaded yet"}>
                {s.latestInvoice ? fmtDueDate(s.latestInvoice.invoiceDate) : "—"}
              </td>
              <td style={{ whiteSpace: "nowrap", fontSize: 11.5, color: "var(--text-dim)" }} title="Due date of the oldest unpaid invoice or item">{s.oldestDue ? fmtDueDate(s.oldestDue) : "—"}</td>
              <td><span className="status-chip" style={{ background: "transparent", border: `1px solid ${AGING_COLORS[s.status]}`, color: AGING_COLORS[s.status], cursor: "default", whiteSpace: "nowrap" }}>{s.status}</span></td>
              <td style={{ whiteSpace: "nowrap", color: AGING_COLORS[s.status], fontWeight: isLateStatus(s.status) || s.status === "Due today" ? 700 : 400 }}>{dueText(s.status, s.oldestDue)}</td>
              <td style={{ fontSize: 11.5, color: "var(--text-dim)", whiteSpace: "nowrap" }}>
                {s.lastPayment ? new Date(s.lastPayment).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "—"}
              </td>
              <td style={{ fontSize: 11.5, whiteSpace: "nowrap", color: s.reminderStale ? "var(--text-faint)" : "var(--text-dim)" }}
                title={s.reminder ? `${s.reminder.meta}${nameById[s.reminder.csmId] ? `\nLogged by ${nameById[s.reminder.csmId]}` : ""}${s.reminderStale ? "\nSent before the oldest unpaid amount fell due — not chased since" : ""}` : "No reminder logged yet"}>
                {s.reminder ? `${fmtDay(s.reminder.at)}${s.reminder.channel ? ` · ${s.reminder.channel}` : ""}` : "—"}
              </td>
              <td><button className="btn btn-ghost" style={{ fontSize: 11, padding: "4px 10px", whiteSpace: "nowrap" }} onClick={() => setReminderFor(s)}>Log Reminder</button></td>
            </tr>
          ))}</tbody>
        </table></div>)}</Paginated></div>
      )}
      </>}

      {reminderFor && (
        <ReminderModal key={reminderFor.labId} open lab={reminderFor.lab} outstanding={reminderFor.outstanding} status={reminderFor.status}
          viewer={viewer} idByName={idByName} showToast={showToast}
          onClose={() => setReminderFor(null)}
          onSaved={() => { setReminderFor(null); fetchLatestReminders().then(setReminders).catch(() => {}); }} />
      )}

      <Modal
        open={addOpen}
        title="Add Collections Item"
        onClose={() => setAddOpen(false)}
        actions={[
          { label: "Cancel", className: "btn-ghost", onClick: () => setAddOpen(false) },
          { label: "Add Item", className: "btn-primary", onClick: handleAddItem },
        ]}
      >
        <div className="tmpl-field" style={{ marginBottom: 12 }}>
          <label>Lab</label>
          <SearchSelect value={addLabId} onChange={setAddLabId} options={labSelectOptions(labOptions)} placeholder="Search a lab…"
            inputStyle={{ width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit" }} />
        </div>
        <div className="tmpl-field" style={{ marginBottom: 12 }}>
          <label>Feature / Description</label>
          <input value={addLabel} onChange={(e) => setAddLabel(e.target.value)} placeholder="e.g. Home Collection add-on"
            style={{ width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit" }} />
        </div>
        <div className="tmpl-field" style={{ marginBottom: 12 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600, cursor: "pointer" }}>
            <input type="checkbox" checked={addTrial} onChange={(e) => setAddTrial(e.target.checked)} /> Trial / free (nothing owed yet)
          </label>
        </div>
        {!addTrial && (
          <div className="tmpl-field">
            <label>Amount Owed ({addLabId && labsById[addLabId]?.region === "ROW" ? "$" : "₹"})</label>
            <input type="number" min="0" value={addAmount} onChange={(e) => setAddAmount(e.target.value)}
              style={{ width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit" }} />
          </div>
        )}
        {addError && <div style={{ color: "var(--bad)", fontSize: 12, marginTop: 8 }}>Pick a lab, a description, and an amount (or mark it trial/free).</div>}
      </Modal>
    </div>
  );
}
