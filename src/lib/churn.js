import { supabase, SUPABASE_CONFIGURED } from "../supabaseClient";
import { logActivity } from "./activity";
import { updateLabStatus, updateLabMRR } from "./labs";
import { toINR } from "./format";
import { todayISO } from "./dates";

// Churn Report (decision Dec 4 2026, migration 0056). Churn is its own section: every churn or contraction is an EVENT
// (a lab can have many; none overwrites another), entered by hand in Financial Reports → Churn Report or on the lab page,
// plus an automatic Contraction when a purchased feature is marked Lost after Purchase.
//  - A full Churn by a plain CSM is a REQUEST (`pending`): the lab gets an amber "Churn pending" mark and nothing else
//    changes. A CSM Lead / Manager / Admin confirms it (lab → Churned, MRR → 0), rejects it (with a reason), or later
//    reverses a confirmed one (status and MRR go back). A Lead's own churn is confirmed straight away.
//  - A Contraction is confirmed as soon as it's saved, and never changes the lab's MRR (MRR is only what the CSM types).
//  - Only confirmed events count in any total (Churn Report, Dashboard tiles, KPI Retention). Labs are counted once each;
//    MRR adds up every event.
// The database trigger in 0056 enforces the Lead-only steps.

export const CHURN_TYPES = ["Churned", "Contraction"];
export const churnTypeLabel = (t) => (t === "Churned" ? "Churn" : "Contraction");

export const CHURN_CATEGORIES = [
  "Full Lab", "Inventory Module", "User Login / License", "Sub Center / Branch", "PACS Module", "Smart Report",
  "WhatsApp / Communication Module", "Logistic App", "CC Login", "Discount Offer", "Purchased Feature", "Other Module",
];
// The category field also takes a typed one ("Other…" in the form); `churn_log.category` is free text.
export const isListedCategory = (c) => CHURN_CATEGORIES.includes(c);
export const CHURN_REASONS = [
  "Pricing / Budget", "Business Closure", "Competitor", "Service / Support Issues", "Product Limitations", "Low Adoption",
  "Center Closure", "Volume Reduction", "Business / Management Decision", "Other",
];
export const RECOVERY_STATUSES = ["Not Recoverable", "In Discussion", "Recovery Planned", "Recovered"];
export const CONFIRMATION_LABEL = { pending: "Pending confirmation", confirmed: "Confirmed", rejected: "Rejected", reversed: "Reversed" };

export const isCounted = (e) => e.confirmation === "confirmed";

export function quarterOf(dateStr) {
  if (!dateStr) return "";
  const m = Number(dateStr.slice(5, 7)) - 1;
  return `Q${Math.floor(m / 3) + 1}`;
}

const num = (v) => (v == null || v === "" ? null : Number(v));

function mapRow(r) {
  return {
    id: r.id, labId: r.lab_id, churnType: r.churn_type,
    effectiveDate: r.churn_month, churnMonth: r.churn_month,
    mrrLost: Number(r.mrr_lost) || 0, dueAmount: Number(r.due_amount) || 0,
    reason: r.reason || "", csmId: r.csm_id, loggedAt: r.logged_at,
    previousMrr: num(r.previous_mrr), currentMrr: num(r.current_mrr),
    category: r.category || "", reasonCategory: r.reason_category || "", explanation: r.explanation || "",
    recoveryStatus: r.recovery_status || "", recoveryMrr: num(r.recovery_mrr),
    expectedRecoveryDate: r.expected_recovery_date || "", recoveryRemarks: r.recovery_remarks || "",
    confirmation: r.confirmation || "confirmed", confirmedBy: r.confirmed_by || null, confirmedAt: r.confirmed_at || null,
    rejectReason: r.reject_reason || "", source: r.source || "manual", prevStatus: r.prev_status || null,
    parentEventId: r.parent_event_id || null, moduleKey: r.module_key || null, paramName: r.param_name || null,
    createdBy: r.created_by || null, updatedAt: r.updated_at || r.logged_at,
  };
}

// The text an entry is known by: its explanation, or the older free-text reason.
export const churnWhy = (e) => e.explanation || e.reason || "";

