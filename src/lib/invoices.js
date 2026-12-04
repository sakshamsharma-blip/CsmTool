import { supabase } from "../supabaseClient";
import { logActivity } from "./activity";
import { nativeCurrency } from "./format";
import { dueDateFor, addDaysISO } from "./dates";

// ---- billing periods (Oct 2026) ----
// Recurring invoices can cover 1, 3, 6 or 12 months from their invoice date; ProRata is a one-off top-up (no period).
// Invoices no longer move a lab's MRR (decision Dec 4 2026): Collections and MRR are separate sections. The monthly
// equivalent (sub total ÷ months) is still shown next to an invoice, for reference only.
export const INVOICE_TYPES = [
  { value: "Monthly", label: "Monthly", months: 1 },
  { value: "Quarterly", label: "Quarterly (3 months)", months: 3 },
  { value: "HalfYearly", label: "Half-yearly (6 months)", months: 6 },
  { value: "Annual", label: "Annual (12 months)", months: 12 },
  { value: "ProRata", label: "Pro-Rata (one-off top-up)", months: null },
];
export function invoiceMonths(type) {
  return INVOICE_TYPES.find((t) => t.value === type)?.months ?? null;
}
export function isRecurringInvoice(type) {
  return invoiceMonths(type) != null;
}
export function invoiceTypeLabel(type) {
  return { Monthly: "Monthly", Quarterly: "Quarterly", HalfYearly: "Half-yearly", Annual: "Annual", ProRata: "Pro-Rata" }[type] || type;
}
// What a recurring invoice is worth per month (2 decimals). ProRata → null.
export function monthlyEquivalent(type, subTotal) {
  const m = invoiceMonths(type);
  return m ? Math.round(((Number(subTotal) || 0) / m) * 100) / 100 : null;
}
// Last day a recurring invoice covers: invoice date + its months − 1 day (Oct 1, half-yearly → Mar 31).
export function coveredUntil(type, invoiceDate) {
  const m = invoiceMonths(type);
  if (!m || !invoiceDate) return null;
  // Same day-of-month m months later (clamped to that month's last day, so Jan 31 + 1 month = Feb 28), minus a day.
  const [y, mo, day] = invoiceDate.split("-").map(Number);
  const targetMonthIndex = mo - 1 + m;                       // 0-based, may run past December
  const ty = y + Math.floor(targetMonthIndex / 12);
  const tm = (targetMonthIndex % 12) + 1;
  const lastDay = new Date(ty, tm, 0).getDate();
  const iso = `${ty}-${String(tm).padStart(2, "0")}-${String(Math.min(day, lastDay)).padStart(2, "0")}`;
  return addDaysISO(iso, -1);
}
// The lab's billing cycle (Lab Details → Payment Cycle) → the matching recurring invoice type.
export function invoiceTypeForCycle(paymentCycle) {
  return { Monthly: "Monthly", Quarterly: "Quarterly", "Half Yearly": "HalfYearly", Annual: "Annual" }[paymentCycle] || "Monthly";
}

