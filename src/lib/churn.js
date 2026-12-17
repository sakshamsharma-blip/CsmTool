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
//  - A Contraction by a plain CSM is a request too (decision Dec 17 2026, migration 0059), Lost after Purchase's included;
//    confirming it changes nothing else — it never changes the lab's MRR (MRR is only what the CSM types).
//  - Only confirmed events count in any total (Churn Report, Dashboard tiles, KPI Retention). Labs are counted once each;
//    MRR adds up every event.
// The database trigger (0056, replaced in 0058 and 0059) enforces the Lead-only steps. Leads approve from the Churn Report
// or from Inbox → Account ("Waiting for your approval").

export const CHURN_TYPES = ["Churned", "Contraction", "Transferred"];
export const churnTypeLabel = (t) => (t === "Churned" ? "Churn" : t === "Transferred" ? "Transfer" : "Contraction");
// Transferred to Support (decision Dec 17 2026, migration 0058): a lab moved from the CS team to the Support team. Stored here
// as a third kind of entry, but it is NOT revenue lost — its MRR impact is always 0, so no churn / contraction total counts it.
// Like a full churn it is a request from a CSM until a Lead confirms it; confirmed, the lab becomes Transferred and its MRR 0
// from the transfer date. Contractions from the months CS managed the lab are logged as Contractions, as usual.
// Churned and Transferred both take the whole lab out of the CS book: `isExit`.
export const isExit = (t) => t === "Churned" || t === "Transferred";
export const TRANSFER_TEAMS = ["Support"];
// The toast after adding an entry (Churn Report and the lab page).
export function savedMessage(type, isLead) {
  if (type === "Contraction") return isLead ? "Contraction logged." : "Contraction requested — a CSM Lead will confirm it.";
  const noun = type === "Transferred" ? "Transfer" : "Churn";
  return isLead ? `${noun} logged — the lab is now ${type} and its MRR 0.` : `${noun} requested — a CSM Lead will confirm it.`;
}
// The toast after a Lead confirms an entry.
export function confirmMessage(e) {
  return isExit(e.churnType) ? `${churnTypeLabel(e.churnType)} confirmed — the lab is now ${e.churnType} and its MRR 0.` : "Contraction confirmed — it now counts in the report.";
}
// The toast after editing an entry (`res` from updateChurnEvent): a CSM changing a confirmed contraction's numbers sends it
// back for approval.
export const updatedMessage = (res) => (res?.resent ? "Entry updated — sent back to a CSM Lead for approval." : "Entry updated.");
const EXIT_STATUS = { Churned: "Churned", Transferred: "Transferred" };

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

// The lab's MRR history gets a 0 dated at the start of the transfer day (IST), so every report reading MRR at a past date
// (Retention KPI, Churn Report rates) sees the lab's full MRR before the transfer and 0 from it.
const transferStamp = (date) => `${date}T00:00:00+05:30`;

// Puts a confirmed churn or transfer into effect on the lab: status Churned / Transferred and MRR 0. Remembers the status it
// had, for Reverse.
async function applyChurnToLab(event, lab, actorId) {
  const status = EXIT_STATUS[event.churnType] || "Churned";
  const prevStatus = lab?.status && !EXIT_STATUS[lab.status] ? lab.status : event.prevStatus || "Active";
  if (SUPABASE_CONFIGURED) {
    await updateLabStatus(event.labId, status);
    await updateLabMRR(event.labId, 0, lab?.region, status === "Transferred" ? "transfer" : "churn");
    if (status === "Transferred" && lab?.region) {
      const { error } = await supabase.from("mrr_snapshot").insert({ lab_id: event.labId, mrr: 0, region: lab.region, source: "transfer", logged_at: transferStamp(event.effectiveDate) });
      if (error) console.error(error);
    }
    activity(event.labId, { kind: "MRR Updated", title: `MRR set to ${money(lab, 0)}`, meta: `${status === "Transferred" ? "Transfer to Support" : "Churn"} confirmed (was ${money(lab, lab?.mrr)})`, csmId: actorId });
  }
  return { prevStatus, patch: { status, mrr: 0, churnPending: false, transferPending: false } };
}