// ---- demo mode (no database): a few made-up events, kept until reload ----
let demoRows = null;
let demoSeq = 0;
export function ensureDemoChurn(labs) {
  if (SUPABASE_CONFIGURED || demoRows) return;
  const year = Number(todayISO().slice(0, 4));
  const parents = labs.filter((l) => l.type !== "Child");
  const pick = (i) => parents[i % Math.max(parents.length, 1)];
  const spec = [
    [0, "Contraction", `${year}-02-12`, "Inventory Module", 0.25, "Low Adoption", "Inventory never went live at two branches.", "In Discussion"],
    [1, "Contraction", `${year}-04-03`, "User Login / License", 0.15, "Volume Reduction", "Reduced front-desk logins from 8 to 5.", "Not Recoverable"],
    [2, "Churned", `${year}-05-20`, "Full Lab", 1, "Competitor", "Moved to a competing LIMS after a pricing discussion.", "Not Recoverable"],
    [3, "Contraction", `${year}-07-15`, "Sub Center / Branch", 0.3, "Center Closure", "Closed 2 collection centres.", "Recovery Planned"],
    [4, "Churned", `${year}-09-02`, "Full Lab", 1, "Business Closure", "Lab shut down.", "Not Recoverable"],
    [5, "Contraction", `${year - 1}-08-10`, "PACS Module", 0.2, "Product Limitations", "Dropped PACS — needed DICOM routing we don't support.", "Recovered"],
    [6, "Churned", `${year - 1}-11-25`, "Full Lab", 1, "Pricing / Budget", "Budget cut; moved to a cheaper tool.", "In Discussion"],
  ];
  demoRows = parents.length ? spec.map(([i, type, date, category, share, reasonCategory, explanation, recovery]) => {
    const lab = pick(i);
    const prev = Math.round(lab.mrr || 10000);
    const lost = Math.round(prev * share);
    demoSeq += 1;
    return {
      id: `demo-churn-${demoSeq}`, lab_id: lab.id, churn_type: type, churn_month: date, mrr_lost: lost, due_amount: 0, reason: null,
      csm_id: null, logged_at: `${date}T10:00:00Z`, previous_mrr: prev, current_mrr: prev - lost, category, reason_category: reasonCategory,
      explanation, recovery_status: recovery, recovery_mrr: recovery === "Recovered" ? lost : null,
      confirmation: i === 4 ? "pending" : "confirmed", source: "manual",
    };
  }) : [];
}

// Every churn / contraction event the viewer can see (RLS scoped), newest first. By default only the ones that count
// (confirmed); `{ all: true }` adds pending, rejected and reversed — the Churn Report lists those too.
export async function fetchChurnLog({ all = false } = {}) {
  let rows;
  if (!SUPABASE_CONFIGURED) rows = demoRows || [];
  else {
    const { data, error } = await supabase.from("churn_log").select("*").order("churn_month", { ascending: false });
    if (error) throw error;
    rows = data || [];
  }
  const out = rows.map(mapRow).sort((a, b) => (b.effectiveDate || "").localeCompare(a.effectiveDate || "") || (b.loggedAt || "").localeCompare(a.loggedAt || ""));
  return all ? out : out.filter(isCounted);
}

export async function fetchChurnChanges(churnId) {
  if (!SUPABASE_CONFIGURED) return [];
  const { data, error } = await supabase.from("churn_changes").select("*").eq("churn_id", churnId).order("created_at", { ascending: false });
  if (error) return [];
  return data || [];
}

// ---- writes ----
async function insertRow(row) {
  if (!SUPABASE_CONFIGURED) {
    demoSeq += 1;
    const r = { id: `demo-churn-${demoSeq}`, logged_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...row };
    demoRows = [r, ...(demoRows || [])];
    return mapRow(r);
  }
  const { data, error } = await supabase.from("churn_log").insert(row).select("*").single();
  if (error) throw error;
  return mapRow(data);
}

async function updateRow(id, patch) {
  const stamped = { ...patch, updated_at: new Date().toISOString() };
  if (!SUPABASE_CONFIGURED) {
    demoRows = (demoRows || []).map((r) => (r.id === id ? { ...r, ...stamped } : r));
    return mapRow(demoRows.find((r) => r.id === id));
  }
  const { data, error } = await supabase.from("churn_log").update(stamped).eq("id", id).select("*");
  if (error) throw error;
  // RLS can match zero rows without an error — say so instead of pretending it saved.
  if (!data || !data.length) throw new Error("The entry wasn't updated — you may not have access to this lab.");
  return mapRow(data[0]);
}

function recordChange(event, kind, note, changes, actorId) {
  if (!SUPABASE_CONFIGURED) return;
  supabase.from("churn_changes").insert({ churn_id: event.id, lab_id: event.labId, kind, note: note || null, changes: changes || null, changed_by: actorId || null })
    .then(({ error }) => { if (error) console.error(error); });
}

function activity(labId, entry) {
  if (!SUPABASE_CONFIGURED) return;
  logActivity(labId, { source: "system", ...entry }).catch((err) => console.error(err));
}

