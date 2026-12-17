import { useEffect, useState } from "react";
import SearchSelect from "./SearchSelect";
import { labSelectOptions } from "../lib/selectOptions";
import { fmtMoney } from "../lib/format";
import { todayISO } from "../lib/dates";
import {
  CHURN_CATEGORIES, isListedCategory, CHURN_REASONS, RECOVERY_STATUSES, CONFIRMATION_LABEL, churnTypeLabel, fetchChurnChanges,
  isExit, TRANSFER_TEAMS, transferDates,
} from "../lib/churn";
import { isOutOfBook } from "../lib/labRollup";

const pickStyle = { width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit", background: "var(--surface)", color: "var(--text)" };
const MAX = 1000; // detailed explanation / remarks (raised from 500, Dec 17 2026)
const fmtDay = (d) => new Date(d + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

// Add / edit one churn or contraction event (Financial Reports → Churn Report, and Log Churn on a lab page).
// `labs` = the labs this person may log on (a CSM: only their own) — the pickers offer nothing else.
// `event` = the entry being edited, or null to add one. `presetLabId` fills in the lab (lab page). For a Lead, an existing
// entry also shows Confirm / Reject (pending churn or transfer) or Reverse (confirmed). Every action is handed to the parent.
// Three kinds (Dec 17 2026): Churn (full loss), Contraction (partial loss) and Transfer (moved to the Support team — not a
// loss). `events` = every entry, so a contraction on a transferred lab can be kept to the months CS managed it.
const OTHER_CAT = "__other";

export default function ChurnDrawer({ event, presetLabId, presetType, labs, labsById, events = [], isLead, saving, onClose, onSave, onConfirm, onReject, onReverse, onDelete }) {
  const adding = !event;
  const [error, setError] = useState("");
  const [form, setForm] = useState(() => ({
    labId: event?.labId || presetLabId || "",
    churnType: event?.churnType || presetType || "Churned",
    effectiveDate: event?.effectiveDate || todayISO(),
    category: event?.churnType === "Transferred" ? event.category || TRANSFER_TEAMS[0]
      : event?.category && !isListedCategory(event.category) ? OTHER_CAT : event?.category || (presetType === "Transferred" ? TRANSFER_TEAMS[0] : ""),
    otherCategory: event?.churnType !== "Transferred" && event?.category && !isListedCategory(event.category) ? event.category : "",
    previousMrr: event?.previousMrr != null ? String(event.previousMrr) : event ? String(event.mrrLost || "") : presetLabId ? String(labsById[presetLabId]?.mrr || "") : "",
    currentMrr: event?.currentMrr != null ? String(event.currentMrr) : "",
    reasonCategory: event?.reasonCategory || "",
    explanation: event?.explanation || event?.reason || "",
    recoveryStatus: event?.recoveryStatus || "",
    recoveryMrr: event?.recoveryMrr != null ? String(event.recoveryMrr) : "",
    expectedRecoveryDate: event?.expectedRecoveryDate || "",
    recoveryRemarks: event?.recoveryRemarks || "",
    target: "", // a parent with child labs: "__all" (churn only), "__parent", or a child lab's id — required
  }));
  const [history, setHistory] = useState([]);
  const [rejecting, setRejecting] = useState(false);
  const [rejectReason, setRejectReason] = useState("");
  useEffect(() => { if (event?.id) fetchChurnChanges(event.id).then(setHistory); }, [event?.id]);

  const set = (k, v) => { setError(""); setForm((f) => ({ ...f, [k]: v })); };
  const parentLab = labsById[form.labId];
  // A parent with child labs must say which lab the entry is for: all labs (churn only), the parent itself, or one child.
  const childOptions = adding && parentLab && parentLab.type !== "Child"
    ? labs.filter((c) => c.type === "Child" && c.parent === parentLab.id && !isOutOfBook(c)).sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const childId = form.target && !form.target.startsWith("__") ? form.target : "";
  const lab = (childId && labsById[childId]) || parentLab;
  const sym = lab?.region === "ROW" ? "$" : "₹";
  // `churn` = the whole lab leaves the CS book (a full churn or a transfer); `transfer` = moved to Support, not a loss.
  const churn = isExit(form.churnType);
  const transfer = form.churnType === "Transferred";
  const noun = transfer ? "transfer" : churn ? "churn" : "contraction";
  const prev = parseFloat(form.previousMrr) || 0;
  const cur = churn ? 0 : parseFloat(form.currentMrr) || 0;
  const impact = transfer ? 0 : Math.max(0, prev - cur);
  const movedOn = transferDates(events)[lab?.id];
  const allLabsPicked = churn && form.target === "__all";
  const targetOptions = parentLab ? [
    ...(churn ? [{ value: "__all", label: `All labs — ${parentLab.name} + ${childOptions.length} child lab${childOptions.length === 1 ? "" : "s"}` }] : []),
    { value: "__parent", label: `${parentLab.name} only (parent lab)`, hint: parentLab.labCode || parentLab.id },
    ...labSelectOptions(childOptions),
  ] : [];
  const locked = !!event && isExit(event.churnType) && event.confirmation === "confirmed";

  function pickLab(id) {
    setForm((f) => ({ ...f, labId: id, target: "", previousMrr: String(labsById[id]?.mrr || "") }));
    setError("");
  }
  function pickTarget(v) {
    const child = v && !v.startsWith("__") ? v : "";
    setForm((f) => ({ ...f, target: v || "", previousMrr: String(labsById[child || f.labId]?.mrr || "") }));
    setError("");
  }
  function pickType(t) {
    if (locked) return;
    setForm((f) => ({
      ...f, churnType: t, target: !isExit(t) && f.target === "__all" ? "" : f.target,
      category: t === "Churned" ? "Full Lab" : t === "Transferred" ? TRANSFER_TEAMS[0] : f.category === "Full Lab" || TRANSFER_TEAMS.includes(f.category) ? "" : f.category,
    }));
  }

  function save() {
    if (!form.labId) return setError("Select a lab.");
    if (childOptions.length > 0 && !form.target) return setError(`Choose which lab — ${churn ? "all labs, " : ""}${parentLab.name} only, or one of its child labs.`);
    if (!form.effectiveDate) return setError(`Add the ${transfer ? "transfer" : "effective"} date.`);
    if (form.effectiveDate > todayISO()) return setError(`The ${transfer ? "transfer" : "effective"} date can't be in the future.`);
    if (adding && churn && isOutOfBook(lab)) return setError(`${lab.name} is already ${lab.status}. Reverse that first to log a ${noun}.`);
    // A transferred lab can still get a contraction, but only for the months CS managed it.
    if (!churn && movedOn && form.effectiveDate > movedOn) return setError(`${lab.name} moved to Support on ${fmtDay(movedOn)} — a contraction here must be dated on or before that day.`);
    if (!churn && !form.category) return setError("Choose what was reduced (category / module).");
    if (!churn && form.category === OTHER_CAT && !form.otherCategory.trim()) return setError("Type the category (you picked Other…).");
    if (transfer ? form.previousMrr === "" || prev < 0 : !(prev > 0)) return setError(transfer ? "Enter the lab's MRR at the transfer." : "Enter the previous MRR.");
    if (!churn && form.currentMrr === "") return setError("Enter the current MRR (what's left after the reduction).");
    if (!churn && cur >= prev) return setError("Current MRR must be lower than previous MRR for a contraction.");
    if (!transfer && !form.reasonCategory) return setError("Choose a reason.");
    if (!form.explanation.trim()) return setError(transfer ? "Add a note about the transfer." : "Add the detailed explanation.");
    const { target: _t, otherCategory: _o, ...rest } = form;
    const category = transfer ? form.category || TRANSFER_TEAMS[0] : churn ? "Full Lab" : form.category === OTHER_CAT ? form.otherCategory.trim() : form.category;
    onSave({ ...rest, labId: childId || form.labId, category, childIds: allLabsPicked ? childOptions.map((c) => c.id) : [] });
  }

  const statusTone = event?.confirmation === "pending" ? "warn" : event?.confirmation === "confirmed" ? "" : "dim";

  return (
    <>
      <div className="drawer-backdrop show" onClick={onClose} />
      <div className="drawer show" role="dialog" aria-label={adding ? "Add Churn / Contraction / Transfer" : "Edit Churn / Contraction / Transfer"}>
        <div className="drawer-head">
          <div>
            <h2>{adding ? "Add Churn / Contraction / Transfer" : `Edit ${churnTypeLabel(event.churnType)}`}</h2>
            <p>{event?.source === "lost_after_purchase" ? "Added automatically by Lost after Purchase" : transfer ? "Record a lab moving from CS to the Support team" : "Record a lab's revenue loss"}</p>
          </div>
          <button className="drawer-close" onClick={onClose} aria-label="Close">&times;</button>
        </div>
        <div className="drawer-body">
          {event && (isExit(event.churnType) || event.confirmation !== "confirmed") && (
            <div className={statusTone === "warn" ? "warn-banner" : "info-banner"} style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span style={{ flex: "1 1 220px" }}>
                <b>{CONFIRMATION_LABEL[event.confirmation]}</b>
                {event.confirmation === "pending" && (isExit(event.churnType)
                  ? ` — a CSM Lead confirms it before the lab is marked ${event.churnType} and its MRR set to 0.`
                  : " — a CSM Lead confirms it before it counts in the report. The lab's MRR isn't changed either way.")}
                {event.confirmation === "confirmed" && (isExit(event.churnType)
                  ? ` — the lab is ${event.churnType} and its MRR is 0${event.churnType === "Transferred" ? ` from ${fmtDay(event.effectiveDate)}` : ""}. Reverse puts back its status and the previous MRR.`
                  : " — counted in the report.")}
                {event.confirmation === "rejected" && event.rejectReason && ` — ${event.rejectReason}`}
              </span>
              {isLead && event.confirmation === "pending" && !rejecting && (
                <>
                  <button className="btn btn-primary" disabled={saving} onClick={() => onConfirm(event)}>Confirm {churnTypeLabel(event.churnType).toLowerCase()}</button>
                  <button className="btn btn-ghost" disabled={saving} onClick={() => setRejecting(true)}>Reject</button>
                </>
              )}
              {isLead && event.confirmation === "confirmed" && isExit(event.churnType) && (
                <button className="btn btn-ghost" disabled={saving} onClick={() => onReverse(event)}>Reverse {churnTypeLabel(event.churnType).toLowerCase()}</button>
              )}
              {rejecting && (
                <div style={{ flex: "1 1 100%", display: "flex", gap: 8 }}>
                  <input style={{ ...pickStyle, flex: 1 }} value={rejectReason} onChange={(e) => setRejectReason(e.target.value)} placeholder="Why is it rejected? (required)" aria-label="Reject reason" />
                  <button className="btn btn-primary" disabled={saving || !rejectReason.trim()} onClick={() => onReject(event, rejectReason.trim())}>Reject</button>
                  <button className="btn btn-ghost" onClick={() => setRejecting(false)}>Cancel</button>
                </div>
              )}
            </div>
          )}
          <div className="form-card">
            <div className="fsection">
              <h4>1. Basic Details</h4>
              <div className="frow two">
                <div className="field">
                  <label>Lab <span className="req">*</span></label>
                  {adding && !presetLabId
                    // Churned labs aren't offered; a Transferred lab is, for a contraction from its CS months.
                    ? <SearchSelect value={form.labId} onChange={pickLab} options={labSelectOptions(labs.filter((l) => l.status !== "Churned"))} placeholder="Search and select lab" inputStyle={pickStyle} />
                    : <input readOnly value={lab?.name || form.labId} />}
                  {!adding && lab?.type === "Child" && labsById[lab.parent] && <div className="hint">Child lab of {labsById[lab.parent].name}.</div>}
                </div>
                <div className="field">
                  <label>CSM</label>
                  <input readOnly value={lab?.csm || "—"} />
                  <div className="hint">The lab's CSM.</div>
                </div>
              </div>
              {childOptions.length > 0 && (
                <div className="field" style={{ marginBottom: 12 }}>
                  <label>Which lab? <span className="req">*</span></label>
                  <SearchSelect value={form.target} onChange={pickTarget} options={targetOptions} placeholder="Choose all labs, the parent lab or a child lab" inputStyle={pickStyle} />
                  <div className="hint">{parentLab.name} has {childOptions.length} child lab{childOptions.length === 1 ? "" : "s"}. Pick the one this {noun} is for{churn ? ", or all labs" : ""}.</div>
                </div>
              )}
              <div className="field" style={{ maxWidth: 220, marginBottom: 12 }}>
                <label>{transfer ? "Transfer Date" : "Effective Date"} <span className="req">*</span></label>
                <input type="date" max={!churn && movedOn ? movedOn : todayISO()} value={form.effectiveDate} onChange={(e) => set("effectiveDate", e.target.value)} aria-label="Effective Date" />
                {!churn && movedOn && <div className="hint">Moved to Support on {fmtDay(movedOn)} — date it on or before then.</div>}
              </div>
              <div className="field" style={{ marginBottom: 12 }}>
                <label>Event Type <span className="req">*</span></label>
                <div className="hierarchy-choice" style={{ marginBottom: 0 }} role="radiogroup" aria-label="Event Type">
                  {[["Churned", "Churn", "Full subscription closure"], ["Contraction", "Contraction", "Partial revenue reduction"], ["Transferred", "Transfer", "Moved to the Support team"]].map(([k, label, sub]) => (
                    <div key={k} role="radio" aria-checked={form.churnType === k} tabIndex={0} className={`hchoice${form.churnType === k ? " selected" : ""}`}
                      style={locked && form.churnType !== k ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
                      onClick={() => pickType(k)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") pickType(k); }}>
                      <b>{label}</b><span>{sub}</span><span className="dot" />
                    </div>
                  ))}
                </div>
              </div>
              <div className="field">
                <label>{transfer ? "Transferred To" : "Event Category"} <span className="req">*</span></label>
                {transfer
                  ? <input readOnly value={`${form.category || TRANSFER_TEAMS[0]} team`} aria-label="Transferred To" />
                  : churn
                  ? <input readOnly value="Full Lab (Complete Churn)" />
                  : (
                    <select value={form.category} onChange={(e) => set("category", e.target.value)} aria-label="Event Category">
                      <option value="">Select category / module</option>
                      {CHURN_CATEGORIES.filter((c) => c !== "Full Lab").map((c) => <option key={c} value={c}>{c}</option>)}
                      <option value={OTHER_CAT}>Other… (type it)</option>
                    </select>
                  )}
                {!churn && form.category === OTHER_CAT && (
                  <input style={{ marginTop: 6 }} maxLength={80} autoFocus value={form.otherCategory} onChange={(e) => set("otherCategory", e.target.value)}
                    placeholder="Type what was reduced, e.g. Lab Analytics" aria-label="Other category" />
                )}
              </div>
              {churn && adding && !isLead && (
                <div className="hint" style={{ marginTop: 8, fontSize: 11.5, color: "var(--text-dim)" }}>
                  This is a request: a CSM Lead confirms it before the lab is marked {transfer ? "Transferred" : "Churned"} and its MRR set to 0.
                </div>
              )}
              {transfer && (
                <div className="info-banner" style={{ marginTop: 12, marginBottom: 0 }}>
                  A transfer is <b>not a churn</b>: it never counts as revenue lost. Once confirmed, the lab is marked Transferred and its MRR
                  is 0 from the transfer date, so it leaves the CS team's MRR and lab counts. Log any reduction from the months CS managed it
                  as a separate <b>Contraction</b>, dated on or before the transfer.
                </div>
              )}
              {allLabsPicked && (
                <div className="warn-banner" style={{ marginTop: 12, marginBottom: 0 }}>
                  <b>This {transfer ? "transfers" : "churns"} all {childOptions.length + 1} labs:</b> {parentLab.name} and {childOptions.map((c) => c.name).join(", ")}. Each child lab gets its own entry with its own MRR.
                </div>
              )}
            </div>

            <div className="fsection">
              <h4>2. Financial Details</h4>
              <div className="frow" style={{ gridTemplateColumns: "1fr 1fr 1fr" }}>
                <div className="field">
                  <label>{transfer ? "MRR at Transfer" : "Previous MRR"} ({sym}) <span className="req">*</span></label>
                  <input type="number" min="0" value={form.previousMrr} onChange={(e) => set("previousMrr", e.target.value)} aria-label="Previous MRR" />
                </div>
                <div className="field">
                  <label>Current MRR ({sym}) {!churn && <span className="req">*</span>}</label>
                  {churn ? <input readOnly value="0" aria-label="Current MRR" /> : <input type="number" min="0" value={form.currentMrr} onChange={(e) => set("currentMrr", e.target.value)} aria-label="Current MRR" />}
                </div>
                <div className="field">
                  <label>{transfer ? "MRR Lost" : "MRR Impact"} ({sym})</label>
                  <input readOnly value={transfer ? "0 — not a loss" : impact} aria-label="MRR Impact" />
                </div>
              </div>
              <div className="hint" style={{ fontSize: 11, color: "var(--text-faint)" }}>
                {transfer ? (
                  <>MRR at transfer starts as the lab's MRR today — correct it if it was different on the transfer date. It is recorded for reference
                    (the "Transferred to Support" figures), never as a loss. The lab's MRR becomes 0 when the transfer is confirmed.</>
                ) : (
                  <>
                    {lab ? <>Impact {fmtMoney(impact, lab.region)} a month, worked out as previous − current. </> : null}
                    {churn ? "Previous MRR starts as the lab's MRR today." : "For a module or branch, enter that part's MRR before and after."}
                    {" "}Saving this entry never changes the lab's MRR{churn ? ", except when a churn is confirmed (MRR → 0)" : ""}.
                  </>
                )}
              </div>
            </div>

            <div className="fsection">
              <h4>3. {transfer ? "Transfer Note" : <>Reason &amp; Additional Information</>}</h4>
              {!transfer && (
                <div className="field" style={{ marginBottom: 12 }}>
                  <label>Reason <span className="req">*</span></label>
                  <select value={form.reasonCategory} onChange={(e) => set("reasonCategory", e.target.value)} aria-label="Reason">
                    <option value="">Select reason</option>
                    {CHURN_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
              )}
              <div className="field">
                <label>{transfer ? "Why it moved to Support" : "Detailed Explanation"} <span className="req">*</span></label>
                <textarea rows="3" maxLength={MAX} value={form.explanation} onChange={(e) => set("explanation", e.target.value)} style={{ resize: "vertical" }}
                  placeholder={transfer ? "e.g. Stable account with low engagement needs; handed over to Support from 1 Dec as agreed in the account review." : "e.g. Closed 2 of 5 collection centres after a rent increase; the main lab continues."} aria-label="Detailed Explanation" />
                <div className="hint" style={{ textAlign: "right" }}>{form.explanation.length}/{MAX}</div>
              </div>
            </div>

            {!transfer && <div className="fsection">
              <h4>4. Recovery Tracking <span style={{ fontWeight: 400, color: "var(--text-faint)" }}>(optional)</span></h4>
              <div className="frow" style={{ gridTemplateColumns: "1fr 1fr 1fr" }}>
                <div className="field">
                  <label>Recovery Status</label>
                  <select value={form.recoveryStatus} onChange={(e) => set("recoveryStatus", e.target.value)} aria-label="Recovery Status">
                    <option value="">Not set</option>
                    {RECOVERY_STATUSES.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label>Recovery MRR ({sym})</label>
                  <input type="number" min="0" value={form.recoveryMrr} onChange={(e) => set("recoveryMrr", e.target.value)} placeholder={form.recoveryStatus === "Recovered" ? String(impact || "") : ""} />
                </div>
                <div className="field">
                  <label>Expected Recovery Date</label>
                  <input type="date" value={form.expectedRecoveryDate} onChange={(e) => set("expectedRecoveryDate", e.target.value)} />
                </div>
              </div>
              <div className="field">
                <label>Remarks / Action Taken</label>
                <textarea rows="2" maxLength={MAX} value={form.recoveryRemarks} onChange={(e) => set("recoveryRemarks", e.target.value)} style={{ resize: "vertical" }} placeholder="e.g. Follow-up call with the owner on 12 Jan to re-offer Inventory at a branch discount." />
              </div>
            </div>}

            {event && (
              <div className="fsection">
                <h4>History</h4>
                <div style={{ fontSize: 12, color: "var(--text-dim)", display: "grid", gap: 6 }}>
                  <div>Logged {new Date(event.loggedAt).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}</div>
                  {history.map((h) => (
                    <div key={h.id}>
                      <b>{h.kind}</b> · {new Date(h.created_at).toLocaleString(undefined, { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
                      {h.note && <> — {h.note}</>}
                      {h.changes && <div style={{ color: "var(--text-faint)" }}>{Object.entries(h.changes).map(([k, [a, b]]) => `${k}: ${a ?? "—"} → ${b ?? "—"}`).join("; ")}</div>}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {!isLead && event?.churnType === "Contraction" && event.confirmation === "confirmed" && (
              <div className="hint" style={{ marginBottom: 8 }}>Changing the amounts, date or category sends this contraction back to a CSM Lead for approval. Recovery and the explanation can be updated freely.</div>
            )}
            {error && <div style={{ color: "var(--bad)", fontSize: 12 }} role="alert">{error}</div>}
          </div>
        </div>
        <div className="drawer-foot">
          {event && onDelete && !locked && (isLead || event.confirmation !== "confirmed") && <button className="btn btn-ghost" style={{ marginRight: "auto", color: "var(--bad)" }} disabled={saving} onClick={() => onDelete(event)}>Delete</button>}
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>
            {saving ? "Saving…" : adding ? (!isLead ? (transfer ? "Request Transfer" : churn ? "Request Churn" : "Request Contraction") : "Save") : "Update"}
          </button>
        </div>
      </div>
    </>
  );
}
