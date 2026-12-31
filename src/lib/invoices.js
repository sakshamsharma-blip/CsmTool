import { supabase } from "../supabaseClient";
import { logActivity } from "./activity";
import { nativeCurrency } from "./format";
import { dueDateFor } from "./dates";

export * from "./invoiceRules";
import { coveredUntil, invoiceTypeLabel, isRecurringInvoice, convertAt, currencySymbol } from "./invoiceRules";
import { fetchRateOn } from "./fx";
// Columns are read with "*" so the page still loads if migration 0061 (the £ / € columns) hasn't been run yet.

export async function fetchInvoicesForLab(labId) {
  const { data, error } = await supabase
    .from("invoices")
    .select("*")
    .eq("lab_id", labId)
    .order("invoice_date", { ascending: false });
  if (error) throw error;
  return (data || []).map(mapRow);
}

export async function fetchAllInvoices() {
  const { data, error } = await supabase
    .from("invoices")
    .select("*")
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
    // £ / € invoices (0061): what was printed, and the rate it was converted to USD at.
    origCurrency: r.orig_currency || null,
    origSubTotal: r.orig_sub_total != null ? Number(r.orig_sub_total) : null,
    origTotal: r.orig_total != null ? Number(r.orig_total) : null,
    origCollected: r.orig_collected != null ? Number(r.orig_collected) : null,
    fxRate: r.fx_rate != null ? Number(r.fx_rate) : null,
    fxDate: r.fx_date || null,
    fxEstimated: !!r.fx_estimated,
  };
}

// The columns for a £ / € invoice. `fx` = { currency, rate, date, estimated, subTotal, total, collected } — the amounts as
// printed. Without `fx` (a normal USD / INR invoice) the columns are cleared.
function fxColumns(fx) {
  if (!fx) return { orig_currency: null, orig_sub_total: null, orig_total: null, orig_collected: null, fx_rate: null, fx_date: null, fx_estimated: false };
  return {
    orig_currency: fx.currency, orig_sub_total: fx.subTotal, orig_total: fx.total, orig_collected: fx.collected ?? 0,
    fx_rate: fx.rate, fx_date: fx.date, fx_estimated: !!fx.estimated,
  };
}
const fxNote = (fx) => (fx ? ` (${currencySymbol(fx.currency)}${Number(fx.total).toLocaleString("en-IN")} at ${fx.rate} on ${fx.date}${fx.estimated ? ", estimated" : ""})` : "");

// Saves a confirmed invoice. `lab` is the full lab record (creditDays for the due date, region for the currency).
// It never changes the lab's MRR (decision Dec 4 2026 — MRR is only what the CSM types in, later synced from the MRR sheet).
// `collected` and `settlementDate` are optional: an invoice entered after it was already paid. Returns { id }.
// `fx` (a £ / € invoice): the printed amounts and the rate; subTotal / total / collected are then already in USD.
export async function saveInvoice({ lab, invoiceNumber, invoiceType, invoiceDate, subTotal, total, extractedOk, sourceFilename, csmId, collected = 0, settlementDate = null, fx = null }) {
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
      ...(fx ? fxColumns(fx) : {}),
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
    meta: `${sym}${Number(total).toLocaleString("en-IN")}${fxNote(fx)} dated ${invoiceDate}${isRecurringInvoice(invoiceType) ? `, covers to ${coveredUntil(invoiceType, invoiceDate)}` : ""}; due ${dueDate}`,
    csmId,
  }).catch((err) => console.error(err));
  return { id: data.id };
}

// `origAmount` (a £ / € invoice): the amount collected as printed; `manualAmount` is then already in USD.
export async function updateInvoiceCollected(invoiceId, manualAmount, totalOwed, labId, csmId, invoiceNumber, region, settlementDate = null, origAmount = null) {
  const nowIso = new Date().toISOString();
  const { data: updated, error } = await supabase
    .from("invoices")
    .update({ collected_manual: manualAmount, collected_at: nowIso, settlement_date: settlementDate, ...(origAmount != null ? { orig_collected: origAmount } : {}) })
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
export async function updateInvoice(inv, { invoiceNumber, invoiceType, invoiceDate, subTotal, total, settlementDate, collected, fx }, lab, csmId) {
  const dueDate = dueDateFor(invoiceDate, lab.creditDays);
  const { data: updated, error } = await supabase.from("invoices").update({
    invoice_number: invoiceNumber, invoice_type: invoiceType, invoice_date: invoiceDate, due_date: dueDate,
    sub_total: subTotal, total, settlement_date: settlementDate,
    ...(collected != null ? { collected_manual: collected } : {}),
    ...(fx !== undefined && (fx || inv.origCurrency) ? fxColumns(fx) : {}),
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

// A £ / € invoice dated in the future was priced at the latest rate, marked estimated. Once its date has come, this re-prices
// it at that day's ECB rate (amounts from what was printed) and locks it. Called when Collections or a lab's Collections tab
// loads; returns the invoices with the re-priced ones updated. A rate that can't be fetched leaves the invoice as it was.
export async function repriceEstimatedInvoices(invoices, today) {
  const due = invoices.filter((iv) => iv.fxEstimated && iv.origCurrency && iv.invoiceDate && iv.invoiceDate <= today);
  if (!due.length) return invoices;
  const fixed = {};
  for (const iv of due) {
    try {
      const r = await fetchRateOn(iv.origCurrency, "USD", iv.invoiceDate, today);
      if (r.estimated) continue;
      const row = {
        sub_total: convertAt(iv.origSubTotal, r.rate), total: convertAt(iv.origTotal, r.rate),
        collected_manual: convertAt(iv.origCollected || 0, r.rate) || 0, fx_rate: r.rate, fx_date: r.date, fx_estimated: false,
      };
      const { error } = await supabase.from("invoices").update(row).eq("id", iv.id);
      if (error) throw error;
      fixed[iv.id] = { ...iv, subTotal: row.sub_total, total: row.total, collectedManual: row.collected_manual, fxRate: r.rate, fxDate: r.date, fxEstimated: false };
    } catch (err) { console.error(err); }
  }
  return invoices.map((iv) => fixed[iv.id] || iv);
}
