// Pure collection-status rules (no database) — split out of collections.js on Dec 28 2026 for the Collections report and
// its tests; collections.js re-exports everything here.
import { todayISO } from "./dates";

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

