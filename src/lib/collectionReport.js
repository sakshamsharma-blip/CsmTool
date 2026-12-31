// Collections report (decision Dec 28 2026): the Lab-wise View, CSM-wise Summary and Aging Analysis tabs on Collections.
// Everything is read from the invoices CSMs enter on each lab's Collections tab — nothing new is stored, and nothing here
// touches MRR (four independent sections). Pure functions only (no database), so the rules can be tested on their own.
//
// Rules:
//  - One row per CLIENT (parent lab); its child labs' invoices count in the parent's row. Amounts → INR before adding.
//  - A month's cell = the invoices dated in that month. Paid = fully collected; Part = some collected, some still due;
//    otherwise its status comes from the due date, as everywhere in Collections (Upcoming / Due today / Overdue / Critical).
//  - Covered = no invoice that month, but an earlier Quarterly / Half-Yearly / Annual invoice pays for it: the months after
//    the invoice's own month, before the month the next one is due (a Jan Quarterly covers Feb and Mar; Apr needs the next).
//    A Monthly invoice covers only its own month, so a missing month is "to be raised".
//  - To be raised = a month up to the current one, from the client's FIRST invoice on record onward (labs were added to
//    the app in Nov 2026 but invoices go back to Jan), with no invoice and not covered. Churned / Transferred / Inactive
//    clients are never "to be raised". Months still ahead stay blank unless an invoice or a cover reaches them.
//  - Collection TAT of an invoice = settlement date − invoice date, in days, for a fully collected invoice with a
//    settlement date (older rows have none and are left out). A client's Avg TAT is the average of that year's invoices,
//    shown against the lab's credit days.
import { invoiceMonths, invoiceBalance } from "./invoiceRules";
import { collectionStatusFor, daysPastDue, isLateStatus } from "./collectionStatus";
import { toINR } from "./format";

export const RAISE_STATUS = "To be raised";
// Sent to the lab page when "To be raised" is clicked: it opens Enter Manually already filled in (LabDetailView).
export const RAISE_INVOICE_KEY = "collections.raiseInvoice";
export const REPORT_STATUSES = ["Paid up", "Upcoming", "Due today", "Overdue", "Critical", RAISE_STATUS];
const OUT_STATUSES = ["Churned", "Transferred", "Inactive"];
const STATUS_RANK = { Critical: 4, Overdue: 3, "Due today": 2, Upcoming: 1 };

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const monthsOfYear = (year) => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
const monthIndex = (ym) => { const [y, m] = ym.split("-").map(Number); return y * 12 + (m - 1); };
// The months an invoice pays for after its own: 0 < gap < its months.
export function coversMonth(inv, ym) {
  const m = invoiceMonths(inv.invoiceType);
  if (!m || m < 2 || !inv.invoiceDate) return false;
  const gap = monthIndex(ym) - monthIndex(inv.invoiceDate.slice(0, 7));
  return gap > 0 && gap < m;
}
const dayNo = (iso) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Date.UTC(y, m - 1, d) / 864e5; };

// Days from invoice date to settlement, or null when it can't be measured.
export function tatDays(inv) {
  if (!inv.invoiceDate || !inv.settlementDate || !(inv.total > 0) || invoiceBalance(inv) > 0) return null;
  const d = dayNo(inv.settlementDate) - dayNo(inv.invoiceDate);
  return d >= 0 ? d : null;
}

// One invoice's state today.
export function invoiceState(inv) {
  const balance = invoiceBalance(inv);
  if (balance <= 0) return { balance: 0, paid: true, partial: false, status: "Paid up", late: null };
  const status = collectionStatusFor(1, inv.dueDate || null);
  return { balance, paid: false, partial: inv.collectedManual > 0, status, late: inv.dueDate ? daysPastDue(inv.dueDate) : null };
}

// A cell's second line: "Paid", "Part · ₹… due" is built by the screen; here the due wording.
export function dueWords(state) {
  if (state.paid) return "Paid";
  if (state.late == null) return "Not due yet";
  if (state.late < 0) return `Due in ${-state.late} day${state.late === -1 ? "" : "s"}`;
  if (state.late === 0) return "Due today";
  return `${state.late} day${state.late === 1 ? "" : "s"} overdue`;
}

