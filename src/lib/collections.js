import { supabase } from "../supabaseClient";
import { logActivity } from "./activity";
import { dueDateFor, todayISO } from "./dates";
import { isInvoiceOpen, invoiceBalance, invoiceLastPayment } from "./invoices";

// Collections tracker — manual, no Zoho Books dependency. Each item has one number that
// matters: how much has actually been collected so far (`collected_manual`), which a CSM can
// bump up any time more money comes in (handles partial/installment payments naturally). There
// is deliberately no second "what the accounting system says" figure to reconcile against
// anymore, so there's no Matched/Conflict step either — status is just derived from the two
// numbers you already have (amount owed vs. collected so far).
//
// The underlying `collections_items` table still has its old `status` CHECK constraint
// (Pending/Matched/Conflict/Resolved) from when this simulated a Zoho sync — rather than run a
// migration to loosen it under time pressure, we just stop writing 'Matched'/'Conflict' and
// reuse 'Pending' (still outstanding) and 'Resolved' (fully collected) going forward. The UI
// never shows those raw words — it always computes and displays Pending / Partially Collected /
// Collected from the actual amounts, so the repurposed enum value is invisible to anyone using
// the app. `collected_zoho` and `resolution_comment` are left alone (unused for new rows).
export async function fetchAllCollectionsItems() {
  const { data, error } = await supabase
    .from("collections_items")
    .select("id,lab_id,module_key,param_name,label,amount,is_trial,added_date,collected_manual,collected_at,csm_id,created_at")
    .order("created_at", { ascending: false });
  if (error) throw error;
  return (data || []).map((r) => ({
    id: r.id,
    labId: r.lab_id,
    moduleKey: r.module_key,
    paramName: r.param_name,
    label: r.label,
    amount: Number(r.amount) || 0,
    isTrial: r.is_trial,
    addedDate: r.added_date,
    collectedManual: r.collected_manual != null ? Number(r.collected_manual) : 0,
    collectedAt: r.collected_at,
    csmId: r.csm_id,
  }));
}

export async function addCollectionsItem({ labId, moduleKey, paramName, label, amount, isTrial, csmId }) {
  const { error } = await supabase.from("collections_items").insert({
    lab_id: labId,
    module_key: moduleKey,
    param_name: paramName || null,
    label,
    amount: isTrial ? 0 : amount,
    is_trial: isTrial,
    status: isTrial ? "Resolved" : "Pending",
    collected_manual: isTrial ? 0 : 0,
    collected_at: isTrial ? new Date().toISOString() : null,
    resolution_comment: isTrial ? "Trial/free — nothing to collect." : null,
    csm_id: csmId || null,
  });
  if (error) throw error;
}

// Item-level helpers — the single source of truth for "is this settled" everywhere in the app
// (Collections list, Dashboard aging, per-lab tab), replacing the old string-status checks.
export function itemBalance(item) {
  if (item.isTrial) return 0;
  return Math.max(0, (item.amount || 0) - (item.collectedManual || 0));
}
export function isItemOpen(item) {
  return itemBalance(item) > 0;
}
export function itemStatusLabel(item) {
  if (item.isTrial) return "Trial/Free";
  if (!item.collectedManual) return "Pending";
  return itemBalance(item) > 0 ? "Partially Collected" : "Collected";
}

// Updates how much has been collected so far for one item — callable repeatedly as more money
// comes in (not a one-time action). `manualAmount` is the new running total, not a delta.
export async function updateItemCollected(itemId, manualAmount, owedAmount, labId, csmId, label, region) {
  const nowIso = new Date().toISOString();
  const fullyCollected = manualAmount >= owedAmount;
  const { data: updated, error } = await supabase
    .from("collections_items")
    .update({ collected_manual: manualAmount, collected_at: nowIso, status: fullyCollected ? "Resolved" : "Pending" })
    .eq("id", itemId)
    .select("id");
  if (error) throw error;
  // An RLS-filtered UPDATE affects zero rows without an error — surface that instead of looking saved.
  if (!updated || updated.length === 0) {
    throw new Error("The payment wasn't saved — this item couldn't be updated (you may not have access to this lab). Nothing changed.");
  }
  logActivity(labId, {
    kind: "Collections Update",
    title: fullyCollected ? "Marked fully collected" : "Payment logged",
    meta: `${region === "ROW" ? "$" : "₹"}${Number(manualAmount).toLocaleString("en-IN")} collected so far${label ? ` for ${label}` : ""}`,
    csmId,
  }).catch((err) => console.error(err));
  return fullyCollected ? "Collected" : "Partially Collected";
}

