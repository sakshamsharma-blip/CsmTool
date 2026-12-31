import { supabase } from "../supabaseClient";
import { logActivity } from "./activity";

// What counts as Expansion MRR / ARR lives with the connector's copy of the rules.
export { expansionRows, isLiveOn, revenueOn } from "../../supabase/functions/_shared/expansionRevenue.js";

// Expansion Opportunities — deal-level upsell tracking (Onboarding/Pipeline/Live/Lost), separate
// from the module/param-level Pitch Pipeline on My Portfolio. Amounts are stored in the lab's own
// native currency, same convention as collections_items/invoices — see src/lib/format.js's
// toINR/toUSD/fmtMoney(amount, lab.region) for conversion at display time.
export const EXPANSION_STATUSES = ["Onboarding", "Pipeline", "Live", "Lost"];

const COLUMNS = "id,lab_id,title,module_key,billing_type,one_time_value,monthly_revenue,annual_revenue,deal_won_date,expected_live_date,status,comments,csm_id,created_at,updated_at";

// Recurring (monthly / annual, counts in Expansion MRR / ARR) or One-time (one value, never in MRR / ARR — migration 0055).
const billingFields = (billingType, oneTimeValue) => (billingType === "One-time"
  ? { billing_type: "One-time", one_time_value: oneTimeValue || 0 }
  : { billing_type: "Recurring", one_time_value: null });

function mapRow(r) {
  return {
    id: r.id,
    labId: r.lab_id,
    title: r.title || "",
    moduleKey: r.module_key || null,
    billingType: r.billing_type === "One-time" ? "One-time" : "Recurring",
    oneTimeValue: Number(r.one_time_value) || 0,
    monthlyRevenue: Number(r.monthly_revenue) || 0,
    annualRevenue: Number(r.annual_revenue) || 0,
    dealWonDate: r.deal_won_date,
    expectedLiveDate: r.expected_live_date,
    status: r.status,
    comments: r.comments || "",
    csmId: r.csm_id,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export async function fetchAllExpansionOpportunities() {
  const { data, error } = await supabase
    .from("expansion_opportunities")
    .select(COLUMNS)
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapRow);
}

export async function addExpansionOpportunity({ labId, title, moduleKey, billingType, oneTimeValue, monthlyRevenue, annualRevenue, dealWonDate, expectedLiveDate, status, comments, csmId }, labName) {
  const { error } = await supabase.from("expansion_opportunities").insert({
    lab_id: labId,
    title: title || null,
    module_key: moduleKey || null,
    ...billingFields(billingType, oneTimeValue),
    monthly_revenue: billingType === "One-time" ? 0 : monthlyRevenue || 0,
    annual_revenue: billingType === "One-time" ? 0 : annualRevenue || 0,
    deal_won_date: dealWonDate || null,
    expected_live_date: expectedLiveDate || null,
    status: status || "Pipeline",
    comments: comments || null,
    csm_id: csmId || null,
  });
  if (error) throw error;
  logActivity(labId, {
    kind: "Expansion Opportunity Added",
    title: `Expansion opportunity added (${status || "Pipeline"})`,
    meta: labName ? `for ${labName}` : null,
    csmId,
  }).catch((err) => console.error(err));
}

export async function updateExpansionOpportunity(id, { labId, title, moduleKey, billingType, oneTimeValue, monthlyRevenue, annualRevenue, dealWonDate, expectedLiveDate, status, comments, csmId }, labName) {
  const { error } = await supabase
    .from("expansion_opportunities")
    .update({
      title: title || null,
      module_key: moduleKey || null,
      ...billingFields(billingType, oneTimeValue),
      monthly_revenue: billingType === "One-time" ? 0 : monthlyRevenue || 0,
      annual_revenue: billingType === "One-time" ? 0 : annualRevenue || 0,
      deal_won_date: dealWonDate || null,
      expected_live_date: expectedLiveDate || null,
      status,
      comments: comments || null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id);
  if (error) throw error;
  logActivity(labId, {
    kind: "Expansion Opportunity Updated",
    title: `Expansion opportunity set to ${status}`,
    meta: labName ? `for ${labName}` : null,
    csmId,
  }).catch((err) => console.error(err));
}

// Deletes a Manual deal (decision Dec 31 2026): the lab's CSM or a Lead / Admin (RLS). Logged to Lab History with the reason.
export async function deleteExpansionOpportunity(deal, labName, comment, csmId) {
  const { data, error } = await supabase.from("expansion_opportunities").delete().eq("id", deal.id).select("id");
  if (error) throw error;
  if (!data || !data.length) throw new Error("The deal wasn't deleted — you may not have access to this lab.");
  logActivity(deal.labId, {
    kind: "Expansion Opportunity Updated",
    title: "Expansion deal deleted",
    meta: `${deal.title || "Deal"}${labName ? ` for ${labName}` : ""} (${deal.status || "—"}) — ${(comment || "").trim()}`,
    csmId,
  }).catch((err) => console.error(err));
}
