// Pure invoice rules (no database) — split out of invoices.js on Dec 28 2026 so the Collections report logic and its
// tests can use them; invoices.js re-exports everything here.
import { addDaysISO } from "./dates";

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

