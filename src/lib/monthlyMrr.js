import { supabase, SUPABASE_CONFIGURED } from "../supabaseClient";
import { todayISO } from "./dates";

// Lab-wise MRR (decision Dec 16 2026, migration 0057, Financial Reports → Lab-wise MRR). One MRR figure per CLIENT (parent
// lab) per calendar month, typed in INR or USD; the other side is converted with the live ECB rate at save time and stored
// with the month (never recalculated). Every change is audited by a database trigger. This NEVER changes labs.mrr — the
// lab's MRR stays what the CSM types on Lab Details (four independent sections, decision Dec 4 2026).
//
// Rules used everywhere on the report:
//  - Totals are summed in INR (the app's reporting currency); USD is shown beside each amount. INR and USD are never added.
//  - A month with no record is MISSING — not 0 and not "no change". A comparison with a missing side is "No data".
//  - A % change is N/A when the base is 0 or missing.
//  - Period-end MRR = the last elapsed month of the period; Average MRR = the average of the months that have a figure,
//    labelled with how many months it covers when fewer than the whole period.

export const YEAR_MODES = [
  { key: "calendar", label: "Calendar Year (Jan–Dec)" },
  { key: "financial", label: "Financial Year (Apr–Mar)" },
];
export const COMPARE_GRANS = ["Monthly", "Quarterly", "Half-Yearly", "Yearly"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export class MrrConflictError extends Error {
  constructor(message = "Someone else changed this month while you were editing. Reload it to see their figure, then try again.") {
    super(message);
    this.name = "MrrConflictError";
  }
}

// ---- months & periods -------------------------------------------------------------------------------------------------

export const monthKey = (y, m) => `${y}-${String(m).padStart(2, "0")}-01`; // m = 1..12
export function shiftMonth(month, by) {
  const y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1 + by;
  return monthKey(y + Math.floor(m / 12), ((m % 12) + 12) % 12 + 1);
}
export const currentMonth = () => `${todayISO().slice(0, 7)}-01`;
export const monthLabel = (month, withYear = false) => `${MONTH_NAMES[Number(month.slice(5, 7)) - 1]}${withYear ? ` ${month.slice(0, 4)}` : ""}`;
export const yearLabel = (year, mode) => (mode === "financial" ? `FY ${year}–${String(year + 1).slice(2)}` : `${year}`);

// The 12 months of a reporting year. Financial year Y = Apr Y … Mar Y+1.
export function yearMonths(year, mode) {
  const first = mode === "financial" ? monthKey(year, 4) : monthKey(year, 1);
  return Array.from({ length: 12 }, (_, i) => shiftMonth(first, i));
}

// The periods of a year for a comparison granularity. Each period: { key, label, months }.
export function periodsOf(year, mode, gran) {
  const ms = yearMonths(year, mode);
  const size = gran === "Quarterly" ? 3 : gran === "Half-Yearly" ? 6 : gran === "Yearly" ? 12 : 1;
  const prefix = gran === "Quarterly" ? "Q" : gran === "Half-Yearly" ? "H" : "";
  const out = [];
  for (let i = 0; i < 12; i += size) {
    const months = ms.slice(i, i + size);
    const label = size === 1 ? monthLabel(months[0], mode === "financial" && i >= 9)
      : size === 12 ? yearLabel(year, mode) : `${prefix}${i / size + 1}`;
    out.push({ key: `${gran}:${months[0]}`, label, months });
  }
  return out;
}
// The same-length period just before, and the same period a year earlier.
export const previousOf = (p) => ({ ...p, months: p.months.map((m) => shiftMonth(m, -p.months.length)) });
export const lastYearOf = (p) => ({ ...p, months: p.months.map((m) => shiftMonth(m, -12)) });

// The latest period that has started (or the first one, for a year still to come).
export function referencePeriod(periods, today = currentMonth()) {
  const started = periods.filter((p) => p.months[0] <= today);
  return started.length ? started[started.length - 1] : periods[0];
}

// ---- figures ----------------------------------------------------------------------------------------------------------

// One client's period: end = the last ELAPSED month's figure (null when that month is missing); avg over the months with a
// figure. `valueOf(month)` → INR or null.
export function periodStats(valueOf, months, today = currentMonth()) {
  const elapsed = months.filter((m) => m <= today);
  const lastMonth = elapsed[elapsed.length - 1] || null;
  const end = lastMonth ? valueOf(lastMonth) : null;
  const vals = elapsed.map(valueOf).filter((v) => v != null);
  const avg = vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : null;
  return { end, avg, monthsWithData: vals.length, monthsElapsed: elapsed.length, monthsInPeriod: months.length, lastMonth };
}

// The change from `base` to `cur`. Missing on either side = no comparison; base 0 = no % (N/A).
export function compareValues(cur, base) {
  if (cur == null || base == null) return { state: "missing", diff: null, pct: null };
  const diff = cur - base;
  const state = Math.abs(diff) < 0.5 ? "same" : diff > 0 ? "up" : "down";
  return { state, diff, pct: base > 0 ? diff / base : null };
}

// Tally for the cards over the clients that have BOTH sides. `pairs` = [{ cur, base }].
export function summarizeChanges(pairs) {
  const comparable = pairs.filter((p) => p.cur != null && p.base != null);
  const n = comparable.length;
  const count = (s) => comparable.filter((p) => compareValues(p.cur, p.base).state === s).length;
  const up = count("up"), down = count("down"), same = count("same");
  const curSum = comparable.reduce((s, p) => s + p.cur, 0), baseSum = comparable.reduce((s, p) => s + p.base, 0);
  const net = curSum - baseSum;
  return {
    total: pairs.length, comparable: n, missing: pairs.length - n,
    up, down, same,
    upPct: n ? up / n : null, downPct: n ? down / n : null, samePct: n ? same / n : null,
    net, netPct: baseSum > 0 ? net / baseSum : null, baseSum, curSum,
  };
}

// Converts what was typed with the rate. INR typed → USD = INR ÷ rate; USD typed → INR = USD × rate. Both to 2 decimals.
const round2 = (v) => Math.round(v * 100) / 100;
export function convertAmount(amount, currency, rate) {
  const a = round2(Number(amount));
  if (!Number.isFinite(a) || a < 0 || !(rate > 0)) return null;
  return currency === "USD"
    ? { inr: round2(a * rate), usd: a, direction: "USD_TO_INR" }
    : { inr: a, usd: round2(a / rate), direction: "INR_TO_USD" };
}

// ---- data -------------------------------------------------------------------------------------------------------------

function mapRecord(r) {
  return {
    id: r.id, labId: r.lab_id, month: r.month, inputAmount: Number(r.input_amount), inputCurrency: r.input_currency,
    inr: Number(r.mrr_inr), usd: Number(r.mrr_usd), fxRate: Number(r.fx_rate), fxDirection: r.fx_direction, fxDate: r.fx_date,
    fxSource: r.fx_source, status: r.status, reason: r.change_reason, version: r.version,
    createdBy: r.created_by, createdAt: r.created_at, updatedBy: r.updated_by, updatedAt: r.updated_at,
  };
}

// Demo mode (no database) keeps saves in memory until reload; it starts empty.
const demo = { rows: new Map(), audit: [], seq: 0 };

// Every record from `fromMonth` to `toMonth` (inclusive) the signed-in person can see (RLS), as a Map "labId|month" → record.
export async function fetchMonthlyMrr(fromMonth, toMonth) {
  const out = new Map();
  if (!SUPABASE_CONFIGURED) {
    demo.rows.forEach((r) => { if (r.month >= fromMonth && r.month <= toMonth) out.set(`${r.labId}|${r.month}`, { ...r }); });
    return out;
  }
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("lab_monthly_mrr").select("*")
      .gte("month", fromMonth).lte("month", toMonth).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(error.code === "42P01" || error.code === "PGRST205" || /could not find the table/i.test(error.message)
      ? "The Lab-wise MRR table isn't set up yet — migration 0057 needs to be run." : error.message);
    data.forEach((r) => { const m = mapRecord(r); out.set(`${m.labId}|${m.month}`, m); });
    if (data.length < PAGE) break;
  }
  return out;
}