export async function fetchInvoicesForLab(labId) {
  const { data, error } = await supabase
    .from("invoices")
    .select("id,lab_id,invoice_number,invoice_type,currency,invoice_date,due_date,sub_total,total,collected_manual,collected_at,settlement_date,extracted_ok,source_filename,csm_id,created_at")
    .eq("lab_id", labId)
    .order("invoice_date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapRow);
}

export async function fetchAllInvoices() {
  const { data, error } = await supabase
    .from("invoices")
    .select("id,lab_id,invoice_number,invoice_type,currency,invoice_date,due_date,sub_total,total,collected_manual,collected_at,settlement_date,extracted_ok,source_filename,csm_id,created_at")
    .order("invoice_date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapRow);
}

function mapRow(r) {
  return {
    id: r.id,
    labId: r.lab_id,
    invoiceNumber: r.invoice_number,
    invoiceType: r.invoice_type,
    currency: r.currency,
    invoiceDate: r.invoice_date,
    dueDate: r.due_date,
    subTotal: Number(r.sub_total) || 0,
    total: Number(r.total) || 0,
    collectedManual: Number(r.collected_manual) || 0,
    collectedAt: r.collected_at,
    settlementDate: r.settlement_date || null,
    extractedOk: r.extracted_ok,
    sourceFilename: r.source_filename,
    csmId: r.csm_id,
  };
}

export function invoiceBalance(inv) {
  return Math.max(0, (inv.total || 0) - (inv.collectedManual || 0));
}
export function isInvoiceOpen(inv) {
  return invoiceBalance(inv) > 0;
}
// When the last payment came in: the settlement date if one was given, else when it was typed in (older rows).
export function invoiceLastPayment(inv) {
  return inv.settlementDate ? `${inv.settlementDate}T12:00:00` : inv.collectedAt;
}
export function invoiceStatusLabel(inv) {
  if (!inv.collectedManual) return "Pending";
  return invoiceBalance(inv) > 0 ? "Partially Collected" : "Collected";
}

// Saves a confirmed invoice. `lab` is the full lab record (creditDays for the due date, region for the currency).
// It never changes the lab's MRR (decision Dec 4 2026 — MRR is only what the CSM types in, later synced from the MRR sheet).
// `collected` and `settlementDate` are optional: an invoice entered after it was already paid. Returns { id }.
export async function saveInvoice({ lab, invoiceNumber, invoiceType, invoiceDate, subTotal, total, extractedOk, sourceFilename, csmId, collected = 0, settlementDate = null }) {
  const creditDays = lab.creditDays;
  const dueDate = dueDateFor(invoiceDate, creditDays);
  const currency = nativeCurrency(lab.region);
  const sym = currency === "USD" ? "$" : "₹";

  const { data, error } = await supabase
    .from("invoices")
    .insert({
      lab_id: lab.id,
      invoice_number: invoiceNumber,
      invoice_type: invoiceType,
      currency,
      invoice_date: invoiceDate,
      due_date: dueDate,
      sub_total: subTotal,
      total,
      collected_manual: collected,
      collected_at: collected ? new Date().toISOString() : null,
      settlement_date: settlementDate,
      extracted_ok: extractedOk,
      source_filename: sourceFilename || null,
      csm_id: csmId || null,
    })
    .select("id")
    .single();
  if (error) throw error;

  if (collected) {
    logActivity(lab.id, {
      kind: "Collections Update",
      title: collected >= total ? "Invoice marked fully collected" : "Payment logged against invoice",
      meta: `${sym}${Number(collected).toLocaleString("en-IN")} collected against ${invoiceNumber}, settled ${settlementDate}`,
      csmId,
    }).catch((err) => console.error(err));
  }
  await logActivity(lab.id, {
    kind: "Invoice Uploaded",
    title: `${invoiceTypeLabel(invoiceType)} invoice ${invoiceNumber} added`,
    meta: `${sym}${Number(total).toLocaleString("en-IN")} dated ${invoiceDate}${isRecurringInvoice(invoiceType) ? `, covers to ${coveredUntil(invoiceType, invoiceDate)}` : ""}; due ${dueDate}`,
    csmId,
  }).catch((err) => console.error(err));
  return { id: data.id };
}

export async function updateInvoiceCollected(invoiceId, manualAmount, totalOwed, labId, csmId, invoiceNumber, region, settlementDate = null) {
  const nowIso = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("invoices")
    .update({ collected_manual: manualAmount, collected_at: nowIso, settlement_date: settlementDate })
    .eq("id", invoiceId)
    .select("id");
  if (error) throw error;
  // Row Level Security can make an UPDATE match zero rows without raising any error — the call "succeeds"
  // but nothing is saved. Treat that as a failure so the person sees it instead of a silent no-op.
  if (!updated || updated.length === 0) {
    throw new Error("The payment wasn't saved — this invoice couldn't be updated (you may not have access to this lab). Nothing changed.");
  }
  const fullyCollected = manualAmount >= totalOwed;
  logActivity(labId, {
    kind: "Collections Update",
    title: fullyCollected ? "Invoice marked fully collected" : "Payment logged against invoice",
    meta: `${region === "ROW" ? "$" : "₹"}${Number(manualAmount).toLocaleString("en-IN")} collected so far against ${invoiceNumber}${settlementDate ? `, settled ${settlementDate}` : ""}`,
    csmId,
  }).catch((err) => console.error(err));
  return fullyCollected ? "Collected" : "Partially Collected";
}

// ---- editing / deleting an invoice (neither changes MRR) ----

// Edits an invoice's number / type / date / amounts (due date is recomputed from the new date + credit
// days). Doesn't touch MRR.
export async function updateInvoice(inv, { invoiceNumber, invoiceType, invoiceDate, subTotal, total, settlementDate }, lab, csmId) {
  const dueDate = dueDateFor(invoiceDate, lab.creditDays);
  const { data: updated, error } = await supabase.from("invoices").update({
    invoice_number: invoiceNumber, invoice_type: invoiceType, invoice_date: invoiceDate, due_date: dueDate,
    sub_total: subTotal, total, settlement_date: settlementDate,
  }).eq("id", inv.id).select("id");
  if (error) throw error;
  if (!updated || !updated.length) throw new Error("The invoice wasn't updated — you may not have access to this lab.");
  const sym = lab.region === "ROW" ? "$" : "₹";
  await logActivity(lab.id, {
    kind: "Invoice Uploaded",
    title: `Invoice ${invoiceNumber} edited`,
    meta: `${invoiceTypeLabel(invoiceType)}, ${invoiceDate}, sub total ${sym}${subTotal.toLocaleString("en-IN")}, total ${sym}${total.toLocaleString("en-IN")}, due ${dueDate}${settlementDate ? `, settled ${settlementDate}` : ""}`,
    csmId,
  }).catch((err) => console.error(err));
}

// Deletes an invoice (and any payment recorded against it). Doesn't touch MRR.
export async function deleteInvoice(inv, lab, csmId) {
  const { data: deleted, error } = await supabase.from("invoices").delete().eq("id", inv.id).select("id");
  if (error) throw error;
  if (!deleted || !deleted.length) throw new Error("The invoice wasn't deleted — you may not have access to this lab.");
  await logActivity(lab.id, {
    kind: "Invoice Uploaded",
    title: `Invoice ${inv.invoiceNumber} deleted`,
    meta: `${invoiceTypeLabel(inv.invoiceType)} invoice dated ${inv.invoiceDate}${inv.collectedManual ? ` (had ${inv.collectedManual} collected against it)` : ""}`,
    csmId,
  }).catch((err) => console.error(err));
}
