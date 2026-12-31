import { useState } from "react";
import { EXPANSION_STATUSES } from "../lib/expansion";
import { pitchOptionsFor } from "../lib/pitch";
import { labSelectOptions } from "../lib/selectOptions";
import SearchSelect from "./SearchSelect";
import { HINTS } from "../lib/hints";
import { todayISO } from "../lib/dates";

const pickStyle = { width: "100%", border: "1px solid var(--border)", borderRadius: 7, padding: "8px 10px", fontSize: 13, fontFamily: "inherit", background: "var(--surface)", color: "var(--text)" };

// Side panel to add or edit one expansion. `row` = a row of buildExpansionItems, or null to add a Manual one.
// Manual: everything is edited here. Feature: its name and module come from the template and its status is its Expansion stage,
// so `onSaveFeature` sends a stage change through the usual comment dialog; here it adds the expected live date, description and charge.
// Delete (Dec 31 2026): a Manual deal (`canDeleteDeal`) or a feature purchase (`canDeletePurchase`, Lead / Admin) — asks for a
// reason first, then `onDelete(reason)`.
export default function ExpansionDrawer({ row, deal, labOptions, labsById, modules, saving, onClose, onSaveManual, onSaveFeature, onDelete, canDeleteDeal = false, canDeletePurchase = false }) {
  const isFeature = row?.kind === "Feature";
  const adding = !row;
  const r = row?.item?.r;
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(null); // null | { reason }
  const [form, setForm] = useState({
    labId: deal?.labId || row?.labId || "",
    title: deal?.title || "",
    moduleKey: deal?.moduleKey || "",
    billing: deal?.billingType || "Recurring",
    oneTime: deal?.oneTimeValue ? String(deal.oneTimeValue) : "",
    description: isFeature ? row.description || "" : deal?.comments || "",
    monthly: isFeature ? (row.isTrial || !row.monthly ? "" : String(row.monthly)) : deal?.monthlyRevenue ? String(deal.monthlyRevenue) : "",
    annual: deal?.annualRevenue ? String(deal.annualRevenue) : "",
    wonDate: deal?.dealWonDate || "",
    expectedLive: isFeature ? row.expectedLive || "" : deal?.expectedLiveDate || "",
    status: isFeature ? row.stage || "" : deal?.status || "Pipeline",
  });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  // Annual follows monthly × 12 until someone types their own.
  const setMonthly = (v) => setForm((f) => {
    const auto = f.annual === "" || f.annual === String((parseFloat(f.monthly) || 0) * 12);
    return { ...f, monthly: v, annual: auto ? String((parseFloat(v) || 0) * 12 || "") : f.annual };
  });

  const lab = labsById[form.labId];
  const sym = lab?.region === "ROW" ? "$" : "₹";
  const moduleName = modules.find((m) => m.key === row?.moduleKey)?.name || "—";
  // A charge exists only once a feature is bought: a priced one can be changed, a trial can be given one.
  const chargeEditable = isFeature && !!r?.purchased && !r?.lost && !!row.purchaseId;
  const stages = r ? pitchOptionsFor(r.purchased, r.pitch) : [];

  function save() {
    if (isFeature) {
      const amount = form.monthly === "" ? null : parseFloat(form.monthly);
      if (amount != null && (!Number.isFinite(amount) || amount < 0)) { setError("Enter a valid monthly charge."); return; }
      onSaveFeature({ expectedLive: form.expectedLive, description: form.description.trim(), amount, stage: form.status });
      return;
    }
    if (!form.labId) { setError("Select a lab."); return; }
    if (!form.title.trim()) { setError("Give the expansion a title."); return; }
    const oneTime = form.billing === "One-time";
    if (oneTime && !(parseFloat(form.oneTime) > 0)) { setError("Enter the one-time amount."); return; }
    if (!oneTime && !(parseFloat(form.monthly) > 0)) { setError("Enter a monthly amount."); return; }
    onSaveManual({
      labId: form.labId, title: form.title.trim(), moduleKey: form.moduleKey, comments: form.description.trim(),
      billingType: form.billing, oneTimeValue: oneTime ? parseFloat(form.oneTime) || 0 : null,
      monthlyRevenue: oneTime ? 0 : parseFloat(form.monthly) || 0, annualRevenue: oneTime ? 0 : parseFloat(form.annual) || 0,
      // A one-time deal is dated by its deal-won date; left empty, it's today (decision Dec 2 2026).
      dealWonDate: oneTime && !form.wonDate ? todayISO() : form.wonDate, expectedLiveDate: form.expectedLive, status: form.status,
    });
  }

  return (
    <>
      <div className="drawer-backdrop show" onClick={onClose} />
      <div className="drawer show" role="dialog" aria-label={adding ? "Add Expansion" : "Edit Expansion"}>
        <div className="drawer-head">
          <div>
            <h2>{adding ? "Add Expansion" : "Edit Expansion"}</h2>
            <p>{isFeature ? "Comes from the lab's Adoption tab" : "Added on this page"}</p>
          </div>
          <button className="drawer-close" onClick={onClose} aria-label="Close">&times;</button>
        </div>
        <div className="drawer-body">
          <div className="form-card">
            <div className="fsection">
              <h4>Expansion Type</h4>
              <div className="hierarchy-choice" style={{ marginBottom: 0 }}>
                <div className={`hchoice${isFeature ? " selected" : ""}`} style={{ cursor: "default", opacity: isFeature ? 1 : 0.55 }}><b>Feature</b><span>From a lab's Adoption tab</span><span className="dot" /></div>
                <div className={`hchoice${!isFeature ? " selected" : ""}`} style={{ cursor: "default", opacity: !isFeature ? 1 : 0.55 }}><b>Manual</b><span>Added with Add Expansion</span><span className="dot" /></div>
              </div>
            </div>

            <div className="fsection">
              <h4>Expansion Details</h4>
              <div className="field" style={{ marginBottom: 12 }}>
                <label>Lab <span className="req">*</span></label>
                {adding
                  ? <SearchSelect value={form.labId} onChange={(v) => set("labId", v)} options={labSelectOptions(labOptions)} placeholder="Search a lab…" inputStyle={pickStyle} />
                  : <input readOnly value={lab?.name || ""} />}
              </div>
              <div className="field" style={{ marginBottom: 12 }}>
                <label>Expansion Title <span className="req">*</span></label>
                {isFeature
                  ? <input readOnly value={row.title} />
                  : <input value={form.title} onChange={(e) => set("title", e.target.value)} placeholder="What is being expanded, e.g. Extra logins" />}
              </div>
              <div className="field" style={{ marginBottom: 12 }}>
                <label>Category / Module</label>
                {isFeature
                  ? <input readOnly value={moduleName} />
                  : (
                    <select value={form.moduleKey} onChange={(e) => set("moduleKey", e.target.value)}>
                      <option value="">Not tied to a module</option>
                      {modules.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}
                    </select>
                  )}
              </div>
              <div className="field">
                <label>Description / Scope</label>
                <textarea rows="2" value={form.description} onChange={(e) => set("description", e.target.value)} style={{ resize: "vertical" }} placeholder={HINTS.expansionDescription} />
              </div>
            </div>

            <div className="fsection">
              <h4>Commercial Details</h4>
              {!isFeature && (
                <div className="field" style={{ marginBottom: 12 }}>
                  <label>Billing <span className="req">*</span></label>
                  <div className="hierarchy-choice" style={{ marginBottom: 0 }} role="radiogroup" aria-label="Billing">
                    {[["Recurring", "Monthly MRR, counts in Expansion MRR / ARR"], ["One-time", "A single payment, e.g. a small service"]].map(([k, sub]) => (
                      <div key={k} role="radio" aria-checked={form.billing === k} tabIndex={0} className={`hchoice${form.billing === k ? " selected" : ""}`}
                        onClick={() => set("billing", k)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") set("billing", k); }}>
                        <b>{k}</b><span>{sub}</span><span className="dot" />
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {!isFeature && form.billing === "One-time" ? (
                <>
                  <div className="field">
                    <label>One-time Value ({sym}) <span className="req">*</span></label>
                    <input type="number" min="0" value={form.oneTime} onChange={(e) => set("oneTime", e.target.value)} aria-label="One-time Value" />
                  </div>
                  <div className="hint" style={{ fontSize: 11, color: "var(--text-faint)" }}>Not counted in Expansion MRR or ARR — shown as One-time revenue, dated by the Deal Won Date (today if left empty).</div>
                </>
              ) : (<>
              <div className="frow two">
                <div className="field">
                  <label>Monthly MRR ({sym}){!isFeature && <span className="req"> *</span>}</label>
                  {isFeature && !chargeEditable
                    ? <input readOnly value={row.monthly ? row.monthly : ""} placeholder={r?.lost ? "Lost" : "Set when purchased"} />
                    : <input type="number" min="0" value={form.monthly} placeholder={row?.isTrial ? "Trial — add a charge" : undefined} onChange={(e) => (isFeature ? set("monthly", e.target.value) : setMonthly(e.target.value))} />}
                </div>
                <div className="field">
                  <label>Annual Value ({sym})</label>
                  {isFeature
                    ? <input readOnly value={(parseFloat(form.monthly) || row.monthly || 0) * 12 || ""} />
                    : <input type="number" min="0" value={form.annual} onChange={(e) => set("annual", e.target.value)} />}
                </div>
              </div>
              <div className="hint" style={{ fontSize: 11, color: "var(--text-faint)" }}>Counts in Expansion MRR only. A lab's own MRR is set on Lab Details.</div>
              </>)}
            </div>

            <div className="fsection">
              <h4>Timeline &amp; Status</h4>
              <div className="frow two">
                <div className="field">
                  <label>Status <span className="req">*</span></label>
                  {isFeature ? (
                    r ? (
                      <select value={form.status} onChange={(e) => set("status", e.target.value)}>
                        {stages.map((s) => <option key={s} value={s}>{s}</option>)}
                      </select>
                    ) : <input readOnly value={row.status} />
                  ) : (
                    <select value={form.status} onChange={(e) => set("status", e.target.value)}>
                      {EXPANSION_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  )}
                  {isFeature && r && <div className="hint">Saving a new stage asks for a comment, like on the Adoption tab.</div>}
                </div>
                <div className="field">
                  <label>{!isFeature && form.status === "Live" ? "Live Date" : "Expected Live Date"}</label>
                  <input type="date" value={form.expectedLive} onChange={(e) => set("expectedLive", e.target.value)} />
                </div>
              </div>
              <div className="frow two">
                <div className="field">
                  <label>{isFeature ? "Purchased On" : "Deal Won Date"}</label>
                  {isFeature ? <input readOnly value={row.startedOn || "—"} /> : <input type="date" value={form.wonDate} onChange={(e) => set("wonDate", e.target.value)} />}
                </div>
                <div className="field">
                  <label>Owner (CSM)</label>
                  <input readOnly value={lab?.csm || "—"} />
                  <div className="hint">The lab's CSM. Change it with Reassign CSM.</div>
                </div>
              </div>
            </div>
            {error && <div style={{ color: "var(--bad)", fontSize: 12 }}>{error}</div>}
          </div>
        </div>
        {deleting && (
          <div className="exp-delete">
            <b>{isFeature ? `Delete the purchase of ${row.title}?` : `Delete the deal “${deal?.title || row?.title}”?`}</b>
            <div className="hint">{isFeature
              ? `Its purchase record and charge go, so Expansion MRR drops.${r?.pitch === "Purchased" ? " The feature goes back to Trial on the lab's Adoption tab." : ""}`
              : "It's removed from Deals & Purchases and from Expansion MRR / One-time revenue."} Logged to Lab History.</div>
            <textarea rows="2" value={deleting.reason} onChange={(e) => setDeleting({ reason: e.target.value })} placeholder="Why is it being deleted? (required)" aria-label="Reason for deleting" />
            <span style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button className="btn btn-ghost" onClick={() => setDeleting(null)}>Keep it</button>
              <button className="btn btn-danger" disabled={saving || !deleting.reason.trim()} onClick={() => onDelete(deleting.reason.trim())}>{saving ? "Deleting…" : "Delete"}</button>
            </span>
          </div>
        )}
        <div className="drawer-foot">
          {!adding && !deleting && ((isFeature && row.purchaseId && canDeletePurchase) || (!isFeature && deal && canDeleteDeal)) && (
            <button className="btn btn-ghost exp-delete-btn" style={{ marginRight: "auto" }} onClick={() => setDeleting({ reason: "" })}>🗑 Delete {isFeature ? "purchase" : "deal"}</button>
          )}
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : adding ? "Add Expansion" : "Update Expansion"}</button>
        </div>
      </div>
    </>
  );
}
