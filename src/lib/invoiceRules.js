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
  // Multi-year and custom periods (decision Dec 31 2026). A custom one is stored as "Months:<n>" (e.g. "Months:18").
  { value: "Years2", label: "2 years (24 months)", months: 24 },
  { value: "Years3", label: "3 years (36 months)", months: 36 },
  { value: "Years4", label: "4 years (48 months)", months: 48 },
  { value: "Years5", label: "5 years (60 months)", months: 60 },
  { value: "Custom", label: "Custom (years + months)…", months: null },
  { value: "ProRata", label: "Pro-Rata (one-off top-up)", months: null },
];
export const MAX_CUSTOM_MONTHS = 71; // 5 years 11 months
export const customType = (months) => `Months:${months}`;
// The months of a "Months:<n>" type, else null.
export function customMonthsOf(type) {
  const m = /^Months:(\d{1,3})$/.exec(type || "");
  return m ? Number(m[1]) : null;
}
// "1 yr 6 mo", "2 yrs", "8 mo".
export function monthsWords(n) {
  if (!n) return "";
  const y = Math.floor(n / 12), m = n % 12;
  return [y ? `${y} yr${y === 1 ? "" : "s"}` : "", m ? `${m} mo` : ""].filter(Boolean).join(" ");
}
export function invoiceMonths(type) {
  return customMonthsOf(type) ?? INVOICE_TYPES.find((t) => t.value === type)?.months ?? null;
}
export function isRecurringInvoice(type) {
  return invoiceMonths(type) != null;
}
export function invoiceTypeLabel(type) {
  const custom = customMonthsOf(type);
  if (custom) return `${monthsWords(custom)} (custom)`;
  return { Monthly: "Monthly", Quarterly: "Quarterly", HalfYearly: "Half-yearly", Annual: "Annual", Years2: "2 years", Years3: "3 years", Years4: "4 years", Years5: "5 years", ProRata: "Pro-Rata" }[type] || type;
}

// ---- the lab's Payment Cycle (Lab Details) ----
// Text on the lab (no list in the database). Custom cycles are stored as "<n> Months" (e.g. "18 Months").
export const PAYMENT_CYCLES = ["Monthly", "Quarterly", "Half Yearly", "Annual", "2 Years", "3 Years", "4 Years", "5 Years"];
const CYCLE_MONTHS = { Monthly: 1, Quarterly: 3, "Half Yearly": 6, Annual: 12, "2 Years": 24, "3 Years": 36, "4 Years": 48, "5 Years": 60 };
export const customCycle = (months) => `${months} Months`;
export function cycleMonths(cycle) {
  if (CYCLE_MONTHS[cycle]) return CYCLE_MONTHS[cycle];
  const m = /^(\d{1,3}) Months$/.exec(cycle || "");
  return m ? Number(m[1]) : null;
}
export const isCustomCycle = (cycle) => !!cycle && !CYCLE_MONTHS[cycle] && cycleMonths(cycle) != null;
export function cycleLabel(cycle) {
  return isCustomCycle(cycle) ? monthsWords(cycleMonths(cycle)) : cycle || "—";
}

// ---- invoices in another currency (decision Dec 31 2026) ----
// A ROW lab bills in USD, but some invoices are printed in £ or €. The amounts are typed as printed and converted to USD at
// the ECB rate of the invoice date (lib/fx.js fetchRateOn), then locked: the invoice keeps both. A future-dated invoice
// gets the latest rate, marked estimated, until its date arrives.
export const INVOICE_CURRENCIES = [
  { code: "USD", symbol: "$", label: "USD ($)" },
  { code: "GBP", symbol: "£", label: "GBP (£)" },
  { code: "EUR", symbol: "€", label: "EUR (€)" },
];
export const currencySymbol = (code) => INVOICE_CURRENCIES.find((c) => c.code === code)?.symbol || "$";
export const convertAt = (amount, rate) => (amount == null || amount === "" || !rate ? null : Math.round(Number(amount) * rate * 100) / 100);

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
  const named = { Monthly: "Monthly", Quarterly: "Quarterly", "Half Yearly": "HalfYearly", Annual: "Annual", "2 Years": "Years2", "3 Years": "Years3", "4 Years": "Years4", "5 Years": "Years5" }[paymentCycle];
  if (named) return named;
  const m = cycleMonths(paymentCycle);
  return m ? customType(m) : "Monthly";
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