// Saves one month. `record` = what was loaded (null for a new month); its version guards against overwriting someone
// else's change (MrrConflictError). `fx` = { rate, date, live } from getUsdInrInfo().
export async function saveMonthlyMrr({ labId, month, record, currency, amount, fx, reason, by }) {
  const conv = convertAmount(amount, currency, fx.rate);
  if (!conv) throw new Error("Enter an amount of 0 or more.");
  const fields = {
    input_amount: currency === "USD" ? conv.usd : conv.inr, input_currency: currency,
    mrr_inr: conv.inr, mrr_usd: conv.usd, fx_rate: Math.round(fx.rate * 10000) / 10000, fx_direction: conv.direction,
    fx_date: fx.date || todayISO(),
    fx_source: fx.live ? `ECB (Frankfurter) ${fx.date}` : "App fallback rate (ECB not reachable)",
    status: "recorded", change_reason: (reason || "").trim() || null,
  };
  if (!SUPABASE_CONFIGURED) return demoSave({ labId, month, record, fields, by });
  if (record) {
    const { data, error } = await supabase.from("lab_monthly_mrr").update({ ...fields, version: record.version + 1 })
      .eq("id", record.id).eq("version", record.version).select().maybeSingle();
    if (error) throw /MRR_VERSION_CONFLICT/.test(error.message) ? new MrrConflictError() : new Error(error.message);
    if (!data) throw new MrrConflictError();
    return mapRecord(data);
  }
  const { data, error } = await supabase.from("lab_monthly_mrr").insert({ lab_id: labId, month, ...fields }).select().single();
  if (error) throw error.code === "23505" ? new MrrConflictError("Someone else saved this month first. Reload it to see their figure.") : new Error(error.message);
  return mapRecord(data);
}

