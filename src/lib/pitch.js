import { supabase } from "../supabaseClient";
import { markParamIncluded, unmarkParamIncluded, markModuleInScope, recordParamChange, normalizePitch, STATUS_ACTIVE, PURCHASED_START_STATUS } from "./adoption";
import { recordPurchase, fetchActivePurchase, markPurchaseLost } from "./purchases";
import { logActivity } from "./activity";
import { logLostAfterPurchase } from "./churn";
import { syncItemTask, closeItemTasks } from "./tasks";

// Expansion stages for a Not-in-plan parameter (list and order: decision Oct 23 2026). "Purchased" is the one
// stage with real consequences: it asks Priced or Trial, records the purchase on the Expansion tab (feature_purchases —
// Collections is invoice-only and is not written to) and moves the feature onto the In-plan track (see
// markFeatureAdded below). The two Lost stages are kept at the end: "Lost in Expansion" =
// the pitch never converted (recorded + logged only). "Lost after Purchase" = it was bought and then lost: the
// feature's charge goes to the Churn Report as a Contraction; the lab's MRR is untouched (see markLostAfterPurchase).
// (Onboarding / Setup was removed from this list Oct 26 2026 — onboarding happens on the In-plan list after Purchased.)
export const PITCH_STATUSES = ["To-Do", "Pitching", "Trial", "Purchased", "Not Required", "Not Applicable", "Lost in Expansion", "Lost after Purchase"];
// Stages that mean work is under way — an item at one of these has an open task on Tasks (with STATUS_ACTIVE for In-plan items).
export const PITCH_ACTIVE_STATUSES = ["Pitching", "Trial"];
// Still open (not bought, not closed) — what My Portfolio lists as "to pitch".
export const PITCH_OPEN_STATUSES = ["To-Do", ...PITCH_ACTIVE_STATUSES];
export { STATUS_ACTIVE };

// Stage choices for one parameter. Once a feature has been bought it is on the In-plan track (its status
// dropdown); the only Expansion stage left for it is "Lost after Purchase" (which logs a
// Contraction) — "Lost in Expansion" only if that's already its stage (older data).
export function pitchOptionsFor(purchased, currentStage) {
  if (!purchased) return PITCH_STATUSES.filter((s) => s !== "Lost after Purchase" || s === currentStage);
  return PITCH_STATUSES.filter((s) => s === "Purchased" || s === "Lost after Purchase" || s === currentStage);
}

// Bulk fetch across every lab — mirrors fetchAllLabsAdoption. Rows are keyed the same way the UI reads
// them: "mod:<moduleKey>" for a module not yet in scope, "param:<moduleKey>|<paramName>" for an
// in-scope module's Expansion feature.
export async function fetchAllPitchStatus() {
  const { data, error } = await supabase.from("pitch_status").select("lab_id,module_key,param_name,status");
  if (error) throw error;
  const byLab = {};
  (data || []).forEach((r) => {
    byLab[r.lab_id] = byLab[r.lab_id] || {};
    const key = r.param_name ? `param:${r.module_key}|${r.param_name}` : `mod:${r.module_key}`;
    byLab[r.lab_id][key] = normalizePitch(r.status);
  });
  return byLab;
}

// One lab's pitch records, keyed the same way as fetchAllPitchStatus's per-lab map — what the lab's own
// Adoption tab needs so its stage dropdowns match My Portfolio's (same pitch_status rows).
export async function fetchLabPitchStatus(labId) {
  const { data, error } = await supabase.from("pitch_status").select("module_key,param_name,status").eq("lab_id", labId);
  if (error) throw error;
  const map = {};
  (data || []).forEach((r) => {
    map[r.param_name ? `param:${r.module_key}|${r.param_name}` : `mod:${r.module_key}`] = normalizePitch(r.status);
  });
  return map;
}

// Expected live date and description of each feature expansion (migration 0047), keyed "<lab>|<module>|<param>".
// Reads every column so it still works before that migration has run.
export async function fetchFeatureDetails() {
  const { data, error } = await supabase.from("pitch_status").select("*").not("param_name", "is", null);
  if (error) throw error;
  return Object.fromEntries((data || []).map((r) => [`${r.lab_id}|${r.module_key}|${r.param_name}`, { expectedLive: r.expected_live_date || null, description: r.description || "" }]));
}

