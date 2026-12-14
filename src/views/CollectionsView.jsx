import { useEffect, useState, useMemo } from "react";
import { useSessionState } from "../lib/useSessionState";
import { SUPABASE_CONFIGURED } from "../supabaseClient";
import { fmtAmount, fmtMoney, toINR } from "../lib/format";
import { computeLabRollup, flattenRollup } from "../lib/labRollup";
import { fetchAllCollectionsItems, addCollectionsItem, fetchLatestReminders, labDueSummary, dueText, isLateStatus, daysSince, AGING_COLORS, COLLECTION_STATUSES, CRITICAL_DAYS } from "../lib/collections";
import { fetchAllInvoices } from "../lib/invoices";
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
import { toLocalISODate } from "../lib/dates";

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

  async function loadAll() {
    if (!SUPABASE_CONFIGURED) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const [collItems, inv, rem] = await Promise.all([fetchAllCollectionsItems(), fetchAllInvoices(), fetchLatestReminders().catch(() => ({}))]);
      setItems(collItems);
      setInvoices(inv);
      setReminders(rem);
    }
    catch (err) { setError(err.message || "Failed to load collections."); }
    finally { setLoading(false); }
  }
  useEffect(() => { loadAll(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  if (!SUPABASE_CONFIGURED) {
    return <div className="table-card" style={{ padding: 40, textAlign: "center", color: "var(--text-faint)" }}>Demo mode — Collections needs a database connected.</div>;
  }
  if (loading) return <div style={{ padding: 30, textAlign: "center", color: "var(--text-faint)" }}>Loading collections…</div>;
  if (error) return <div className="error-banner">Couldn't load collections — {error}</div>;

  const scopeLabel = teamAll ? "the whole team" : scopeCsm;

  const allRows = computeLabRollup(labs);
  const rows = scopeCsm ? allRows.filter((r) => r.csm === scopeCsm || r.children.some((c) => c.csm === scopeCsm)) : allRows;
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

  return (
    <div>
      <h1 className="page-title">
        Collections
        <InfoTip>Upload a lab's invoice on its own Collections tab — the invoice date, amount and type (Monthly / Quarterly / Half-yearly / Annual, or a one-off Pro-Rata) are read automatically and you confirm before saving. Invoices track what's billed and still owed here; they don't change any lab's MRR. Due date is the last day to pay (invoice date + that lab's Credit Days − 1), so it's overdue from the next day — e.g. invoice Oct 1 with 7 credit days is due Oct 7 and 1 day overdue on Oct 8. Each lab's status comes from its oldest unpaid invoice or item: Paid up (nothing outstanding), Upcoming (due date still ahead), Due today, Overdue (1–29 days past) or Critical (30+ days past). Log Reminder only records that you chased the lab — nothing is sent.</InfoTip>
      </h1>
      <p className="page-sub">Outstanding dues for labs assigned to <b>{scopeLabel}</b>.</p>

      <ScopeToggle isHead={isHead} scope={scope} setScope={setScope} csmFilter={csmFilter} setCsmFilter={setCsmFilter} csmNames={teamNames} labType={labType} setLabType={setLabType} aside={<FxRate />} />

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