function rowFromForm(f) {
  const prev = num(f.previousMrr) ?? 0;
  const transfer = f.churnType === "Transferred";
  const cur = isExit(f.churnType) ? 0 : num(f.currentMrr) ?? 0;
  return {
    churn_type: f.churnType,
    churn_month: f.effectiveDate,
    previous_mrr: prev,
    current_mrr: cur,
    // A transfer is not revenue lost (database check in 0058).
    mrr_lost: transfer ? 0 : Math.max(0, prev - cur),
    category: f.churnType === "Churned" ? "Full Lab" : transfer ? f.category || TRANSFER_TEAMS[0] : f.category || null,
    reason_category: transfer ? null : f.reasonCategory || null,
    explanation: (f.explanation || "").trim() || null,
    recovery_status: transfer ? null : f.recoveryStatus || null,
    recovery_mrr: transfer ? null : num(f.recoveryMrr),
    expected_recovery_date: transfer ? null : f.expectedRecoveryDate || null,
    recovery_remarks: transfer ? null : (f.recoveryRemarks || "").trim() || null,
  };
}

// Lab History wording for each step, by entry type.
const WORDS = {
  Churned: { requested: "Churn Requested", done: "Lab Churned", rejected: "Churn Rejected", reversed: "Churn Reversed", noun: "Churn", lab: "Lab churned", status: "Churned" },
  Contraction: { requested: "Contraction Requested", done: "Contraction Logged", rejected: "Contraction Rejected", reversed: "Churn Updated", noun: "Contraction", lab: "Contraction", status: null },
  Transferred: { requested: "Transfer Requested", done: "Lab Transferred", rejected: "Transfer Rejected", reversed: "Transfer Reversed", noun: "Transfer", lab: "Lab transferred to Support", status: "Transferred" },
};
const wordsOf = (t) => WORDS[t] || WORDS.Churned;

// Adds an event from the Add Churn / Contraction form. `childIds` = child labs to churn along with a parent (only when
// the person said yes). Returns { events, patches } — `patches` = { labId: patch } for the screen's lab list.
export async function addChurnEvent(form, { labsById, idByName, actorId, isLead }) {
  const lab = labsById[form.labId];
  const csmId = idByName?.[lab?.csm] || null;
  const churn = isExit(form.churnType); // a full churn or a transfer: the lab leaves the CS book once confirmed
  const w = wordsOf(form.churnType);
  // Every entry by a plain CSM waits for a Lead (contractions too since Dec 17 2026); a Lead's own is confirmed at once.
  const confirmation = isLead ? "confirmed" : "pending";
  const base = {
    ...rowFromForm(form), lab_id: form.labId, csm_id: csmId, due_amount: Number(form.dueAmount) || 0,
    confirmation, source: "manual", created_by: actorId || null,
    ...(confirmation === "confirmed" ? { confirmed_by: actorId || null, confirmed_at: new Date().toISOString() } : {}),
  };
  const events = [];
  const patches = {};
  const main = await insertRow(base);
  events.push(main);
  recordChange(main, "Created", confirmation === "pending" ? `${w.noun} requested` : `${w.noun} logged and confirmed`, null, actorId);

  const children = churn ? (form.childIds || []).map((id) => labsById[id]).filter(Boolean) : [];
  for (const c of children) {
    const ev = await insertRow({
      ...base, lab_id: c.id, csm_id: idByName?.[c.csm] || csmId, previous_mrr: Number(c.mrr) || 0, current_mrr: 0,
      mrr_lost: form.churnType === "Transferred" ? 0 : Number(c.mrr) || 0,
      due_amount: 0, parent_event_id: main.id, recovery_mrr: null,
    });
    events.push(ev);
    recordChange(ev, "Created", `${form.churnType === "Transferred" ? "Transferred" : "Churned"} with ${lab?.name || "its parent"}`, null, actorId);
  }

  for (const ev of events) {
    const l = labsById[ev.labId];
    const what = ev.churnType === "Transferred"
      ? `to ${ev.category || "Support"} on ${ev.effectiveDate} · MRR at transfer ${money(l, ev.previousMrr)}`
      : `${money(l, ev.mrrLost)} MRR${ev.reasonCategory ? ` · ${ev.reasonCategory}` : ""}`;
    if (!churn && confirmation === "pending") {
      activity(ev.labId, { kind: w.requested, title: `Contraction requested — ${ev.category || "Other"}: ${what}`, meta: `Waiting for a CSM Lead to confirm. ${churnWhy(ev)}`, csmId: actorId });
    } else if (!churn) {
      activity(ev.labId, { kind: "Contraction Logged", title: `Contraction — ${ev.category || "Other"}: ${what}`, meta: churnWhy(ev), csmId: actorId });
    } else if (confirmation === "pending") {
      patches[ev.labId] = pendingPatch(ev.churnType);
      activity(ev.labId, { kind: w.requested, title: `${w.noun} requested — ${what}`, meta: `Waiting for a CSM Lead to confirm. ${churnWhy(ev)}`, csmId: actorId });
    } else {
      const { prevStatus, patch } = await applyChurnToLab(ev, l, actorId);
      await updateRow(ev.id, { prev_status: prevStatus });
      patches[ev.labId] = patch;
      activity(ev.labId, { kind: w.done, title: `${w.lab} — ${what}`, meta: churnWhy(ev), csmId: actorId });
    }
  }
  return { events, patches };
}