// Upserted with the stage it's at now, so a stage change never touches these two and these never move the stage.
export async function saveFeatureDetails({ labId, moduleKey, paramName, stage, expectedLive, description, label, csmId }) {
  const { error } = await supabase.from("pitch_status").upsert(
    { lab_id: labId, module_key: moduleKey, param_name: paramName, status: stage, expected_live_date: expectedLive || null, description: description || null },
    { onConflict: "lab_id,module_key,param_name" }
  );
  if (error) throw error;
  logActivity(labId, {
    kind: "Expansion Update",
    title: `${label} details updated`,
    meta: [expectedLive ? `Expected live ${expectedLive}` : null, description || null].filter(Boolean).join(" · ") || null,
    csmId,
  }).catch((err) => console.error(err));
}

async function upsertPitchStatus(labId, moduleKey, paramName, status) {
  const { error } = await supabase.from("pitch_status").upsert(
    { lab_id: labId, module_key: moduleKey, param_name: paramName, status },
    { onConflict: "lab_id,module_key,param_name" }
  );
  if (error) throw error;
}

// Every pitch-stage change — whatever the stage, with or without a comment — is written to Lab History
// as a check-in-sourced entry (activity_log.source = 'checkin'), so it sits alongside the lab's logged
// check-ins. `comment` is optional; `from` is the stage it moved away from; `label` is the human name of
// the module/feature (falls back to the raw key when a caller doesn't have one).
function logPitchChange(labId, { moduleKey, paramName, label, from, to, comment, csmId, kind = "Pitch Updated", title }) {
  const what = label || paramName || moduleKey;
  const trimmed = (comment || "").trim();
  // Also part of the parameter's own audit trail (Adoption tab → click the parameter).
  if (paramName && trimmed) {
    recordParamChange(labId, moduleKey, paramName, `Stage: ${from || "—"} → ${to}`, trimmed, csmId).catch((err) => console.error(err));
  }
  return logActivity(labId, {
    kind,
    title: title || `Pitch stage changed: ${from || "—"} → ${to}`,
    meta: `${what}: ${from || "—"} → ${to}${trimmed ? ` — ${trimmed}` : ""}`,
    csmId,
    source: "checkin",
    details: { pitch: { moduleKey, paramName: paramName || null, label: what, from: from || null, to, comment: trimmed || null } },
  }).catch((err) => console.error(err));
}

export async function setModulePitchStatus(labId, moduleKey, status, csmId, { comment, from, label } = {}) {
  await upsertPitchStatus(labId, moduleKey, null, status);
  logPitchChange(labId, { moduleKey, paramName: null, label, from, to: status, comment, csmId });
}

export async function setParamPitchStatus(labId, moduleKey, paramName, status, csmId, { comment, from, label } = {}) {
  await upsertPitchStatus(labId, moduleKey, paramName, status);
  logPitchChange(labId, { moduleKey, paramName, label, from, to: status, comment, csmId });
}

// Confirms an "Added" pitch: records the pitch status, graduates the feature/module onto the Adoption
// tab, and records the purchase (date, Priced / Trial, monthly charge) on the Expansion tab. It does NOT touch
// Collections — that is driven only by uploaded invoices.
// `fromParent` (Apply to child labs, Dec 28 2026): a child marked purchased together with its parent — no purchase record and
// no charge of its own (the charge sits on the parent), so Expansion MRR counts it once.
export async function markFeatureAdded(target, amount, isTrial, csmId, comment, { fromParent = null } = {}) {
  const { labId, moduleKey, paramName, level, label, existingParamState, fromStatus } = target;
  await upsertPitchStatus(labId, moduleKey, level === "param" ? paramName : null, "Purchased");
  if (level === "module") {
    await markModuleInScope(labId, moduleKey);
  } else {
    await markParamIncluded(labId, moduleKey, paramName, existingParamState);
  }
  if (!fromParent) await recordPurchase({ labId, moduleKey, paramName: level === "param" ? paramName : null, label, amount: isTrial ? 0 : amount, isTrial, csmId });
  const trimmed = (comment || "").trim();
  const sym = target.region === "ROW" ? "$" : "₹";
  if (fromParent) {
    const how = `charged on the parent lab, ${fromParent}`;
    if (level === "param" && trimmed) {
      await recordParamChange(labId, moduleKey, paramName, `Stage: ${fromStatus || "—"} → Purchased (${how})`, trimmed, csmId).catch((err) => console.error(err));
    }
    await logActivity(labId, {
      kind: "Expansion Converted", title: `Pitch stage changed: ${fromStatus || "—"} → Purchased`,
      meta: `${label}: ${fromStatus || "—"} → Purchased — ${how}${trimmed ? ` — ${trimmed}` : ""}`, csmId, source: "checkin",
      details: { pitch: { moduleKey, paramName: level === "param" ? paramName : null, label, from: fromStatus || null, to: "Purchased", comment: trimmed || null, amount: 0, isTrial: false, fromParent } },
    });
    return;
  }
  if (level === "param" && trimmed) {
    await recordParamChange(labId, moduleKey, paramName,
      `Stage: ${fromStatus || "—"} → Purchased (${isTrial ? "trial" : `${sym}${amount.toLocaleString("en-IN")}/mo`})`, trimmed, csmId)
      .catch((err) => console.error(err));
  }
  await logActivity(labId, {
    kind: "Expansion Converted",
    title: `Pitch stage changed: ${fromStatus || "—"} → Purchased`,
    meta: `${label}: ${fromStatus || "—"} → Purchased${isTrial ? " — trial/free" : ` — ${sym}${amount.toLocaleString("en-IN")}/mo`}${trimmed ? ` — ${trimmed}` : ""}`,
    csmId,
    source: "checkin",
    details: { pitch: { moduleKey, paramName: level === "param" ? paramName : null, label, from: fromStatus || null, to: "Purchased", comment: trimmed || null, amount: isTrial ? 0 : amount, isTrial } },
  });
}