const symOf = (lab) => (lab?.region === "ROW" ? "$" : "₹");
const money = (lab, n) => `${symOf(lab)}${(Number(n) || 0).toLocaleString("en-IN")}`;

// Puts a confirmed churn into effect on the lab: status Churned and MRR 0. Remembers the status it had, for Reverse.
async function applyChurnToLab(event, lab, actorId) {
  const prevStatus = lab?.status && lab.status !== "Churned" ? lab.status : event.prevStatus || "Active";
  if (SUPABASE_CONFIGURED) {
    await updateLabStatus(event.labId, "Churned");
    await updateLabMRR(event.labId, 0, lab?.region, "churn");
    activity(event.labId, { kind: "MRR Updated", title: `MRR set to ${money(lab, 0)}`, meta: `Churn confirmed (was ${money(lab, lab?.mrr)})`, csmId: actorId });
  }
  return { prevStatus, patch: { status: "Churned", mrr: 0, churnPending: false } };
}

function rowFromForm(f) {
  const prev = num(f.previousMrr) ?? 0;
  const cur = f.churnType === "Churned" ? 0 : num(f.currentMrr) ?? 0;
  return {
    churn_type: f.churnType,
    churn_month: f.effectiveDate,
    previous_mrr: prev,
    current_mrr: cur,
    mrr_lost: Math.max(0, prev - cur),
    category: f.churnType === "Churned" ? "Full Lab" : f.category || null,
    reason_category: f.reasonCategory || null,
    explanation: (f.explanation || "").trim() || null,
    recovery_status: f.recoveryStatus || null,
    recovery_mrr: num(f.recoveryMrr),
    expected_recovery_date: f.expectedRecoveryDate || null,
    recovery_remarks: (f.recoveryRemarks || "").trim() || null,
  };
}

// Adds an event from the Add Churn / Contraction form. `childIds` = child labs to churn along with a parent (only when
// the person said yes). Returns { events, patches } — `patches` = { labId: patch } for the screen's lab list.
export async function addChurnEvent(form, { labsById, idByName, actorId, isLead }) {
  const lab = labsById[form.labId];
  const csmId = idByName?.[lab?.csm] || null;
  const churn = form.churnType === "Churned";
  const confirmation = churn && !isLead ? "pending" : "confirmed";
  const base = {
    ...rowFromForm(form), lab_id: form.labId, csm_id: csmId, due_amount: Number(form.dueAmount) || 0,
    confirmation, source: "manual", created_by: actorId || null,
    ...(confirmation === "confirmed" && churn ? { confirmed_by: actorId || null, confirmed_at: new Date().toISOString() } : {}),
  };
  const events = [];
  const patches = {};
  const main = await insertRow(base);
  events.push(main);
  recordChange(main, "Created", churn ? (confirmation === "pending" ? "Churn requested" : "Churn logged and confirmed") : "Contraction logged", null, actorId);

  const children = churn ? (form.childIds || []).map((id) => labsById[id]).filter(Boolean) : [];
  for (const c of children) {
    const ev = await insertRow({
      ...base, lab_id: c.id, csm_id: idByName?.[c.csm] || csmId, previous_mrr: Number(c.mrr) || 0, current_mrr: 0, mrr_lost: Number(c.mrr) || 0,
      due_amount: 0, parent_event_id: main.id, recovery_mrr: null,
    });
    events.push(ev);
    recordChange(ev, "Created", `Churned with ${lab?.name || "its parent"}`, null, actorId);
  }

  for (const ev of events) {
    const l = labsById[ev.labId];
    const what = `${money(l, ev.mrrLost)} MRR${ev.reasonCategory ? ` · ${ev.reasonCategory}` : ""}`;
    if (!churn) {
      activity(ev.labId, { kind: "Contraction Logged", title: `Contraction — ${ev.category || "Other"}: ${what}`, meta: churnWhy(ev), csmId: actorId });
    } else if (confirmation === "pending") {
      patches[ev.labId] = { churnPending: true };
      activity(ev.labId, { kind: "Churn Requested", title: `Churn requested — ${what}`, meta: `Waiting for a CSM Lead to confirm. ${churnWhy(ev)}`, csmId: actorId });
    } else {
      const { prevStatus, patch } = await applyChurnToLab(ev, l, actorId);
      await updateRow(ev.id, { prev_status: prevStatus });
      patches[ev.labId] = patch;
      activity(ev.labId, { kind: "Lab Churned", title: `Lab churned — ${what}`, meta: churnWhy(ev), csmId: actorId });
    }
  }
  return { events, patches };
}

