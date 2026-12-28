import { useState } from "react";
import Modal from "./Modal";
import TaskDueField from "./TaskDueField";
import { PITCH_ACTIVE_STATUSES } from "../lib/pitch";
import { STATUS_ACTIVE } from "../lib/adoption";
import { HINTS } from "../lib/hints";
import { CHURN_REASONS } from "../lib/churn";

const fieldStyle = { width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit" };

// Confirm step for every Expansion pitch-stage change (My Portfolio, Tasks → Pitch Reminders, a lab's Adoption
// tab — including its "Mark purchased" button; Tasks also uses it for In-plan status changes). A comment is REQUIRED for
// every change (decision, Oct 2026). "Purchased" asks the person to
// choose Priced or Trial (and the monthly charge if priced) because that stage is recorded as a purchase on the Expansion tab (not in Collections);
// "Lost after Purchase" asks for a reason (it goes to the Churn Report as a Contraction; MRR is untouched). Render it only while a change is pending
// (`{pending && <PitchStageModal … />}`) so its fields start fresh for each change.
// `childCount` (a parent's Adoption tab only): offers "Apply to child labs" — onConfirm then gets `toChildren: true`.
export default function PitchStageModal({ target, fromStatus, toStatus, onClose, onConfirm, childCount = 0 }) {
  const [comment, setComment] = useState("");
  const [toChildren, setToChildren] = useState(false);
  const [pricing, setPricing] = useState(""); // "" until chosen | "priced" | "trial"
  const [amount, setAmount] = useState("");
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [due, setDue] = useState("");
  const [reason, setReason] = useState("");
  // The item is (still) under way after this change — it has a task, which can be given a due date now.
  const askDue = toStatus === "Purchased" || PITCH_ACTIVE_STATUSES.includes(toStatus) || STATUS_ACTIVE.includes(toStatus);

  const isAdded = toStatus === "Purchased";
  const isLostAfterPurchase = toStatus === "Lost after Purchase";
  const trial = pricing === "trial";
  // Amounts are stored in the lab's own currency — ROW labs bill in USD, Domestic in INR.
  const sym = target.region === "ROW" ? "$" : "₹";

  async function handleConfirm() {
    let parsed = 0;
    if (!comment.trim()) { setError(true); return; }
    if (isAdded && !pricing) { setError(true); return; }
    if (isLostAfterPurchase && !reason) { setError(true); return; }
    if (isAdded && !trial) {
      parsed = parseFloat(amount);
      if (!parsed || parsed <= 0) { setError(true); return; }
    }
    setSaving(true);
    try {
      await onConfirm({ comment: comment.trim(), amount: parsed, isTrial: isAdded && trial, due: askDue ? due || null : null, reason: isLostAfterPurchase ? reason : null, toChildren: childCount > 0 && toChildren });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      title={`Change stage — ${target.label}`}
      onClose={saving ? () => {} : onClose}
      actions={[
        { label: "Cancel", className: "btn-ghost", onClick: onClose, disabled: saving },
        { label: saving ? "Saving…" : isAdded ? "Confirm Purchased" : "Confirm", className: "btn-primary", onClick: handleConfirm, disabled: saving },
      ]}
    >
      <div style={{ fontSize: 13, marginBottom: 14 }}>
        <b>{fromStatus || "—"}</b> <span style={{ color: "var(--text-faint)" }}>→</span> <b style={{ color: "var(--accent)" }}>{toStatus}</b>
      </div>

      {isAdded && (
        <>
          <div className="tmpl-field" style={{ marginBottom: 12 }}>
            <label>Priced or trial?</label>
            <div style={{ display: "flex", gap: 16, marginTop: 4 }}>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, cursor: "pointer" }}>
                <input type="radio" name="pricing" checked={pricing === "priced"} onChange={() => { setPricing("priced"); setError(false); }} /> Priced
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: 6, fontWeight: 600, cursor: "pointer" }}>
                <input type="radio" name="pricing" checked={pricing === "trial"} onChange={() => { setPricing("trial"); setError(false); }} /> Trial / free (charges can be added later)
              </label>
            </div>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--text-dim)", marginBottom: 10 }}>Once purchased, this feature moves onto the In-plan list (starting at Onboarding / Setup) and is tracked through to Adopted.</div>
          {pricing === "priced" && (
            <div className="tmpl-field" style={{ marginBottom: 12 }}>
              <label>Added Monthly Cost ({sym})</label>
              <input type="number" min="0" placeholder="e.g. 5000" value={amount} onChange={(e) => { setAmount(e.target.value); setError(false); }} style={fieldStyle} />
            </div>
          )}
        </>
      )}

      {isLostAfterPurchase && (
        <div className="tmpl-field" style={{ marginBottom: 12 }}>
          <label>Reason <span style={{ color: "var(--bad)" }}>*</span></label>
          <select value={reason} onChange={(e) => { setReason(e.target.value); setError(false); }} style={fieldStyle} aria-label="Reason">
            <option value="">Select reason</option>
            {CHURN_REASONS.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </div>
      )}
      <div className="tmpl-field">
        <label>Comment <span style={{ color: "var(--bad)" }}>*</span></label>
        <textarea rows="3" style={{ ...fieldStyle, resize: "vertical" }} value={comment} onChange={(e) => { setComment(e.target.value); setError(false); }}
          placeholder={HINTS.pitchComment} />
      </div>
      {askDue && <TaskDueField value={due} onChange={setDue} style={fieldStyle} />}
      {childCount > 0 && (
        <label className="apply-children">
          <input type="checkbox" checked={toChildren} onChange={(e) => setToChildren(e.target.checked)} />
          <span><b>Apply to child labs</b> ({childCount}) — the same stage and comment on each child where it's Not in plan and not
            there yet. {isAdded ? "The charge stays on this lab only, so Expansion MRR counts it once." : isLostAfterPurchase ? "The Contraction is logged on this lab only." : ""} Only this lab gets a task.</span>
        </label>
      )}
      {isLostAfterPurchase && (
        <div className="warn-banner" style={{ marginTop: 12 }}>
          This feature's monthly charge (from its purchase record on the Expansion tab) goes to Financial Reports → Churn Report
          as a Contraction, with this reason and comment — nothing more to enter (a CSM Lead confirms it before it counts). The lab's MRR isn't changed. A trial feature
          has no charge, so only the stage is recorded.
        </div>
      )}
      {error && <div style={{ color: "var(--bad)", fontSize: 12, marginTop: 8 }}>{!comment.trim() ? "A comment is required — say why the stage is changing." : isAdded && !pricing ? "Choose Priced or Trial." : isLostAfterPurchase && !reason ? "Choose a reason." : "Enter the monthly charge."}</div>}
      <div style={{ fontSize: 11, color: "var(--text-faint)", marginTop: 10 }}>
        This change and your comment are recorded in the lab's Lab History.
      </div>
    </Modal>
  );
}