// Older purchases (before Oct 30 2026) created a Collections entry instead of a purchase record — still read as the
// fallback when a feature has no purchase record. Module-level pitches have param_name null.
export async function fetchFeatureCollectionsItems(labId, moduleKey, paramName) {
  let q = supabase.from("collections_items")
    .select("id,amount,is_trial,collected_manual,label,added_date,created_at")
    .eq("lab_id", labId).eq("module_key", moduleKey)
    .order("created_at", { ascending: false });
  q = paramName ? q.eq("param_name", paramName) : q.is("param_name", null);
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

// "Lost after Purchase": records the stage (with the comment, logged like every stage change), marks the purchase lost,
// and adds a Contraction (a request for a Lead when a plain CSM did it, Dec 17 2026) of the feature's monthly charge to the Churn Report (decision Dec 4 2026 — the CSM
// does nothing more). The lab's MRR is NOT changed: MRR is only what the CSM types in. A trial / free feature has no
// charge, so only the stage is recorded. Returns { lostAmount }.
export async function markLostAfterPurchase(target, { csmId, comment, from, reason, isLead }) {
  const { labId, moduleKey, paramName, level, label } = target;
  const opts = { comment, from, label };
  if (level === "module") await setModulePitchStatus(labId, moduleKey, "Lost after Purchase", csmId, opts);
  else await setParamPitchStatus(labId, moduleKey, paramName, "Lost after Purchase", csmId, opts);

  const purchase = await fetchActivePurchase(labId, moduleKey, level === "param" ? paramName : null);
  if (purchase) await markPurchaseLost(purchase.id, comment);
  let lostAmount = 0, dueAmount = 0;
  if (purchase && !purchase.isTrial && purchase.monthlyCharge > 0) {
    lostAmount = purchase.monthlyCharge;
  } else if (!purchase) {
    const items = await fetchFeatureCollectionsItems(labId, moduleKey, level === "param" ? paramName : null);
    const priced = items.find((i) => !i.is_trial && Number(i.amount) > 0);
    if (priced) { lostAmount = Number(priced.amount); dueAmount = Math.max(0, lostAmount - (Number(priced.collected_manual) || 0)); }
  }
  if (!lostAmount) return { lostAmount: 0 };
  await logLostAfterPurchase({
    labId, label, moduleKey, paramName: level === "param" ? paramName : null, amount: lostAmount, reasonCategory: reason,
    comment: (comment || "").trim(), csmId, dueAmount, isLead,
  });
  return { lostAmount };
}

// One entry point for every stage change (My Portfolio, Tasks → Pitch Reminders, a lab's Adoption tab), so
// the three screens can never drift apart. `target` = { labId, moduleKey, paramName, level, label,
// existingParamState, region }. Returns { newMrr, message } — newMrr is set only when the lab's MRR changed.
// `due` (optional) = due date for the item's task when it is (still) under way.
// `fromParent` (Apply to child labs): the parent lab's name — the child gets no charge, no Contraction and no new task.
export async function applyPitchStageChange(target, { from, to, comment, amount, isTrial, csmId, due, reason, isLead, fromParent = null }) {
  const isParam = target.level !== "module";
  const item = { labId: target.labId, moduleKey: target.moduleKey, paramName: target.paramName, actorId: csmId, createIfMissing: !fromParent };
  if (to === "Purchased") {
    await markFeatureAdded({ ...target, fromStatus: from }, amount, isTrial, csmId, comment, { fromParent });
    if (isParam) {
      // The Expansion cycle is complete; the feature starts on the In-plan list at Onboarding / Setup.
      await syncItemTask({ ...item, source: "Expansion", stage: "Purchased", active: false }).catch((err) => console.error(err));
      await syncItemTask({ ...item, source: "Adoption", stage: PURCHASED_START_STATUS, active: true, due }).catch((err) => console.error(err));
    }
    return { newMrr: null, message: `${target.label} marked Purchased${isTrial ? " (trial)" : ""} — now on the In-plan list at ${PURCHASED_START_STATUS}.` };
  }
  if (to === "Lost after Purchase" && fromParent) {
    // The loss is logged once, on the parent. The child only records the stage (a child with its own priced charge is
    // skipped by the caller and marked on its own page).
    const opts = { comment, from, label: target.label };
    if (target.level === "module") await setModulePitchStatus(target.labId, target.moduleKey, to, csmId, opts);
    else await setParamPitchStatus(target.labId, target.moduleKey, target.paramName, to, csmId, opts);
    const purchase = await fetchActivePurchase(target.labId, target.moduleKey, isParam ? target.paramName : null);
    if (purchase) await markPurchaseLost(purchase.id, comment);
    if (isParam) await closeItemTasks(target.labId, target.moduleKey, target.paramName, csmId).catch((err) => console.error(err));
    return { newMrr: null, message: `${target.label}: ${from} → ${to}.` };
  }
  if (to === "Lost after Purchase") {
    if (isParam) await closeItemTasks(target.labId, target.moduleKey, target.paramName, csmId).catch((err) => console.error(err));
    const { lostAmount } = await markLostAfterPurchase(target, { csmId, comment, from, reason, isLead });
    const sym = target.region === "ROW" ? "$" : "₹";
    return {
      newMrr: null,
      message: lostAmount
        ? `${target.label} lost — ${sym}${lostAmount.toLocaleString("en-IN")}/month added to the Churn Report as a Contraction${isLead ? "" : " — waiting for a CSM Lead to confirm"}.`
        : `${target.label} marked Lost after Purchase (no priced charge on record, so nothing goes to the Churn Report).`,
    };
  }
  const opts = { comment, from, label: target.label };
  if (target.level === "module") await setModulePitchStatus(target.labId, target.moduleKey, to, csmId, opts);
  else {
    await setParamPitchStatus(target.labId, target.moduleKey, target.paramName, to, csmId, opts);
    await syncItemTask({ ...item, source: "Expansion", stage: to, active: PITCH_ACTIVE_STATUSES.includes(to), due }).catch((err) => console.error(err));
  }
  return { newMrr: null, message: `${target.label}: ${from} → ${to}.` };
}

// Deletes a feature purchase from Expansion → Deals & Purchases (decision Dec 31 2026; a CSM Lead / Admin only — the screen
// offers it to them alone). The purchase record and its charge go (so Expansion MRR drops), and a feature still at Purchased
// goes back to Trial: off the In-plan list, its Adoption task closed and an Expansion task at Trial. The comment is required
// and kept in the parameter's history and Lab History. A feature already lost only loses the record.
export async function deleteFeaturePurchase({ purchaseId, labId, moduleKey, paramName, label, currentStage, existingParamState, comment, csmId, region, monthly, isTrial }) {
  const { data, error } = await supabase.from("feature_purchases").delete().eq("id", purchaseId).select("id");
  if (error) throw error;
  if (!data || !data.length) throw new Error("The purchase wasn't deleted — you may not have access to this lab.");
  const trimmed = (comment || "").trim();
  const backToTrial = !!paramName && currentStage === "Purchased";
  if (backToTrial) {
    await upsertPitchStatus(labId, moduleKey, paramName, "Trial");
    await unmarkParamIncluded(labId, moduleKey, paramName, existingParamState);
    await recordParamChange(labId, moduleKey, paramName, "Stage: Purchased → Trial", `Purchase deleted — ${trimmed}`, csmId).catch((err) => console.error(err));
    const item = { labId, moduleKey, paramName, actorId: csmId };
    await syncItemTask({ ...item, source: "Adoption", stage: "Purchase deleted", active: false }).catch((err) => console.error(err));
    await syncItemTask({ ...item, source: "Expansion", stage: "Trial", active: true }).catch((err) => console.error(err));
  }
  const sym = region === "ROW" ? "$" : "₹";
  await logActivity(labId, {
    kind: "Expansion Update",
    title: "Feature purchase deleted",
    meta: `${label || paramName || "Feature"}${isTrial ? " (trial)" : monthly ? ` — ${sym}${Number(monthly).toLocaleString("en-IN")}/mo` : ""}${backToTrial ? " · back to Trial" : ""} — ${trimmed}`,
    csmId, source: "checkin",
  }).catch((err) => console.error(err));
  return { backToTrial };
}