// `client` = a computeLabRollup row (parent + children). `invoices` = every invoice (any lab, any year).
// `currentMonth` = "YYYY-MM" of today.
export function buildClientRow(client, invoices, year, currentMonth) {
  const labs = [client, ...(client.children || [])];
  const regionOf = Object.fromEntries(labs.map((l) => [l.id, l.region]));
  const mine = invoices.filter((iv) => iv.labId in regionOf && iv.invoiceDate);
  const inr = (iv, amount) => toINR(amount, regionOf[iv.labId]);
  const firstMonth = mine.map((iv) => iv.invoiceDate.slice(0, 7)).sort()[0] || null;
  const outOfBook = OUT_STATUSES.includes(client.status);
  const months = monthsOfYear(year);

  const cells = months.map((ym) => {
    const here = mine.filter((iv) => iv.invoiceDate.slice(0, 7) === ym);
    if (here.length) {
      const states = here.map(invoiceState);
      const open = states.filter((s) => !s.paid);
      const amountINR = here.reduce((s, iv) => s + inr(iv, iv.total), 0);
      const balanceINR = here.reduce((s, iv, i) => s + inr(iv, states[i].balance), 0);
      if (!open.length) return { ym, kind: "paid", invoices: here, amountINR, balanceINR: 0, status: "Paid up", words: "Paid" };
      const worst = open.reduce((a, b) => ((STATUS_RANK[b.status] || 0) > (STATUS_RANK[a.status] || 0) ? b : a));
      const partial = open.some((s) => s.partial);
      return { ym, kind: partial ? "part" : "open", invoices: here, amountINR, balanceINR, status: worst.status, late: worst.late, words: dueWords(worst) };
    }
    const cover = mine.find((iv) => coversMonth(iv, ym));
    if (cover) return { ym, kind: "covered", invoices: [], cover, amountINR: 0, balanceINR: 0, status: null, words: `by ${MONTH_SHORT[Number(cover.invoiceDate.slice(5, 7)) - 1]} invoice` };
    if (!outOfBook && firstMonth && ym >= firstMonth && ym <= currentMonth) return { ym, kind: "raise", invoices: [], amountINR: 0, balanceINR: 0, status: RAISE_STATUS, words: "No invoice" };
    return { ym, kind: "none", invoices: [], amountINR: 0, balanceINR: 0, status: null, words: "" };
  });

  const yearInv = mine.filter((iv) => iv.invoiceDate.slice(0, 4) === String(year));
  const billedINR = yearInv.reduce((s, iv) => s + inr(iv, iv.total), 0);
  const collectedINR = yearInv.reduce((s, iv) => s + inr(iv, Math.min(iv.collectedManual || 0, iv.total || 0)), 0);
  let overdueINR = 0, dueWeekINR = 0;
  yearInv.forEach((iv) => {
    const st = invoiceState(iv);
    if (st.paid || st.late == null) return;
    if (st.late >= 1) overdueINR += inr(iv, st.balance);
    else if (st.late >= -6) dueWeekINR += inr(iv, st.balance);
  });
  const tats = yearInv.map(tatDays).filter((d) => d != null);
  const avgTat = tats.length ? tats.reduce((a, b) => a + b, 0) / tats.length : null;
  // Labs carry credit days as text ("30"); as text, averaging them joined the strings ("30" + "15" …) into a huge number.
  const cd = client.creditDays === "" || client.creditDays == null ? NaN : Number(client.creditDays);
  const creditDays = Number.isFinite(cd) ? cd : null;

  // The client's status today: from its oldest unpaid invoice (any year), as on the Follow-ups list.
  const openInv = mine.filter((iv) => invoiceBalance(iv) > 0);
  const oldestDue = openInv.map((iv) => iv.dueDate).filter(Boolean).sort()[0] || null;
  const status = collectionStatusFor(openInv.length, oldestDue);
  const toRaise = cells.filter((c) => c.kind === "raise").length;
  const latest = [...mine].sort((a, b) => (a.invoiceDate < b.invoiceDate ? 1 : -1))[0] || null;

  return {
    id: client.id, lab: client, csm: client.csm, cells, billedINR, collectedINR, outstandingINR: billedINR - collectedINR,
    overdueINR, dueWeekINR, avgTat, tatCount: tats.length, tats, creditDays, status, toRaise, latest, invoiceCount: yearInv.length,
    hasInvoices: mine.length > 0, outOfBook, yearInvoices: yearInv,
  };
}

// TAT judged against credit days: "ok" (on or under), "over", or null (nothing measured).
export function tatVerdict(avgTat, creditDays) {
  if (avgTat == null || creditDays == null) return null;
  return avgTat <= creditDays ? "ok" : "over";
}

