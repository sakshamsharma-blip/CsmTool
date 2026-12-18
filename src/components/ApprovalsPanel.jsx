import { useEffect, useMemo, useState } from "react";
import { SUPABASE_CONFIGURED } from "../supabaseClient";
import { fetchChurnLog, ensureDemoChurn, confirmChurn, rejectChurn, updateChurnEvent, deleteChurnEvent, churnTypeLabel, churnWhy, confirmMessage, updatedMessage, isExit } from "../lib/churn";
import { fmtMoney, fmtAmount, toINR } from "../lib/format";
import ChurnDrawer from "./ChurnDrawer";

// Inbox → Approvals (decision Dec 17 2026; its own Inbox tab, #/inbox-approvals). Every churn, contraction and transfer request a plain
// CSM logged that a CSM Lead / Manager / Admin still has to confirm, read straight from churn_log (so it's always current —
// once someone approves or rejects one it leaves the list for everyone). A Lead gets Approve / Reject on each card and
// Approve all; "View full details" opens the same side panel as the Churn Report (full details, history, Confirm / Reject).
// A plain CSM sees their own requests as "Waiting for a CSM Lead", without the buttons. Each request is a card with every
// detail on it (category, dates, previous / current MRR, impact, reason, explanation, recovery, who asked and when).
// `labIds` = the labs the inbox is scoped to (My Labs / Team View / CSM / Lab Type).

const fmtDay = (d) => (d ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const fmtWhen = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "");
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
  const pending = events.filter((e) => e.confirmation === "pending" && !e.parentEventId && labIds.has(e.labId))
    .sort((a, b) => (a.loggedAt || "").localeCompare(b.loggedAt || "")); // oldest request first
  const childCount = (e) => events.filter((c) => c.parentEventId === e.id && c.confirmation === "pending").length;
  const requestedBy = (e) => nameById[e.createdBy] || labsById[e.labId]?.csm || "—";
  const ctx = { labsById, idByName, actorId, isLead, events };

  if (!pending.length) return <div className="table-card" style={{ padding: 24, color: "var(--text-faint)", fontSize: 13 }}>{isLead ? "Nothing waiting for your approval — you're all caught up." : "None of your requests are waiting for a CSM Lead."}</div>;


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
    <div>
      <div className="appr-head">
        <h3>{isLead ? "Waiting for your approval" : "Your requests waiting for a CSM Lead"} <span className="appr-count">{pending.length}</span></h3>
        <span className="fb-faint" style={{ fontSize: 12.5 }}>{isLead ? "Churn, contraction and transfer requests from CSMs — oldest first. Approve or reject each, or open one for its full history." : "A CSM Lead confirms each one before it counts. Open one for its full details."}</span>
        {isLead && pending.length > 1 && <button type="button" className="btn btn-primary" style={{ marginLeft: "auto" }} disabled={busy} onClick={approveAll}>Approve all ({pending.length})</button>}
      </div>
      {pending.map((e) => {
        const lab = labsById[e.labId];
        const kids = childCount(e);
        const transfer = e.churnType === "Transferred";
        return (
          <div key={e.id} className={`table-card appr-item appr-${e.churnType}`}>
            <div className="appr-item-head">
              <span className={`status-pill ${TYPE_PILL[e.churnType]}`}>{churnTypeLabel(e.churnType)}</span>
              <span className="lab-name clickable appr-lab" onClick={() => onOpenLab(e.labId)}>{lab?.name || e.labId}</span>
              <span className="fb-faint">{lab?.labCode || e.labId} · {lab?.csm || "—"}</span>
              {kids > 0 && <span className="appr-chip">+ {kids} child lab{kids === 1 ? "" : "s"}, approved together</span>}
              <span className="fb-faint" style={{ marginLeft: "auto", fontSize: 12 }}>Requested by <b>{requestedBy(e)}</b>{e.loggedAt ? ` · ${fmtWhen(e.loggedAt)}` : ""}</span>
            </div>
            <div className="appr-grid">
              <div><span>Category</span><b>{e.category || "—"}</b></div>
              <div><span>{transfer ? "Transfer Date" : "Effective Date"}</span><b>{fmtDay(e.effectiveDate)}</b></div>
              <div><span>{transfer ? "MRR at Transfer" : "Previous MRR"}</span><b>{fmtMoney(e.previousMrr || 0, lab?.region)}</b></div>
              {!transfer && <div><span>Current MRR</span><b>{fmtMoney(e.currentMrr || 0, lab?.region)}</b></div>}
              <div><span>MRR Impact</span><b className={transfer ? "" : "appr-loss"}>{transfer ? "Not a loss" : `${fmtMoney(e.mrrLost, lab?.region)}${e.previousMrr ? ` (−${Math.round((e.mrrLost / e.previousMrr) * 100)}%)` : ""}`}</b></div>
              <div><span>{transfer ? "Moved To" : "Reason"}</span><b>{transfer ? `${e.category || "Support"} team` : e.reasonCategory || "Not set"}</b></div>
              {!transfer && e.recoveryStatus && <div><span>Recovery</span><b>{e.recoveryStatus}{e.recoveryMrr ? ` · ${fmtMoney(e.recoveryMrr, lab?.region)}` : ""}</b></div>}
              {e.source === "lost_after_purchase" && <div><span>Source</span><b>Lost after Purchase</b></div>}
            </div>
            {churnWhy(e) && <div className="appr-why"><span>{transfer ? "Why it moved to Support" : "Explanation"}</span>{churnWhy(e)}</div>}
            {!transfer && e.recoveryRemarks && <div className="appr-why"><span>Recovery remarks</span>{e.recoveryRemarks}</div>}
            <div className="appr-actions">
              {isExit(e.churnType) && <span className="fb-faint" style={{ fontSize: 12 }}>Approving marks the lab {e.churnType} and sets its MRR to 0.</span>}
              {!isExit(e.churnType) && <span className="fb-faint" style={{ fontSize: 12 }}>Approving makes it count in the Churn Report; the lab's MRR isn't changed.</span>}
              <span style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                <button type="button" className="btn btn-ghost" onClick={() => setOpen(e)}>View full details</button>
                {isLead ? (
                  <>
                    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => rejectAsk(e)}>Reject</button>
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => approve(e)}>Approve</button>
                  </>
                ) : <span className="status-pill status-AtRisk" style={{ alignSelf: "center" }}>Waiting for a CSM Lead</span>}
              </span>
            </div>
          </div>
        );
      })}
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