// "Add charges" on a trial/free item — sets the real monthly amount and flips it into normal owed/collected
// tracking (starts at 0 collected). MRR is NOT touched: it moves with invoices (Pro-Rata adds, Monthly sets).
export async function convertItemToChargeable(itemId, amount, labId, csmId, label, region) {
  const { error } = await supabase
    .from("collections_items")
    .update({ is_trial: false, amount, status: "Pending", collected_manual: 0, collected_at: null, resolution_comment: null })
    .eq("id", itemId);
  if (error) throw error;
  logActivity(labId, {
    kind: "Collections Update",
    title: "Charges added (trial → priced)",
    meta: `${label || "Item"} now billed at ${region === "ROW" ? "$" : "₹"}${Number(amount).toLocaleString("en-IN")}/mo`,
    csmId,
  }).catch((err) => console.error(err));
}

// ---- Payment reminders (decision Dec 14 2026) ----
// "Log Reminder" records that a CSM chased a lab for payment — nothing is sent to the lab. Each one is a Lab History
// entry (kind "Collections Reminder", also in the Account inbox) carrying how it was sent, a note, an optional promised
// payment date and what was outstanding then, in `details`. csmId = who logged it. Reminders logged before this have
// no details and show without a channel.
export const REMINDER_CHANNELS = ["Call", "Email", "WhatsApp", "Meeting", "Other"];
export const REMINDER_KIND = "Collections Reminder";

const fmtShort = (iso) => new Date(iso + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short" });

export function reminderMeta({ channel, note, promisedDate, outstandingText }) {
  return [
    `Payment reminder via ${channel}`,
    outstandingText ? `${outstandingText} outstanding` : null,
    promisedDate ? `promised by ${fmtShort(promisedDate)}` : null,
  ].filter(Boolean).join(" · ") + (note ? ` — ${note}` : "");
}

export async function logCollectionsReminder(labId, csmId, { channel, note, promisedDate, outstanding, outstandingText }) {
  await logActivity(labId, {
    kind: REMINDER_KIND,
    title: "Reminder sent",
    meta: reminderMeta({ channel, note, promisedDate, outstandingText }),
    csmId,
    details: { channel, note, promisedDate: promisedDate || null, outstanding: outstanding ?? null },
  });
}

// The latest reminder per lab, for the Collections table's Last Reminder column. RLS scopes it to labs you can see.
export async function fetchLatestReminders() {
  const { data, error } = await supabase
    .from("activity_log")
    .select("lab_id,meta,details,csm_id,created_at")
    .eq("kind", REMINDER_KIND)
    .order("created_at", { ascending: false });
  if (error) throw error;
  const latest = {};
  (data || []).forEach((r) => {
    if (latest[r.lab_id]) return;
    latest[r.lab_id] = { at: r.created_at, channel: r.details?.channel || null, note: r.details?.note || null, promisedDate: r.details?.promisedDate || null, csmId: r.csm_id, meta: r.meta || "" };
  });
  return latest;
}

// Due dates of a lab's open items / invoices, oldest first (an item is due added date + credit days − 1, like invoices).
export function openDueDates(items, invoices, creditDays) {
  return [
    ...items.filter(isItemOpen).map((i) => (creditDays != null ? dueDateFor(i.addedDate, creditDays) : i.addedDate)),
    ...invoices.filter((iv) => iv.dueDate && isInvoiceOpen(iv)).map((iv) => iv.dueDate),
  ].filter(Boolean).sort();
}
// Oldest due date among a lab's open items / invoices — a reminder older than this was sent before the money fell due.
export function oldestOpenDue(items, invoices, creditDays) {
  return openDueDates(items, invoices, creditDays)[0] || null;
}

export function daysSince(dateStr) {
  const then = new Date(dateStr + "T00:00:00");
  const now = new Date();
  return Math.max(0, Math.floor((now - then) / (1000 * 60 * 60 * 24)));
}

// ---- Collection status (decision Dec 14 2026) ----
// From the lab's OLDEST unpaid amount (invoice or item) and its due date — the last day to pay:
// Paid up (nothing outstanding) · Upcoming (due date still ahead) · Due today · Overdue (1–29 days past) · Critical (30+).
// Replaced the old days-late-only buckets (Current / Due Soon / Overdue / Critical), where an unpaid invoice due today read
// "Current" like a paid-up lab and "Due Soon" meant 15–29 days LATE.
export const COLLECTION_STATUSES = ["Paid up", "Upcoming", "Due today", "Overdue", "Critical"];
export const CRITICAL_DAYS = 30;
export const AGING_COLORS = {
  "Paid up": "var(--ok)", Upcoming: "var(--accent)", "Due today": "var(--coll-today)", Overdue: "var(--coll-overdue)", Critical: "var(--bad)",
};
const dayNumber = (iso) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };
// Whole days past the due date: 0 on the due date, negative while it's still ahead.
export function daysPastDue(dueISO) {
  return dayNumber(todayISO()) - dayNumber(dueISO);
}
export function collectionStatusFor(openCount, oldestDue) {
  if (!openCount) return "Paid up";
  if (!oldestDue) return "Upcoming";
  const late = daysPastDue(oldestDue);
  if (late < 0) return "Upcoming";
  if (late === 0) return "Due today";
  return late >= CRITICAL_DAYS ? "Critical" : "Overdue";
}
const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
// "Due in 5 days" / "Due today" / "12 days overdue" / "—".
export function dueText(status, oldestDue) {
  if (status === "Paid up" || !oldestDue) return status === "Upcoming" ? "Not due yet" : "—";
  const late = daysPastDue(oldestDue);
  if (late < 0) return `Due in ${plural(-late, "day")}`;
  if (late === 0) return "Due today";
  return `${plural(late, "day")} overdue`;
}
export const isLateStatus = (status) => status === "Overdue" || status === "Critical";