function demoSave({ labId, month, record, fields, by }) {
  const key = `${labId}|${month}`;
  const prev = demo.rows.get(key);
  if ((prev?.version || 0) !== (record?.version || 0)) throw new MrrConflictError();
  const now = new Date().toISOString();
  demo.seq += 1;
  const row = mapRecord({ id: prev?.id || `demo-mrr-${demo.seq}`, lab_id: labId, month, ...fields, version: (prev?.version || 0) + 1,
    created_by: prev?.createdBy || by, created_at: prev?.createdAt || now, updated_by: by, updated_at: now });
  demo.rows.set(key, row);
  demo.audit.unshift({ id: `demo-audit-${demo.seq}`, labId, month, action: prev ? "update" : "insert", prevInr: prev?.inr ?? null,
    prevUsd: prev?.usd ?? null, newInr: row.inr, newUsd: row.usd, inputAmount: row.inputAmount, inputCurrency: row.inputCurrency,
    fxRate: row.fxRate, fxDirection: row.fxDirection, fxDate: row.fxDate, fxSource: row.fxSource, status: row.status,
    reason: row.reason, version: row.version, changedBy: by, changedAt: now });
  return { ...row };
}

function mapAudit(a) {
  const num = (v) => (v == null ? null : Number(v));
  return {
    id: a.id, labId: a.lab_id, month: a.month, action: a.action, prevInr: num(a.prev_inr), prevUsd: num(a.prev_usd),
    newInr: num(a.new_inr), newUsd: num(a.new_usd), inputAmount: num(a.input_amount), inputCurrency: a.input_currency,
    fxRate: num(a.fx_rate), fxDirection: a.fx_direction, fxDate: a.fx_date, fxSource: a.fx_source, status: a.status,
    reason: a.reason, version: a.version, changedBy: a.changed_by, changedAt: a.changed_at,
  };
}

// Audit rows (newest first) for one lab-month, or for every lab in a month range (export). RLS decides what's visible.
export async function fetchMrrAudit({ labId, month, fromMonth, toMonth } = {}) {
  if (!SUPABASE_CONFIGURED) {
    return demo.audit.filter((a) => (!labId || a.labId === labId) && (!month || a.month === month)
      && (!fromMonth || a.month >= fromMonth) && (!toMonth || a.month <= toMonth)).map((a) => ({ ...a }));
  }
  const out = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    let q = supabase.from("lab_monthly_mrr_audit").select("*");
    if (labId) q = q.eq("lab_id", labId);
    if (month) q = q.eq("month", month);
    if (fromMonth) q = q.gte("month", fromMonth);
    if (toMonth) q = q.lte("month", toMonth);
    const { data, error } = await q.order("changed_at", { ascending: false }).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...data.map(mapAudit));
    if (data.length < PAGE) break;
  }
  return out;
}
