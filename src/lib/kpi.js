import { supabase } from "../supabaseClient";
import { toINR } from "./format";
import { todayISO, toLocalISODate } from "./dates";
import { isRecurring, isTaskOverdue } from "./tasks";
import { pocMonthStatus } from "./labContacts";
import { monthsIn } from "./periods";
import { COVERAGE_SKIPPED_STATUSES as FEEDBACK_SKIPPED } from "../../supabase/functions/_shared/feedbackCoverage.js";

// KPI Management (decision Nov 2 2026). Seven KPIs (Feedback added Dec 28 2026), each a % for a period:
//   Adoption / Expansion — average Adoption / Expansion pipeline score of the clients at the period's end.
//   POC Check-in — Proactive check-ins done ÷ owed, from each POC's monthly minimum (done capped per POC, per month).
//   Retention — 1 − (MRR Churned + Contraction in the period) ÷ MRR at the period's start.
//   Collection — of invoices due in the period so far (plus later ones in the period already fully collected): collected ÷ invoice total, in INR.
//   Task Closure — one-off tasks: Done ÷ (Done + past due), by due date, or by closing date if no due date. Recurring and
//   open tasks with no due date = left out.
//   Feedback (Dec 28 2026, migration 0060) — monthly feedback ratings recorded ÷ owed: every live client owes one 1–5 rating a
//   calendar month (the Feedback & NPS cadence), counted from the month the client was added; NPS isn't counted here.
// Churned / Transferred labs (out of the CS book) are left out of every KPI except Retention (their churn is the loss it
// measures) and Collection (their unpaid invoices are still owed) — decision Dec 28 2026.
// Points = min(actual ÷ target, 100%) × weight. KPI score = points earned ÷ weights counted × 100; a KPI with nothing to
// measure in the period (e.g. no invoices due) is left out rather than scored 0.
export const KPI_DEFS = [
  { key: "adoption", label: "Adoption", icon: "📈", weight: 30, target: 75, info: "Average Adoption pipeline score of the clients at the end of the period." },
  { key: "poc", label: "POC Check-in", icon: "🤝", weight: 10, target: 90, info: "Proactive check-ins done ÷ owed, from each POC's Minimum Proactive Check-ins per Month. Extra check-ins with one POC don't cover a miss on another." },
  { key: "retention", label: "Retention", icon: "🛡️", weight: 20, target: 100, info: "1 − (MRR Churned + MRR Contraction in the period) ÷ MRR at the start of the period." },
  { key: "expansion", label: "Expansion", icon: "🔁", weight: 15, target: 70, info: "Average Expansion pipeline score of the clients at the end of the period." },
  { key: "collection", label: "Collection", icon: "💰", weight: 15, target: 95, info: "Invoices due in the period so far, plus any due later in the period that are already fully collected: amount collected ÷ invoice total, in INR." },
  { key: "tasks", label: "Task Closure", icon: "✅", weight: 10, target: 90, info: "One-off tasks: Done ÷ (Done + past due). A task with a due date belongs to the period it's due in: closed early counts straight away, open counts once its due date has passed. A task with no due date counts in the period it was closed, and not while it's open. Recurring tasks are left out." },
  // Starts at weight 0 (no one's score moves) until a Lead gives it a weight in Targets & weights.
  { key: "feedback", label: "Feedback", icon: "⭐", weight: 0, target: 90, info: "Monthly feedback recorded ÷ owed: every live client owes one feedback rating (1–5) each calendar month, from the month it was added. A response with a rating counts for its month; NPS isn't counted here. Churned, Transferred and Inactive clients are left out." },
];

// ---- settings (migration 0044) ----
export function defaultKpiSettings() {
  return {
    weights: Object.fromEntries(KPI_DEFS.map((k) => [k.key, k.weight])),
    targets: Object.fromEntries(KPI_DEFS.map((k) => [k.key, k.target])),
    csmTargets: {}, // profile id -> { kpi key: target }
  };
}

export async function fetchKpiSettings() {
  const out = defaultKpiSettings();
  const [a, b] = await Promise.all([
    supabase.from("kpi_settings").select("kpi_key,weight,target"),
    supabase.from("kpi_csm_targets").select("csm_id,kpi_key,target"),
  ]);
  // Before migration 0044 is run the tables don't exist — the defaults still work.
  if (a.error || b.error) return out;
  (a.data || []).forEach((r) => { out.weights[r.kpi_key] = Number(r.weight); out.targets[r.kpi_key] = Number(r.target); });
  (b.data || []).forEach((r) => { (out.csmTargets[r.csm_id] = out.csmTargets[r.csm_id] || {})[r.kpi_key] = Number(r.target); });
  return out;
}

