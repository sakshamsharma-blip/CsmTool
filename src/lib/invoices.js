import { supabase } from "../supabaseClient";
import { logActivity } from "./activity";
import { nativeCurrency } from "./format";
import { dueDateFor } from "./dates";

export * from "./invoiceRules";
import { coveredUntil, invoiceTypeLabel, isRecurringInvoice } from "./invoiceRules";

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
