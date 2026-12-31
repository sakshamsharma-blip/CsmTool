import { supabase } from "../supabaseClient";

// What the lab does (migration 0042) — a different thing from `type` (Parent / Child). null = not set yet.
export const LAB_TYPES = ["Pathology", "Radiology", "Pathology + Radiology"];

// Lab Type filter used by every lab-listing screen. A child lab with no type of its own counts as its parent's type.
// A Parent stays in the list when it matches itself OR any of its child labs does (as the container for that branch),
// so a Radiology branch of a Pathology group is still found when you filter Radiology.
export function filterLabsByLabType(labs, labType) {
  if (!labType) return labs;
  const byId = {};
  labs.forEach((l) => { byId[l.id] = l; });
  const effective = (l) => l.labType || (l.parent && byId[l.parent] ? byId[l.parent].labType : null) || null;
  const parentsOfMatchingChildren = new Set(labs.filter((l) => l.type === "Child" && effective(l) === labType).map((l) => l.parent));
  return labs.filter((l) => (l.type === "Child" ? effective(l) === labType : l.labType === labType || parentsOfMatchingChildren.has(l.id)));
}

// idByName / nameById translate between the UI (works with CSM names) and the database
// (labs.csm_id is a real profiles.id uuid) — same bridge app.html used.
export async function fetchLabs(idByName) {
  const [{ data, error }, pendingRes] = await Promise.all([
    supabase.from("labs").select("*"),
    // Labs with a churn waiting for a CSM Lead (migration 0056) — the amber "Churn pending" mark. Before 0056 this
    // query fails (no confirmation column), and nothing is pending.
    // Transfers to Support (0058) wait the same way — "Transfer pending".
    supabase.from("churn_log").select("lab_id,churn_type").in("churn_type", ["Churned", "Transferred"]).eq("confirmation", "pending"),
  ]);
  if (error) throw error;
  const pendingRows = pendingRes.error ? [] : pendingRes.data || [];
  const pending = new Set(pendingRows.filter((r) => r.churn_type === "Churned").map((r) => r.lab_id));
  const transferPending = new Set(pendingRows.filter((r) => r.churn_type === "Transferred").map((r) => r.lab_id));
  const nameById = {};
  Object.entries(idByName).forEach(([name, id]) => { nameById[id] = name; });
  return data.map((l) => ({
    id: l.id,
    // The editable, user-facing "Lab ID" (migration 0017) — falls back to the internal id for
    // any row from before that migration ran, or before lab_code is backfilled there.
    labCode: l.lab_code || l.id,
    name: l.name,
    type: l.type,
    labType: l.lab_type || null,
    parent: l.parent_id,
    csm: nameById[l.csm_id] || "",
    plan: l.plan_id,
    region: l.region,
    city: l.city,
    state: l.state,
    country: l.country,
    mrr: Number(l.mrr) || 0,
    status: l.status,
    churnPending: pending.has(l.id),
    transferPending: transferPending.has(l.id),
    creditDays: l.credit_days != null ? String(l.credit_days) : "30",
    billingType: l.billing_type || "Fixed",
    paymentCycle: l.payment_cycle || "Monthly",
    // Only meaningful on a Parent lab once it has children — see computeLabRollup in
    // lib/labRollup.js for what this actually controls.
    billingMode: l.billing_mode || null,
    // In-person visits a year this lab is owed (migration 0030). Required for Parent labs when added.
    yearlyVisitsRequired: l.yearly_visits_required != null ? Number(l.yearly_visits_required) : null,
    remarks: l.remarks || "",
    healthStatus: l.health_status || null,
    lastRating: l.last_rating != null ? Number(l.last_rating) : null,
    testimonialCollected: !!l.testimonial_collected,
    testimonialVideoUrl: l.testimonial_video_url || "",
    testimonialCollectedBy: l.testimonial_collected_by || null,
    testimonialCollectedAt: l.testimonial_collected_at || null,
    createdAt: l.created_at || null,
  }));
}

export async function insertLab(lab, idByName) {
  const { error } = await supabase.from("labs").insert({
    id: lab.id,
    // Starts equal to id (both come from the same "Lab ID" field on Add Lab) — lab_code is the
    // one that can be renamed later from Lab Details; id stays fixed once created.
    lab_code: lab.id,
    name: lab.name,
    type: lab.type,
    ...(lab.labType ? { lab_type: lab.labType } : {}),
    parent_id: lab.parent || null,
    csm_id: idByName[lab.csm] || null,
    plan_id: lab.plan,
    region: lab.region,
    city: lab.city || null,
    state: lab.state,
    country: lab.country,
    mrr: lab.mrr,
    status: lab.status,
    credit_days: lab.creditDays ? parseInt(lab.creditDays, 10) : null,
    billing_type: lab.billingType || null,
    payment_cycle: lab.paymentCycle || null,
    billing_mode: lab.billingMode || null,
    remarks: lab.remarks || null,
    ...(lab.yearlyVisitsRequired != null ? { yearly_visits_required: lab.yearlyVisitsRequired } : {}),
  });
  if (error) throw error;
  recordMrrSnapshot(lab.id, lab.mrr, lab.region, "lab_created").catch((err) => console.error(err));
}