const EDIT_FIELDS = {
  churn_type: "Type", churn_month: "Effective date", previous_mrr: "Previous MRR", current_mrr: "Current MRR", mrr_lost: "MRR impact",
  category: "Category", reason_category: "Reason", explanation: "Explanation", recovery_status: "Recovery status",
  recovery_mrr: "Recovery MRR", expected_recovery_date: "Expected recovery date", recovery_remarks: "Remarks",
};
const OLD_KEY = {
  churn_type: "churnType", churn_month: "effectiveDate", previous_mrr: "previousMrr", current_mrr: "currentMrr", mrr_lost: "mrrLost",
  category: "category", reason_category: "reasonCategory", explanation: "explanation", recovery_status: "recoveryStatus",
  recovery_mrr: "recoveryMrr", expected_recovery_date: "expectedRecoveryDate", recovery_remarks: "recoveryRemarks",
};

// Edits an event. A confirmed churn stays confirmed (its lab is already Churned); a Contraction turned into a Churn becomes a
// request again (or is confirmed straight away for a Lead). Returns { event, patches }.
export async function updateChurnEvent(event, form, { labsById, actorId, isLead }) {
  const row = rowFromForm(form);
  const changes = {};
  Object.keys(EDIT_FIELDS).forEach((k) => {
    const before = event[OLD_KEY[k]] ?? null, after = row[k] ?? null;
    if (String(before ?? "") !== String(after ?? "")) changes[EDIT_FIELDS[k]] = [before, after];
  });
  const patches = {};
  const becameChurn = event.churnType !== "Churned" && form.churnType === "Churned";
  const becameContraction = event.churnType === "Churned" && form.churnType !== "Churned";
  if (becameContraction && event.confirmation === "confirmed") throw new Error("This churn is confirmed — reverse it first, then log the contraction.");
  if (becameChurn) {
    row.confirmation = isLead ? "confirmed" : "pending";
    if (isLead) { row.confirmed_by = actorId || null; row.confirmed_at = new Date().toISOString(); }
  }
  if (becameContraction) { row.confirmation = "confirmed"; patches[event.labId] = { churnPending: false }; }
  let updated = await updateRow(event.id, row);
  const lab = labsById[event.labId];
  if (becameChurn && row.confirmation === "confirmed") {
    const { prevStatus, patch } = await applyChurnToLab(updated, lab, actorId);
    updated = await updateRow(event.id, { prev_status: prevStatus });
    patches[event.labId] = patch;
  } else if (becameChurn) patches[event.labId] = { churnPending: true };
  const list = Object.entries(changes).map(([k, [a, b]]) => `${k}: ${a ?? "—"} → ${b ?? "—"}`).join("; ");
  if (list) {
    recordChange(updated, "Edited", null, changes, actorId);
    activity(event.labId, { kind: "Churn Updated", title: `${churnTypeLabel(updated.churnType)} entry edited`, meta: list, csmId: actorId });
  }
  return { event: updated, patches };
}

// A Lead confirms a pending churn (and the child-lab churns logged with it). Returns { patches }.
export async function confirmChurn(event, { events, labsById, actorId }) {
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && e.confirmation === "pending")];
  const patches = {};
  for (const ev of group) {
    const lab = labsById[ev.labId];
    const { prevStatus, patch } = await applyChurnToLab(ev, lab, actorId);
    await updateRow(ev.id, { confirmation: "confirmed", confirmed_by: actorId || null, confirmed_at: new Date().toISOString(), prev_status: prevStatus });
    patches[ev.labId] = patch;
    recordChange(ev, "Confirmed", null, null, actorId);
    activity(ev.labId, { kind: "Lab Churned", title: `Churn confirmed — ${money(lab, ev.mrrLost)} MRR`, meta: `Status → Churned, MRR → ${money(lab, 0)}. ${churnWhy(ev)}`, csmId: actorId });
  }
  return { patches };
}

export async function rejectChurn(event, reason, { events, actorId }) {
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && e.confirmation === "pending")];
  const patches = {};
  for (const ev of group) {
    await updateRow(ev.id, { confirmation: "rejected", reject_reason: reason, confirmed_by: actorId || null, confirmed_at: new Date().toISOString() });
    patches[ev.labId] = { churnPending: false };
    recordChange(ev, "Rejected", reason, null, actorId);
    activity(ev.labId, { kind: "Churn Rejected", title: "Churn request rejected", meta: reason, csmId: actorId });
  }
  return { patches };
}

