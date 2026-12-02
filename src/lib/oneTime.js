import { todayISO, addDaysISO } from "./dates";

// One-time expansion deals (decision Dec 2 2026): a Manual deal can be a one-time payment (usually a small service). It never
// counts in Expansion MRR / ARR; its value is totalled on its own, by its deal-won date (today when left empty), in any period.
// Lost deals are left out; every other status counts.
export const ONE_TIME_PERIODS = [
  ["all", "All time"], ["week", "This week"], ["lastWeek", "Last week"], ["month", "This month"], ["lastMonth", "Last month"],
  ["90", "Last 90 days"], ["year", "This year (Jan–Dec)"], ["fy", "This financial year (Apr–Mar)"], ["custom", "Custom range…"],
];

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// [from, to] as YYYY-MM-DD, both inclusive; null ends = open.
export function oneTimeRange(kind, customFrom = "", customTo = "", today = todayISO()) {
  const [y, m, d] = today.split("-").map(Number);
  const now = new Date(y, m - 1, d);
  const monday = addDaysISO(today, -((now.getDay() + 6) % 7));
  switch (kind) {
    case "week": return { from: monday, to: today, label: "This week" };
    case "lastWeek": return { from: addDaysISO(monday, -7), to: addDaysISO(monday, -1), label: "Last week" };
    case "month": return { from: iso(new Date(y, m - 1, 1)), to: today, label: "This month" };
    case "lastMonth": return { from: iso(new Date(y, m - 2, 1)), to: iso(new Date(y, m - 1, 0)), label: "Last month" };
    case "90": return { from: addDaysISO(today, -89), to: today, label: "Last 90 days" };
    case "year": return { from: `${y}-01-01`, to: `${y}-12-31`, label: `${y}` };
    case "fy": {
      const start = m >= 4 ? y : y - 1;
      return { from: `${start}-04-01`, to: `${start + 1}-03-31`, label: `FY ${start}–${String(start + 1).slice(2)}` };
    }
    case "custom": return { from: customFrom || null, to: customTo || null, label: customFrom || customTo ? `${customFrom || "…"} – ${customTo || "…"}` : "Custom range" };
    default: return { from: null, to: null, label: "All time" };
  }
}

export const isOneTime = (row) => row.billingType === "One-time";
export const oneTimeDate = (row) => row.startedOn || (row.createdAt ? String(row.createdAt).slice(0, 10) : null);

// One-time deals in the range (not Lost) and their total; `convert(amount, labId)` puts amounts in one currency first.
export function oneTimeIn(rows, range, convert = (a) => a) {
  const list = rows.filter((r) => isOneTime(r) && r.status !== "Lost" && (() => {
    const d = oneTimeDate(r);
    return (!range?.from || (d && d >= range.from)) && (!range?.to || (d && d <= range.to));
  })());
  return { list, count: list.length, total: list.reduce((s, r) => s + convert(r.oneTime || 0, r.labId), 0) };
}