export async function saveKpiSettings(settings) {
  const rows = KPI_DEFS.map((k) => ({ kpi_key: k.key, weight: settings.weights[k.key], target: settings.targets[k.key] }));
  const { error } = await supabase.from("kpi_settings").upsert(rows, { onConflict: "kpi_key" });
  if (error) throw error;
  const { error: delErr } = await supabase.from("kpi_csm_targets").delete().not("csm_id", "is", null);
  if (delErr) throw delErr;
  const overrides = Object.entries(settings.csmTargets).flatMap(([csmId, t]) =>
    Object.entries(t).map(([kpiKey, target]) => ({ csm_id: csmId, kpi_key: kpiKey, target })));
  if (overrides.length) {
    const { error: insErr } = await supabase.from("kpi_csm_targets").insert(overrides);
    if (insErr) throw insErr;
  }
}

export function targetFor(settings, key, csmId) {
  return settings.csmTargets[csmId]?.[key] ?? settings.targets[key];
}

// ---- the six numbers ----
function openingMrr(lab, snapsByLab, period) {
  const snaps = snapsByLab[lab.id] || []; // oldest first
  const start = new Date(period.start + "T00:00:00").getTime();
  const end = new Date(period.end + "T23:59:59").getTime();
  const at = (s) => new Date(s.loggedAt).getTime();
  const before = snaps.filter((s) => at(s) < start);
  if (before.length) return before[before.length - 1].mrr;
  const during = snaps.find((s) => at(s) <= end);
  if (during) return during.mrr;
  return snaps.length ? 0 : lab.mrr || 0; // no MRR history at all: its MRR today
}

// Counted MRR of `labs` at the start of `period` (Consolidated = the parent's own; Per-Branch = the children's), in INR.
export function openingMrrINR(labs, data, period) {
  const inSet = new Set(labs.map((l) => l.id));
  return labs.reduce((sum, lab) => {
    const kids = data.allLabs.filter((c) => c.type === "Child" && c.parent === lab.id);
    if (lab.type === "Child" && inSet.has(lab.parent)) {
      const par = labs.find((l) => l.id === lab.parent);
      if (par.billingMode === "Consolidated") return sum;
    } else if (kids.length && lab.billingMode !== "Consolidated") return sum;
    return sum + toINR(openingMrr(lab, data.snapsByLab, period), lab.region);
  }, 0);
}