// Per-lab rollup used by the Collections list, a lab's Collections tab and the Dashboard's Collections Aging chart:
// open invoices + open items, what's outstanding (lab's own currency — callers convert to INR before summing across
// labs), the oldest unpaid due date and the status from it, whether anything falls due in the next 7 days, last payment.
export function labDueSummary(items, invoices, creditDays) {
  const openItems = items.filter(isItemOpen);
  const openInvoices = invoices.filter(isInvoiceOpen);
  const outstanding = openItems.reduce((s, i) => s + itemBalance(i), 0) + openInvoices.reduce((s, iv) => s + invoiceBalance(iv), 0);
  const openCount = openItems.length + openInvoices.length;
  const dues = openDueDates(items, invoices, creditDays);
  const oldestDue = openCount ? dues[0] || null : null;
  const status = collectionStatusFor(openCount, oldestDue);
  const daysLate = oldestDue ? daysPastDue(oldestDue) : null;
  const dueThisWeek = dues.some((d) => { const ahead = -daysPastDue(d); return ahead >= 0 && ahead <= 6; });
  const lastPayment = [
    ...items.filter((i) => i.collectedAt).map((i) => i.collectedAt),
    ...invoices.map(invoiceLastPayment),
  ].filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;
  return { outstanding, openCount, oldestDue, status, daysLate, dueThisWeek, lastPayment };
}

// Edits a Collections item's description and (for a priced item) the amount owed. Status follows the
// amounts, same as everywhere else. MRR is not touched.
export async function updateCollectionsItem(item, { label, amount }, labId, csmId, region) {
  const patch = { label };
  if (!item.isTrial) {
    patch.amount = amount;
    patch.status = (item.collectedManual || 0) >= amount ? "Resolved" : "Pending";
  }
  const { data: updated, error } = await supabase.from("collections_items").update(patch).eq("id", item.id).select("id");
  if (error) throw error;
  if (!updated || !updated.length) throw new Error("The item wasn't updated — you may not have access to this lab.");
  const sym = region === "ROW" ? "$" : "₹";
  logActivity(labId, {
    kind: "Collections Update",
    title: "Collections item edited",
    meta: `${label}${item.isTrial ? " (trial)" : ` — owed ${sym}${Number(amount).toLocaleString("en-IN")}`}`,
    csmId,
  }).catch((err) => console.error(err));
}

export async function deleteCollectionsItem(item, labId, csmId) {
  const { data: deleted, error } = await supabase.from("collections_items").delete().eq("id", item.id).select("id");
  if (error) throw error;
  if (!deleted || !deleted.length) throw new Error("The item wasn't deleted — you may not have access to this lab.");
  logActivity(labId, {
    kind: "Collections Update",
    title: "Collections item deleted",
    meta: `${item.label}${item.collectedManual ? ` (had ${item.collectedManual} collected)` : ""}`,
    csmId,
  }).catch((err) => console.error(err));
}