// The lab-list flag for an entry waiting for a Lead ("Churn pending" / "Transfer pending").
const pendingPatch = (t) => (t === "Transferred" ? { transferPending: true } : { churnPending: true });
const clearPending = { churnPending: false, transferPending: false };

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
  // A confirmed churn / transfer can't change type (the lab already moved); reverse it first.
  if (isExit(event.churnType) && event.confirmation === "confirmed" && form.churnType !== event.churnType) {
    throw new Error(`This ${churnTypeLabel(event.churnType).toLowerCase()} is confirmed — reverse it first, then log the new entry.`);
  }
  const becameChurn = !isExit(event.churnType) && isExit(form.churnType);
  const becameContraction = isExit(event.churnType) && !isExit(form.churnType);
  if (becameChurn) {
    row.confirmation = isLead ? "confirmed" : "pending";
    if (isLead) { row.confirmed_by = actorId || null; row.confirmed_at = new Date().toISOString(); }
  }
  if (becameContraction) {
    row.confirmation = isLead ? "confirmed" : "pending";
    if (isLead) { row.confirmed_by = actorId || null; row.confirmed_at = new Date().toISOString(); }
    patches[event.labId] = clearPending;
  }
  // A CSM changing a confirmed contraction's numbers sends it back to a Lead (database check in 0059); recovery and the
  // explanation can be updated freely.
  const NUMBERS = ["Type", "Effective date", "Previous MRR", "Current MRR", "MRR impact", "Category"];
  const resent = !isLead && !becameContraction && event.churnType === "Contraction" && form.churnType === "Contraction"
    && event.confirmation === "confirmed" && NUMBERS.some((k) => changes[k]);
  if (resent) row.confirmation = "pending";
  // A pending churn turned into a pending transfer (or back): the lab's pending flag follows.
  if (!becameChurn && !becameContraction && event.confirmation === "pending" && form.churnType !== event.churnType) patches[event.labId] = { ...clearPending, ...pendingPatch(form.churnType) };
  let updated = await updateRow(event.id, row);
  const lab = labsById[event.labId];
  if (becameChurn && row.confirmation === "confirmed") {
    const { prevStatus, patch } = await applyChurnToLab(updated, lab, actorId);
    updated = await updateRow(event.id, { prev_status: prevStatus });
    patches[event.labId] = patch;
  } else if (becameChurn) patches[event.labId] = pendingPatch(form.churnType);
  const list = Object.entries(changes).map(([k, [a, b]]) => `${k}: ${a ?? "—"} → ${b ?? "—"}`).join("; ");
  if (list) {
    recordChange(updated, "Edited", resent ? "Sent back for approval" : null, changes, actorId);
    activity(event.labId, { kind: resent || (becameContraction && !isLead) ? "Contraction Requested" : "Churn Updated",
      title: resent ? "Contraction changed — sent back for approval" : `${churnTypeLabel(updated.churnType)} entry edited`, meta: list, csmId: actorId });
  }
  return { event: updated, patches, resent };
}