// `labs` = the labs measured. `tasks` = the tasks measured (by owner for a CSM, by lab for one client).
// `scores` = { adoption, expansion } already averaged for this period by the caller. Each KPI: { value, note } (value null = nothing to measure).
// `liveLabs` = the same labs without the churned / transferred ones (POC Check-in); `clients` = the live clients' top labs
// (Feedback). Both default to `labs` / none so older callers keep working.
export function computeKpis({ labs, liveLabs = labs, clients = [], tasks, scores, period, data }) {
  const today = todayISO();
  const ids = new Set(labs.map((l) => l.id));
  const liveIds = new Set(liveLabs.map((l) => l.id));
  const byId = Object.fromEntries(labs.map((l) => [l.id, l]));

  let owed = 0, done = 0;
  const months = monthsIn(period);
  data.contacts.filter((c) => c.minProactive > 0 && liveIds.has(c.labId)).forEach((c) => {
    months.forEach((ym) => {
      if (c.createdAt && c.createdAt.slice(0, 7) > ym) return;
      const st = pocMonthStatus(c, data.visitsByLab[c.labId], ym);
      owed += st.required; done += Math.min(st.done, st.required);
    });
  });

  const open = openingMrrINR(labs, data, period);
  const lostRows = data.churn.filter((c) => ids.has(c.labId) && c.churnMonth >= period.start && c.churnMonth <= period.end);
  const lost = lostRows.reduce((s, c) => s + toINR(c.mrrLost, byId[c.labId].region), 0);

  const lastDay = period.end < today ? period.end : today;
  // Invoices due in the period so far, plus any due later in the period that are already fully collected —
  // a payment made early counts straight away (like a task closed early), not only once its due date arrives.
  const invoices = data.invoices.filter((i) => ids.has(i.labId) && i.dueDate && i.dueDate >= period.start && i.dueDate <= period.end
    && (i.dueDate <= lastDay || (i.total > 0 && i.collectedManual >= i.total)));
  // Due later in the period and not fully collected yet: not counted (shown as "coming up" in the KPI's invoice list).
  const upcoming = data.invoices.filter((i) => ids.has(i.labId) && i.dueDate && i.dueDate > lastDay && i.dueDate <= period.end && !invoices.includes(i));
  const billed = invoices.reduce((s, i) => s + toINR(i.total, byId[i.labId].region), 0);
  const collected = invoices.reduce((s, i) => s + toINR(Math.min(i.collectedManual, i.total), byId[i.labId].region), 0);

  const isDone = (t) => t.status === "Done" || t.done;
  // With a due date: done counts straight away, even if closed early; open counts only once it's missed, i.e. Overdue
// (after its due date, or today after its due time).
  // No due date (decision Nov 4 2026): counts in the period it was closed. While open it can't be missed, so it's left out.
  const inPeriod = (d) => d >= period.start && d <= period.end;
  const due = tasks.filter((t) => {
    if (isRecurring(t)) return false;
    if (t.due) return inPeriod(t.due) && (isDone(t) || isTaskOverdue(t));
    return isDone(t) && !!t.completedAt && inPeriod(toLocalISODate(new Date(t.completedAt)));
  });
  const closed = due.filter(isDone).length;

  // Feedback: one rating owed per live client per month of the period (months not reached yet are left out by monthsIn).
  // A child lab's response counts for its parent (the Feedback & NPS rule).
  const parentOf = Object.fromEntries((data.allLabs || []).filter((l) => l.type === "Child" && l.parent).map((l) => [l.id, l.parent]));
  const ratedMonths = new Set((data.feedback || []).filter((f) => f.rating != null && f.date).map((f) => `${parentOf[f.labId] || f.labId}|${f.date.slice(0, 7)}`));
  let fbOwed = 0, fbDone = 0;
  clients.filter((c) => !FEEDBACK_SKIPPED.includes(c.status)).forEach((c) => {
    months.forEach((ym) => {
      if (c.createdAt && c.createdAt.slice(0, 7) > ym) return;
      fbOwed += 1;
      if (ratedMonths.has(`${c.id}|${ym}`)) fbDone += 1;
    });
  });

  return {
    adoption: { value: scores.adoption, note: `${scores.clients} client${scores.clients === 1 ? "" : "s"}` },
    expansion: { value: scores.expansion, note: `${scores.clients} client${scores.clients === 1 ? "" : "s"}` },
    poc: { value: owed ? (done / owed) * 100 : null, note: owed ? `${done} of ${owed} check-ins` : "No POC minimums set" },
    retention: { value: open > 0 ? Math.max(0, (1 - lost / open) * 100) : null, note: open > 0 ? `${lostRows.length} churn / contraction` : "No MRR at the start", lost },
    collection: { value: billed > 0 ? (collected / billed) * 100 : null, note: billed > 0 ? `${invoices.length} invoice${invoices.length === 1 ? "" : "s"} due` : "No invoices due", billed, collected, invoices, upcoming },
    tasks: { value: due.length ? (closed / due.length) * 100 : null, note: due.length ? `${closed} of ${due.length} tasks` : "No tasks to count" },
    feedback: { value: fbOwed ? (fbDone / fbOwed) * 100 : null, note: fbOwed ? `${fbDone} of ${fbOwed} monthly feedback` : "No feedback owed" },
  };
}

// Points for each KPI and the total. `targetOf(key)` gives the target that applies.
export function scoreKpis(kpis, weights, targetOf) {
  let earned = 0, counted = 0;
  const points = {};
  KPI_DEFS.forEach(({ key }) => {
    const v = kpis[key]?.value, w = Number(weights[key]) || 0, t = Number(targetOf(key)) || 0;
    if (v == null) { points[key] = null; return; }
    const p = (t > 0 ? Math.min(v / t, 1) : 1) * w;
    points[key] = p; earned += p; counted += w;
  });
  return { points, total: counted ? (earned / counted) * 100 : null };
}