// Tiles for a list of rows.
export function summarizeRows(rows) {
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  const tats = rows.flatMap((r) => r.tats);
  const credit = rows.flatMap((r) => (r.creditDays != null ? r.tats.map(() => r.creditDays) : []));
  return {
    billedINR: sum("billedINR"), collectedINR: sum("collectedINR"), outstandingINR: sum("outstandingINR"),
    overdueINR: sum("overdueINR"), overdueLabs: rows.filter((r) => r.overdueINR > 0).length,
    dueWeekINR: sum("dueWeekINR"), dueWeekLabs: rows.filter((r) => r.dueWeekINR > 0).length,
    avgTat: tats.length ? tats.reduce((a, b) => a + b, 0) / tats.length : null,
    avgCredit: credit.length ? credit.reduce((a, b) => a + b, 0) / credit.length : null,
    clientsInvoiced: rows.filter((r) => r.invoiceCount > 0).length,
    toRaiseLabs: rows.filter((r) => r.toRaise > 0).length,
    pct: sum("billedINR") > 0 ? (sum("collectedINR") / sum("billedINR")) * 100 : null,
  };
}

// CSM-wise status badge (owner's thresholds, Dec 28 2026).
export function performanceOf(pct, avgTat, avgCredit) {
  if (pct == null) return null;
  const tatOk = avgTat == null || avgCredit == null || avgTat <= avgCredit;
  if (pct >= 90 && tatOk) return "Excellent";
  if (pct >= 80 && tatOk) return "On track";
  return "At risk";
}

// Where the clients stand today (the CSM-wise donut's list).
export function standing(rows) {
  const out = { "Paid up": 0, Upcoming: 0, "Due today": 0, Overdue: 0, Critical: 0, [RAISE_STATUS]: 0 };
  rows.filter((r) => r.hasInvoices).forEach((r) => { out[r.status] += 1; });
  out[RAISE_STATUS] = rows.filter((r) => r.toRaise > 0 || (!r.hasInvoices && !r.outOfBook)).length;
  return out;
}

// Average TAT per month of the year, by the month the payment settled.
export function tatByMonth(rows, year) {
  return monthsOfYear(year).map((ym) => {
    const inv = rows.flatMap((r) => r.yearInvoices.filter((iv) => (iv.settlementDate || "").slice(0, 7) === ym && tatDays(iv) != null).map((iv) => ({ d: tatDays(iv), c: r.creditDays })));
    const avg = inv.length ? inv.reduce((s, x) => s + x.d, 0) / inv.length : null;
    const cs = inv.filter((x) => x.c != null);
    return { ym, avg, credit: cs.length ? cs.reduce((s, x) => s + x.c, 0) / cs.length : null, n: inv.length };
  });
}

// ---- Aging Analysis: every unpaid invoice today (any year), by days past its due date ----
export const AGING_BUCKETS = [
  { key: "notDue", label: "Not due yet", test: (late) => late == null || late <= 0 },
  { key: "d1", label: "1–15 days", test: (late) => late >= 1 && late <= 15 },
  { key: "d16", label: "16–29 days", test: (late) => late >= 16 && late <= 29 },
  { key: "d30", label: "30–60 days", test: (late) => late >= 30 && late <= 60 },
  { key: "d61", label: "61–90 days", test: (late) => late >= 61 && late <= 90 },
  { key: "d90", label: "90+ days", test: (late) => late > 90 },
];
export function bucketOf(late) {
  return AGING_BUCKETS.find((b) => b.test(late)).key;
}
// `clients` = rollup rows; returns one entry per unpaid invoice.
export function agingEntries(clients, invoices) {
  const out = [];
  clients.forEach((client) => {
    const labs = [client, ...(client.children || [])];
    const byId = Object.fromEntries(labs.map((l) => [l.id, l]));
    invoices.filter((iv) => byId[iv.labId] && invoiceBalance(iv) > 0).forEach((iv) => {
      const st = invoiceState(iv);
      out.push({ invoice: iv, client, lab: byId[iv.labId], late: st.late, bucket: bucketOf(st.late), balanceINR: toINR(st.balance, byId[iv.labId].region), status: st.status, partial: st.partial });
    });
  });
  return out.sort((a, b) => (b.late ?? -1e9) - (a.late ?? -1e9));
}
export { isLateStatus };