// A Lead undoes a confirmed churn: the lab gets back its earlier status and the MRR it had before (Previous MRR on the entry).
export async function reverseChurn(event, note, { events, labsById, actorId }) {
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && e.confirmation === "confirmed")];
  const patches = {};
  for (const ev of group) {
    const lab = labsById[ev.labId];
    const status = ev.prevStatus || "Active";
    const mrr = ev.previousMrr ?? ev.mrrLost ?? 0;
    if (SUPABASE_CONFIGURED) {
      await updateLabStatus(ev.labId, status);
      await updateLabMRR(ev.labId, mrr, lab?.region, "churn");
    }
    await updateRow(ev.id, { confirmation: "reversed" });
    patches[ev.labId] = { status, mrr, churnPending: false };
    recordChange(ev, "Reversed", note, null, actorId);
    activity(ev.labId, { kind: "Churn Reversed", title: "Churn reversed", meta: `Status → ${status}, MRR → ${money(lab, mrr)}${note ? `. ${note}` : ""}`, csmId: actorId });
  }
  return { patches };
}

// Deletes an entry (a confirmed churn must be reversed first). A pending churn's child-lab entries go with it.
export async function deleteChurnEvent(event, { events, actorId }) {
  if (event.churnType === "Churned" && event.confirmation === "confirmed") throw new Error("Reverse this churn before deleting it.");
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && !(e.churnType === "Churned" && e.confirmation === "confirmed"))];
  const patches = {};
  for (const ev of group) {
    if (!SUPABASE_CONFIGURED) demoRows = (demoRows || []).filter((r) => r.id !== ev.id);
    else {
      const { data, error } = await supabase.from("churn_log").delete().eq("id", ev.id).select("id");
      if (error) throw error;
      if (!data || !data.length) throw new Error("The entry wasn't deleted — you may not have access to this lab.");
    }
    if (ev.confirmation === "pending") patches[ev.labId] = { churnPending: false };
    activity(ev.labId, { kind: "Churn Updated", title: `${churnTypeLabel(ev.churnType)} entry deleted`, meta: `${ev.effectiveDate} · ${churnWhy(ev)}`, csmId: actorId });
  }
  return { patches };
}

// Lost after Purchase lands in the Churn Report on its own (decision Dec 4 2026): a confirmed Contraction of the feature's
// monthly charge. It doesn't touch the lab's MRR. A feature with no charge (trial) adds nothing.
export async function logLostAfterPurchase({ labId, label, moduleKey, paramName, amount, reasonCategory, comment, csmId, actorId, dueAmount = 0 }) {
  if (!(amount > 0)) return null;
  const ev = await insertRow({
    lab_id: labId, churn_type: "Contraction", churn_month: todayISO(), previous_mrr: amount, current_mrr: 0, mrr_lost: amount,
    due_amount: dueAmount, category: "Purchased Feature", reason_category: reasonCategory || null,
    explanation: `Lost after purchase: ${label}${comment ? ` — ${comment}` : ""}`, confirmation: "confirmed", source: "lost_after_purchase",
    module_key: moduleKey || null, param_name: paramName || null, csm_id: csmId || null, created_by: actorId || csmId || null,
  });
  recordChange(ev, "Created", "From Lost after Purchase", null, actorId || csmId);
  activity(labId, { kind: "Contraction Logged", title: `Contraction — ${label} lost after purchase`, meta: `${amount.toLocaleString("en-IN")} a month · ${comment || ""}`, csmId: actorId || csmId });
  return ev;
}

// ---- numbers (pure) ----

// Totals over counted (confirmed) events, in INR: labs are counted once each, MRR adds up every event.
export function churnTotals(events, labsById) {
  const counted = events.filter(isCounted);
  const inr = (e) => toINR(e.mrrLost, labsById[e.labId]?.region);
  const churn = counted.filter((e) => e.churnType === "Churned");
  const contraction = counted.filter((e) => e.churnType === "Contraction");
  const churnedMrr = churn.reduce((s, e) => s + inr(e), 0);
  const contractionMrr = contraction.reduce((s, e) => s + inr(e), 0);
  const recovered = counted.filter((e) => e.recoveryStatus === "Recovered");
  return {
    churnedLabs: new Set(churn.map((e) => e.labId)).size,
    contractionLabs: new Set(contraction.map((e) => e.labId)).size,
    churnEvents: churn.length, contractionEvents: contraction.length,
    churnedMrr, contractionMrr, totalMrr: churnedMrr + contractionMrr,
    recoveredMrr: recovered.reduce((s, e) => s + toINR(e.recoveryMrr ?? e.mrrLost, labsById[e.labId]?.region), 0),
    recoveredCount: recovered.length,
    pending: events.filter((e) => e.confirmation === "pending" && !e.parentEventId).length,
  };
}

export const inPeriod = (e, start, end) => e.effectiveDate >= start && e.effectiveDate <= end;