// A Lead confirms a pending churn (and the child-lab churns logged with it). Returns { patches }.
export async function confirmChurn(event, { events, labsById, actorId }) {
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && e.confirmation === "pending")];
  const patches = {};
  for (const ev of group) {
    const lab = labsById[ev.labId];
    if (!isExit(ev.churnType)) {
      // A contraction: it now counts in the report; nothing else about the lab changes.
      await updateRow(ev.id, { confirmation: "confirmed", confirmed_by: actorId || null, confirmed_at: new Date().toISOString() });
      recordChange(ev, "Confirmed", null, null, actorId);
      activity(ev.labId, { kind: "Contraction Logged", title: `Contraction confirmed — ${ev.category || "Other"}: ${money(lab, ev.mrrLost)} MRR`, meta: churnWhy(ev), csmId: actorId });
      continue;
    }
    const { prevStatus, patch } = await applyChurnToLab(ev, lab, actorId);
    await updateRow(ev.id, { confirmation: "confirmed", confirmed_by: actorId || null, confirmed_at: new Date().toISOString(), prev_status: prevStatus });
    patches[ev.labId] = patch;
    recordChange(ev, "Confirmed", null, null, actorId);
    const w = wordsOf(ev.churnType);
    activity(ev.labId, { kind: w.done, title: ev.churnType === "Transferred" ? `Transfer to ${ev.category || "Support"} confirmed — MRR at transfer ${money(lab, ev.previousMrr)}` : `Churn confirmed — ${money(lab, ev.mrrLost)} MRR`,
      meta: `Status → ${w.status}, MRR → ${money(lab, 0)}. ${churnWhy(ev)}`, csmId: actorId });
  }
  return { patches };
}

export async function rejectChurn(event, reason, { events, actorId }) {
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && e.confirmation === "pending")];
  const patches = {};
  for (const ev of group) {
    await updateRow(ev.id, { confirmation: "rejected", reject_reason: reason, confirmed_by: actorId || null, confirmed_at: new Date().toISOString() });
    if (isExit(ev.churnType)) patches[ev.labId] = clearPending;
    recordChange(ev, "Rejected", reason, null, actorId);
    const w = wordsOf(ev.churnType);
    activity(ev.labId, { kind: w.rejected, title: `${w.noun} request rejected`, meta: reason, csmId: actorId });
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
    const transfer = ev.churnType === "Transferred";
    if (SUPABASE_CONFIGURED) {
      await updateLabStatus(ev.labId, status);
      await updateLabMRR(ev.labId, mrr, lab?.region, transfer ? "transfer" : "churn");
      // The 0 dated at the transfer day goes too, so the lab's MRR history reads as if it never left.
      if (transfer) {
        const { error } = await supabase.from("mrr_snapshot").delete().eq("lab_id", ev.labId).eq("source", "transfer").eq("logged_at", transferStamp(ev.effectiveDate));
        if (error) console.error(error);
      }
    }
    await updateRow(ev.id, { confirmation: "reversed" });
    patches[ev.labId] = { status, mrr, ...clearPending };
    recordChange(ev, "Reversed", note, null, actorId);
    const w = wordsOf(ev.churnType);
    activity(ev.labId, { kind: w.reversed, title: `${w.noun} reversed`, meta: `Status → ${status}, MRR → ${money(lab, mrr)}${note ? `. ${note}` : ""}`, csmId: actorId });
  }
  return { patches };
}

