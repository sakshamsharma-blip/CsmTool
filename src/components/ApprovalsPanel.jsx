import { useEffect, useMemo, useState } from "react";
import { SUPABASE_CONFIGURED } from "../supabaseClient";
import { fetchChurnLog, ensureDemoChurn, confirmChurn, rejectChurn, updateChurnEvent, deleteChurnEvent, churnTypeLabel, churnWhy, confirmMessage, updatedMessage, isExit } from "../lib/churn";
import { fmtMoney, fmtAmount, toINR } from "../lib/format";
import ChurnDrawer from "./ChurnDrawer";

// Inbox → Account → "Waiting for your approval" (decision Dec 17 2026). Every churn, contraction and transfer request a plain
// CSM logged that a CSM Lead / Manager / Admin still has to confirm, read straight from churn_log (so it's always current —
// once someone approves or rejects one it leaves the list for everyone). A Lead gets Approve / Reject on each row and
// Approve all; clicking a row opens the same side panel as the Churn Report (full details, history, Confirm / Reject).
// A plain CSM sees their own requests as "Waiting for a CSM Lead", without the buttons. Shown only when something is waiting.
// `labIds` = the labs the inbox is scoped to (My Labs / Team View / CSM / Lab Type).

const fmtDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : "");
const TYPE_PILL = { Churned: "churn-pill-churn", Contraction: "status-AtRisk", Transferred: "churn-pill-transfer" };