// Set (or change) a Parent lab's Billing Mode — "Consolidated" (one invoice covers the whole
// group; the parent's own mrr is the group's real MRR) or "Per-Branch" (each child billed
// separately; the parent's own mrr is ignored in favor of summing children). See
// computeLabRollup in lib/labRollup.js for where this is actually applied.
export async function updateLabBillingMode(labId, billingMode) {
  const { error } = await supabase.from("labs").update({ billing_mode: billingMode || null }).eq("id", labId);
  if (error) throw error;
}

// One row per MRR change, going forward — see migrations/0011 for why this can't be backfilled.
// Best-effort, fire-and-forget from callers — same convention as logActivity — a snapshot
// failure should never block the real MRR write that triggered it.
export async function recordMrrSnapshot(labId, mrr, region, source = "manual") {
  const { error } = await supabase.from("mrr_snapshot").insert({ lab_id: labId, mrr, region, source });
  if (error) throw error;
}

// Every lab's MRR history, oldest first (RLS scoped) — the KPI page's Retention needs each lab's MRR at a past date.
export async function fetchAllMrrSnapshots() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("mrr_snapshot").select("lab_id,mrr,logged_at")
      .order("logged_at", { ascending: true }).range(from, from + 999);
    if (error) throw error;
    out.push(...(data || []).map((r) => ({ labId: r.lab_id, mrr: Number(r.mrr) || 0, loggedAt: r.logged_at })));
    if (!data || data.length < 1000) return out;
  }
}

export async function fetchMrrHistory(labId) {
  const { data, error } = await supabase
    .from("mrr_snapshot")
    .select("id,mrr,region,source,logged_at")
    .eq("lab_id", labId)
    .order("logged_at", { ascending: true });
  if (error) throw error;
  return (data || []).map((r) => ({ id: r.id, mrr: Number(r.mrr) || 0, region: r.region, source: r.source, loggedAt: r.logged_at }));
}

export async function updateLabCsm(labId, csmName, idByName) {
  const { error } = await supabase.from("labs").update({ csm_id: idByName[csmName] || null }).eq("id", labId);
  if (error) throw error;
}

export async function updateLabPlan(labId, planId) {
  const { error } = await supabase.from("labs").update({ plan_id: planId }).eq("id", labId);
  if (error) throw error;
}

// Called when a Monthly invoice is uploaded and confirmed — see src/lib/invoices.js. Amount is
// in the lab's own native currency (INR for Domestic, USD for ROW).
export async function updateLabMRR(labId, newMrr, region, source = "invoice") {
  const { error } = await supabase.from("labs").update({ mrr: newMrr }).eq("id", labId);
  if (error) throw error;
  if (region) recordMrrSnapshot(labId, newMrr, region, source).catch((err) => console.error(err));
}

// Plain status changes (Active/Inactive/At Risk). Churned / Transferred are never set from here by a person: they come from
// a churn or transfer confirmed by a CSM Lead (src/lib/churn.js), which also sets MRR to 0.
export async function updateLabStatus(labId, status) {
  const { error } = await supabase.from("labs").update({ status }).eq("id", labId);
  if (error) throw error;
}

// Editable Lab Details fields — Lab Name and Lab ID (lab_code — see migration 0017; labs.id
// itself, the internal primary key, is never touched here) plus anything else that isn't already
// covered by its own dedicated action (CSM, Plan, Status). Available to whoever can already see
// this lab (the owning CSM, or any Lead/Admin) — same visibility the RLS policy already enforces.
export async function updateLabDetails(labId, { name, labCode, labType, city, state, country, region, billingType, paymentCycle, creditDays, remarks, yearlyVisitsRequired }) {
  const patch = {
    city: city || null,
    state,
    country,
    region,
    billing_type: billingType || null,
    payment_cycle: paymentCycle || null,
    remarks: remarks || null,
  };
  // Left out when not given (a plain CSM can't change Credit Days — Dec 31 2026, trigger labs_credit_days_lead_only).
  if (creditDays !== undefined) patch.credit_days = creditDays !== "" && creditDays != null ? parseInt(creditDays, 10) : null;
  if (name !== undefined) patch.name = name;
  if (labCode !== undefined) patch.lab_code = labCode;
  if (labType !== undefined) patch.lab_type = labType || null;
  if (yearlyVisitsRequired !== undefined) patch.yearly_visits_required = yearlyVisitsRequired === "" || yearlyVisitsRequired == null ? null : parseInt(yearlyVisitsRequired, 10);
  const { error } = await supabase.from("labs").update(patch).eq("id", labId);
  if (error) throw error;
}

export async function updateLabTestimonial(labId, { collected, videoUrl, csmId }) {
  const { error } = await supabase.from("labs").update({
    testimonial_collected: collected,
    testimonial_video_url: videoUrl || null,
    testimonial_collected_by: collected ? csmId || null : null,
    testimonial_collected_at: collected ? new Date().toISOString() : null,
  }).eq("id", labId);
  if (error) throw error;
}