// Deletes an entry (a confirmed churn / transfer must be reversed first). A pending one's child-lab entries go with it.
export async function deleteChurnEvent(event, { events, actorId, isLead }) {
  if (isExit(event.churnType) && event.confirmation === "confirmed") throw new Error(`Reverse this ${churnTypeLabel(event.churnType).toLowerCase()} before deleting it.`);
  if (!isLead && event.confirmation === "confirmed") throw new Error("Only a CSM Lead can delete a confirmed entry.");
  const group = [event, ...events.filter((e) => e.parentEventId === event.id && !(isExit(e.churnType) && e.confirmation === "confirmed"))];
  const patches = {};
  for (const ev of group) {
    if (!SUPABASE_CONFIGURED) demoRows = (demoRows || []).filter((r) => r.id !== ev.id);
    else {
      const { data, error } = await supabase.from("churn_log").delete().eq("id", ev.id).select("id");
      if (error) throw error;
      if (!data || !data.length) throw new Error("The entry wasn't deleted — you may not have access to this lab.");
    }
    if (ev.confirmation === "pending" && isExit(ev.churnType)) patches[ev.labId] = clearPending;
    activity(ev.labId, { kind: "Churn Updated", title: `${churnTypeLabel(ev.churnType)} entry deleted`, meta: `${ev.effectiveDate} · ${churnWhy(ev)}`, csmId: actorId });
  }
  return { patches };
}

// Lost after Purchase lands in the Churn Report on its own (decision Dec 4 2026): a Contraction of the feature's monthly
// charge — a request for a Lead to confirm when a plain CSM marked it lost (Dec 17 2026), confirmed at once for a Lead. It
// doesn't touch the lab's MRR. A feature with no charge (trial) adds nothing.
export async function logLostAfterPurchase({ labId, label, moduleKey, paramName, amount, reasonCategory, comment, csmId, actorId, isLead = false, dueAmount = 0 }) {
  if (!(amount > 0)) return null;
  const confirmation = isLead ? "confirmed" : "pending";
  const ev = await insertRow({
    lab_id: labId, churn_type: "Contraction", churn_month: todayISO(), previous_mrr: amount, current_mrr: 0, mrr_lost: amount,
    due_amount: dueAmount, category: "Purchased Feature", reason_category: reasonCategory || null,
    explanation: `Lost after purchase: ${label}${comment ? ` — ${comment}` : ""}`, confirmation, source: "lost_after_purchase",
    ...(isLead ? { confirmed_by: actorId || null, confirmed_at: new Date().toISOString() } : {}),
    module_key: moduleKey || null, param_name: paramName || null, csm_id: csmId || null, created_by: actorId || csmId || null,
  });
  recordChange(ev, "Created", "From Lost after Purchase", null, actorId || csmId);
  activity(labId, { kind: isLead ? "Contraction Logged" : "Contraction Requested", title: `Contraction${isLead ? "" : " requested"} — ${label} lost after purchase`,
    meta: `${amount.toLocaleString("en-IN")} a month${isLead ? "" : " · waiting for a CSM Lead to confirm"} · ${comment || ""}`, csmId: actorId || csmId });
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

// Confirmed transfers to Support (never part of the loss totals above): labs moved and their MRR at the transfer, in INR.
export function transferTotals(events, labsById) {
  const list = events.filter((e) => isCounted(e) && e.churnType === "Transferred");
  return {
    labs: new Set(list.map((e) => e.labId)).size, events: list.length,
    mrr: list.reduce((s, e) => s + toINR(e.previousMrr || 0, labsById[e.labId]?.region), 0),
  };
}

// The date each confirmed-transferred lab moved to Support ({ labId: "YYYY-MM-DD" }).
export function transferDates(events) {
  const out = {};
  events.filter((e) => e.churnType === "Transferred" && e.confirmation === "confirmed").forEach((e) => { out[e.labId] = e.effectiveDate; });
  return out;
}

export const inPeriod = (e, start, end) => e.effectiveDate >= start && e.effectiveDate <= end;