export default function ApprovalsPanel({ allLabs, labIds, viewer, idByName, onOpenLab, onPatchLab, showToast }) {
  const isLead = viewer.isHead;
  const actorId = idByName?.[viewer.myName] || idByName?.[viewer.currentCSM] || null;
  const [events, setEvents] = useState([]);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);

  async function load() {
    if (!SUPABASE_CONFIGURED) ensureDemoChurn(allLabs);
    try { setEvents(await fetchChurnLog({ all: true })); } catch { /* the Churn Report shows the error; nothing to approve here */ }
  }
  useEffect(() => { load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const labsById = useMemo(() => Object.fromEntries(allLabs.map((l) => [l.id, l])), [allLabs]);
  const nameById = useMemo(() => Object.fromEntries(Object.entries(idByName || {}).map(([n, id]) => [id, n])), [idByName]);
  const pending = events.filter((e) => e.confirmation === "pending" && !e.parentEventId && labIds.has(e.labId));
  const childCount = (e) => events.filter((c) => c.parentEventId === e.id && c.confirmation === "pending").length;
  const requestedBy = (e) => nameById[e.createdBy] || labsById[e.labId]?.csm || "—";
  const ctx = { labsById, idByName, actorId, isLead, events };

  if (!pending.length) return null;

  const amountOf = (e) => {
    const lab = labsById[e.labId];
    return e.churnType === "Transferred" ? <>{fmtMoney(e.previousMrr || 0, lab?.region)} <span className="fb-faint">at transfer · not a loss</span></> : fmtMoney(e.mrrLost, lab?.region);
  };

  function done(patches) {
    Object.entries(patches || {}).forEach(([id, p]) => onPatchLab?.(id, p));
    window.dispatchEvent(new Event("inbox-changed")); // the sidebar / tab counts
  }
  async function run(fn, ok) {
    setBusy(true);
    try { const res = await fn(); done(res?.patches); await load(); setOpen(null); showToast(typeof ok === "function" ? ok(res) : ok); }
    catch (err) { showToast(`⚠ ${err.message}`); }
    finally { setBusy(false); }
  }
  const approve = (e) => run(() => confirmChurn(e, ctx), confirmMessage(e));
  function rejectAsk(e) {
    const reason = window.prompt(`Reject this ${churnTypeLabel(e.churnType).toLowerCase()} request for ${labsById[e.labId]?.name || "the lab"}? Why? (required)`, "");
    if (reason === null) return;
    if (!reason.trim()) { showToast("⚠ A reason is needed to reject a request."); return; }
    run(() => rejectChurn(e, reason.trim(), ctx), `${churnTypeLabel(e.churnType)} request rejected.`);
  }
  async function approveAll() {
    const n = (t) => pending.filter((e) => e.churnType === t).length;
    const loss = pending.filter((e) => !isExit(e.churnType) || e.churnType === "Churned").reduce((s, e) => s + toINR(e.mrrLost, labsById[e.labId]?.region), 0);
    const parts = [[n("Churned"), "churn"], [n("Contraction"), "contraction"], [n("Transferred"), "transfer"]].filter(([c]) => c).map(([c, w]) => `${c} ${w}${c === 1 ? "" : "s"}`);
    const exits = n("Churned") + n("Transferred");
    const msg = `Approve ${pending.length} request${pending.length === 1 ? "" : "s"} — ${parts.join(", ")}?\n\nMRR impact: ${fmtAmount(loss)}.`
      + (exits ? `\n${exits} lab${exits === 1 ? "" : "s"} will be marked Churned / Transferred and get MRR 0.` : "")
      + (n("Contraction") ? "\nContractions only start counting in the report; the labs' MRR isn't changed." : "");
    if (!window.confirm(msg)) return;
    setBusy(true);
    const failed = [];
    for (const e of pending) {
      try { const res = await confirmChurn(e, ctx); done(res?.patches); }
      catch (err) { failed.push(`${labsById[e.labId]?.name || e.labId}: ${err.message}`); }
    }
    await load();
    setBusy(false);
    showToast(failed.length ? `⚠ ${pending.length - failed.length} approved, ${failed.length} failed — ${failed.join("; ")}` : `${pending.length} request${pending.length === 1 ? "" : "s"} approved.`);
  }

  return (
    <div className="table-card appr-card">
      <div className="appr-head">
        <h3>{isLead ? "Waiting for your approval" : "Your requests waiting for a CSM Lead"} <span className="appr-count">{pending.length}</span></h3>
        <span className="fb-faint" style={{ fontSize: 12 }}>{isLead ? "Churn, contraction and transfer requests from CSMs. Click a row for the full details." : "A CSM Lead confirms each one before it counts. Click a row for the details."}</span>
        {isLead && pending.length > 1 && <button type="button" className="btn btn-primary btn-sm" style={{ marginLeft: "auto" }} disabled={busy} onClick={approveAll}>Approve all ({pending.length})</button>}
      </div>
      <div className="table-scroll">
        <table className="appr-table">
          <thead>
            <tr><th>Lab</th><th>Type</th><th>Category</th><th>MRR Impact</th><th>Effective Date</th><th>Requested By</th><th>Reason</th><th>{isLead ? "Action" : "Status"}</th></tr>
          </thead>
          <tbody>
            {pending.map((e) => {
              const lab = labsById[e.labId];
              const kids = childCount(e);
              return (
                <tr key={e.id} className="clickable" onClick={() => setOpen(e)}>
                  <td><span className="lab-name clickable" onClick={(ev) => { ev.stopPropagation(); onOpenLab(e.labId); }}>{lab?.name || e.labId}</span>{kids > 0 && <span className="fb-faint"> + {kids} child lab{kids === 1 ? "" : "s"}</span>}</td>
                  <td><span className={`status-pill ${TYPE_PILL[e.churnType]}`}>{churnTypeLabel(e.churnType)}</span></td>
                  <td>{e.category || "—"}</td>
                  <td className="mrr-cell">{amountOf(e)}</td>
                  <td>{fmtDay(e.effectiveDate)}</td>
                  <td>{requestedBy(e)}<div className="fb-faint" style={{ fontSize: 11 }}>{fmtWhen(e.loggedAt)}</div></td>
                  <td title={churnWhy(e)}>{e.reasonCategory || (e.churnType === "Transferred" ? "Moved to Support" : "—")}<div className="fb-faint appr-why">{churnWhy(e)}</div></td>
                  <td onClick={(ev) => ev.stopPropagation()}>
                    {isLead ? (
                      <span style={{ display: "flex", gap: 6 }}>
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => approve(e)}>Approve</button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => rejectAsk(e)}>Reject</button>
                      </span>
                    ) : <span className="status-pill status-AtRisk">Waiting for a CSM Lead</span>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open && (
        <ChurnDrawer key={open.id} event={open} labs={allLabs} labsById={labsById} events={events} isLead={isLead} saving={busy}
          onClose={() => setOpen(null)}
          onSave={(form) => run(() => updateChurnEvent(open, form, ctx), updatedMessage)}
          onConfirm={approve}
          onReject={(e, reason) => run(() => rejectChurn(e, reason, ctx), `${churnTypeLabel(e.churnType)} request rejected.`)}
          onReverse={() => {}}
          onDelete={(e) => { if (window.confirm(`Delete this ${churnTypeLabel(e.churnType).toLowerCase()} request?`)) run(() => deleteChurnEvent(e, ctx), "Request deleted."); }} />
      )}
    </div>
  );
}
