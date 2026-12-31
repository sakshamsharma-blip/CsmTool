// Collections → Lab-wise View, CSM-wise Summary and Aging Analysis (decision Dec 28 2026). Rules: lib/collectionReport.js.
// Every amount is written out in full: USD big, INR in brackets under it (owner's decision, Dec 28 2026).
import { useMemo, useState } from "react";
import { useSessionState } from "../lib/useSessionState";
import { fmtINR, fmtUSD, toUSD, toINR, SEG_BANDS, segmentFor } from "../lib/format";
import { invoiceTypeLabel, PAYMENT_CYCLES, cycleLabel, isCustomCycle } from "../lib/invoiceRules";
import { AGING_COLORS } from "../lib/collectionStatus";
import {
  REPORT_STATUSES, RAISE_STATUS, summarizeRows, performanceOf, standing, tatByMonth, tatVerdict, AGING_BUCKETS, invoiceState, dueWords,
} from "../lib/collectionReport";
import InfoTip from "./InfoTip";
import Modal from "./Modal";
import ClearFilters from "./ClearFilters";

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const usdOf = (inr) => fmtUSD(toUSD(inr, "Domestic"));
const fmtDate = (iso) => (iso ? new Date(iso.slice(0, 10) + "T00:00:00").toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—");
const fmtDays = (d) => (d == null ? "—" : `${d.toFixed(1)} d`);

// USD big, INR in brackets under it, full amounts.
export function Money({ inr, tone, align = "right" }) {
  return (
    <span className="cr-money" style={{ textAlign: align }}>
      <b style={tone ? { color: tone } : undefined}>{usdOf(inr)}</b>
      <small>({fmtINR(inr)})</small>
    </span>
  );
}

function Tile({ label, inr, sub, tone, children, info }) {
  return (
    <div className="stile cr-tile">
      <div className="slabel" style={{ marginBottom: 4 }}>{label}{info && <InfoTip>{info}</InfoTip>}</div>
      {inr != null ? <><div className="sval" style={{ fontSize: 19, color: tone }}>{usdOf(inr)}</div><div className="tval-sub">({fmtINR(inr)})</div></> : children}
      {sub && <div className="tval-sub">{sub}</div>}
    </div>
  );
}

export function ReportTiles({ summary }) {
  const s = summary;
  return (
    <div className="summary-grid cr-tiles" style={{ marginBottom: 16 }}>
      <Tile label="Total Billed" inr={s.billedINR} sub={`${s.clientsInvoiced} client${s.clientsInvoiced === 1 ? "" : "s"} invoiced`} info="Every invoice dated in the year, converted to INR before adding." />
      <Tile label="Total Collected" inr={s.collectedINR} tone="var(--ok)" sub={s.pct == null ? null : `${s.pct.toFixed(1)}% of billed`} />
      <Tile label="Outstanding" inr={s.outstandingINR} sub="still to collect on the year's invoices" />
      <Tile label="Overdue" inr={s.overdueINR} tone={s.overdueINR > 0 ? "var(--coll-overdue)" : undefined} sub={`${s.overdueLabs} lab${s.overdueLabs === 1 ? "" : "s"} · past the due date`} />
      <Tile label="Due This Week" inr={s.dueWeekINR} tone={s.dueWeekINR > 0 ? "var(--accent)" : undefined} sub={`${s.dueWeekLabs} lab${s.dueWeekLabs === 1 ? "" : "s"} · today + 6 days`} />
      <Tile label="Avg. Collection TAT" info="Days from the invoice date to the settlement date, averaged over the year's fully collected invoices that have a settlement date. Compared with the labs' credit days: under = paid on time.">
        <div className="sval" style={{ fontSize: 19 }}>{s.avgTat == null ? "—" : `${s.avgTat.toFixed(1)} days`}</div>
        <div className="tval-sub">{s.avgCredit == null ? "no settled invoices yet" : `vs avg credit ${s.avgCredit.toFixed(1)} days`}</div>
      </Tile>
    </div>
  );
}

function TatChip({ row }) {
  const v = tatVerdict(row.avgTat, row.creditDays);
  if (row.avgTat == null) return <span className="cr-tat cr-tat-none" title="No fully collected invoice with a settlement date this year">— / {row.creditDays ?? "—"}</span>;
  return (
    <span className={`cr-tat ${v === "over" ? "cr-tat-over" : "cr-tat-ok"}`}
      title={`Paid on average ${row.avgTat.toFixed(1)} days after the invoice date (${row.tatCount} invoice${row.tatCount === 1 ? "" : "s"}); credit days ${row.creditDays ?? "not set"}`}>
      {Math.round(row.avgTat)} / {row.creditDays ?? "—"}
    </span>
  );
}

function MonthCell({ cell, onClick }) {
  if (cell.kind === "none") return <span className="cr-cell cr-none">—</span>;
  if (cell.kind === "covered") return <span className="cr-cell cr-covered" title={`Covered by the ${invoiceTypeLabel(cell.cover.invoiceType)} invoice dated ${fmtDate(cell.cover.invoiceDate)}`}>Covered<small>{cell.words}</small></span>;
  if (cell.kind === "raise") return <button type="button" className="cr-cell cr-raise" onClick={onClick} title="No invoice entered for this month — click to add it">To be raised<small>+ Add invoice</small></button>;
  // A part-paid cell takes its due status's colour once it's late (Overdue / Critical) and says how late (Dec 31 2026).
  const lateStatus = cell.status === "Overdue" || cell.status === "Critical" || cell.status === "Due today";
  const cls = cell.kind === "paid" ? "cr-paid" : cell.kind === "part" && !lateStatus ? "cr-part" : `cr-${cell.status.replace(/\s/g, "").toLowerCase()}`;
  const second = cell.kind === "paid" ? "Paid" : cell.kind === "part" ? `Part · ${usdOf(cell.balanceINR)} due${lateStatus ? ` · ${cell.words}` : ""}` : cell.words;
  return (
    <button type="button" className={`cr-cell ${cls}`} onClick={onClick}
      title={`${cell.invoices.length} invoice${cell.invoices.length === 1 ? "" : "s"} · ${usdOf(cell.amountINR)} (${fmtINR(cell.amountINR)})${cell.balanceINR ? ` · ${usdOf(cell.balanceINR)} (${fmtINR(cell.balanceINR)}) still due` : ""}${cell.kind === "part" ? ` · ${cell.words}` : ""}`}>
      <b>{usdOf(cell.amountINR)}</b>
      <small className="cr-inr">({fmtINR(cell.amountINR)})</small>
      <small>{second}</small>
    </button>
  );
}

// ---------------- Lab-wise View ----------------
export function LabWiseTab({ rows, year, onOpenLab, onRaise, onReminder }) {
  const [q, setQ] = useSessionState("collections.lw.q", "");
  const [fStatus, setFStatus] = useSessionState("collections.lw.status", "");
  const [fTat, setFTat] = useSessionState("collections.lw.tat", "");
  const [fCycle, setFCycle] = useSessionState("collections.lw.cycle", "");
  const [fSeg, setFSeg] = useSessionState("collections.lw.seg", "");
  const [sort, setSort] = useSessionState("collections.lw.sort", { key: "outstanding", dir: -1 });
  const [open, setOpen] = useState(null); // { row, cell }

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (needle && !`${r.lab.name} ${r.lab.labCode || ""}`.toLowerCase().includes(needle)) return false;
      if (fStatus === RAISE_STATUS ? r.toRaise === 0 : fStatus && r.status !== fStatus) return false;
      if (fTat) { const v = tatVerdict(r.avgTat, r.creditDays); if (fTat === "none" ? v != null : v !== fTat) return false; }
      if (fCycle && (fCycle === "Custom" ? !isCustomCycle(r.lab.paymentCycle) : r.lab.paymentCycle !== fCycle)) return false;
      if (fSeg && segmentFor(toINR(r.lab.mrr || 0, r.lab.region))?.code !== fSeg) return false;
      return true;
    });
    const val = (r) => ({ lab: r.lab.name.toLowerCase(), csm: (r.csm || "").toLowerCase(), tat: r.avgTat ?? -1, billed: r.billedINR, outstanding: r.outstandingINR }[sort.key]);
    return [...list].sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * sort.dir || b.outstandingINR - a.outstandingINR);
  }, [rows, q, fStatus, fTat, fCycle, fSeg, sort]);

  const head = (key, label, cls) => (
    <th className={`sortable${cls ? ` ${cls}` : ""}`} onClick={() => setSort(sort.key === key ? { key, dir: -sort.dir } : { key, dir: key === "lab" || key === "csm" ? 1 : -1 })}>
      {label}{sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
    </th>
  );
  const totals = summarizeRows(shown);

  return (
    <div>
      <div className="filters" style={{ marginBottom: 10 }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search Lab ID or name…" aria-label="Search labs" style={{ minWidth: 220 }} />
        <select value={fStatus} onChange={(e) => setFStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {REPORT_STATUSES.map((s) => <option key={s} value={s}>{s === RAISE_STATUS ? "Has a month to be raised" : s}</option>)}
        </select>
        <select value={fTat} onChange={(e) => setFTat(e.target.value)} aria-label="Collection TAT">
          <option value="">Any TAT</option>
          <option value="ok">Within credit days</option>
          <option value="over">Over credit days</option>
          <option value="none">No settled invoice</option>
        </select>
        <select value={fCycle} onChange={(e) => setFCycle(e.target.value)} aria-label="Payment cycle">
          <option value="">All payment cycles</option>
          {PAYMENT_CYCLES.map((c) => <option key={c} value={c}>{c}</option>)}
          <option value="Custom">Custom</option>
        </select>
        <select value={fSeg} onChange={(e) => setFSeg(e.target.value)} aria-label="Segment">
          <option value="">All segments</option>
          {SEG_BANDS.map((b) => <option key={b.code} value={b.code}>Segment {b.code}</option>)}
        </select>
        <ClearFilters active={!!(q || fStatus || fTat || fCycle || fSeg)} onClear={() => { setQ(""); setFStatus(""); setFTat(""); setFCycle(""); setFSeg(""); }} />
        <span style={{ flex: 1 }} />
        <button className="btn btn-primary" style={{ fontSize: 12, padding: "7px 14px" }} onClick={() => exportLabWise(shown, year)}>⤓ Export (Excel)</button>
      </div>

      {!shown.length ? (
        <div className="table-card" style={{ padding: 40, textAlign: "center", color: "var(--text-faint)" }}>{rows.length ? "No labs match these filters." : "No clients in this view."}</div>
      ) : (
        <div className="table-card"><div className="table-scroll"><table className="child-mini cr-table cr-frozen no-resize">
          <thead><tr>
            {head("lab", "Lab", "cr-fz cr-fz0")}{head("csm", "CSM", "cr-fz cr-fz1")}<th className="cr-fz cr-fz2">Cycle · Credit</th>{head("tat", "Avg TAT / Credit", "num cr-fz cr-fz3")}
            {MONTH_NAMES.map((m) => <th key={m} className="cr-mhead">{m} {String(year).slice(2)}</th>)}
            {head("billed", `Billed ${year}`, "num")}{head("outstanding", "Outstanding", "num")}
          </tr></thead>
          <tbody>{shown.map((r) => (
            <tr key={r.id}>
              <td className="cr-labcell cr-fz cr-fz0">
                <span className="lab-name clickable" onClick={() => onOpenLab(r.id, "collections")}>{r.lab.name}</span>
                <small>{[r.lab.labCode, r.lab.region, r.lab.city].filter(Boolean).join(" · ")}{r.outOfBook ? ` · ${r.lab.status}` : ""}</small>
              </td>
              <td className="cr-fz cr-fz1">{r.csm || "—"}</td>
              <td className="cr-fz cr-fz2" style={{ fontSize: 11.5, color: "var(--text-dim)" }}>{cycleLabel(r.lab.paymentCycle)} · {r.creditDays ?? "—"}d</td>
              <td className="num cr-fz cr-fz3"><TatChip row={r} /></td>
              {r.cells.map((c) => (
                <td key={c.ym} className="cr-mcell">
                  <MonthCell cell={c} onClick={() => (c.kind === "raise" ? onRaise(r, c) : setOpen({ row: r, cell: c }))} />
                </td>
              ))}
              <td className="num"><Money inr={r.billedINR} /></td>
              <td className="num"><Money inr={r.outstandingINR} tone={r.overdueINR > 0 ? "var(--coll-overdue)" : r.outstandingINR > 0 ? undefined : "var(--ok)"} /></td>
            </tr>
          ))}</tbody>
          <tfoot><tr className="cr-total">
            <td className="cr-fz cr-fz0">Total · {shown.length} client{shown.length === 1 ? "" : "s"}</td><td className="cr-fz cr-fz1" /><td className="cr-fz cr-fz2" />
            <td className="num cr-fz cr-fz3">{totals.avgTat == null ? "—" : `${totals.avgTat.toFixed(1)} / ${totals.avgCredit?.toFixed(1) ?? "—"}`}</td>
            {MONTH_NAMES.map((m, i) => {
              const inr = shown.reduce((s, r) => s + r.cells[i].amountINR, 0);
              return <td key={m} className="num">{inr ? <Money inr={inr} /> : "—"}</td>;
            })}
            <td className="num"><Money inr={totals.billedINR} /></td><td className="num"><Money inr={totals.outstandingINR} /></td>
          </tr></tfoot>
        </table></div></div>
      )}
      <div className="cr-legend">
        <span><i className="cr-dot cr-paid" />Paid</span>
        <span><i className="cr-dot cr-part" />Part paid</span>
        <span><i className="cr-dot cr-upcoming" />Upcoming / <i className="cr-dot cr-duetoday" />Due today</span>
        <span><i className="cr-dot cr-overdue" />Overdue (1–29 days)</span>
        <span><i className="cr-dot cr-critical" />Critical (30+ days)</span>
        <span><i className="cr-dot cr-covered" />Covered by a Quarterly / Half-Yearly / Annual invoice</span>
        <span><i className="cr-dot cr-raise" />To be raised (no invoice entered)</span>
      </div>

      {open && <CellModal row={open.row} cell={open.cell} onClose={() => setOpen(null)} onOpenLab={onOpenLab} onReminder={onReminder} />}
    </div>
  );
}

function CellModal({ row, cell, onClose, onOpenLab, onReminder }) {
  const [y, m] = cell.ym.split("-");
  return (
    <Modal open title={`${row.lab.name} — ${MONTH_NAMES[Number(m) - 1]} ${y}`} onClose={onClose}
      actions={[
        { label: "Close", className: "btn-ghost", onClick: onClose },
        ...(cell.balanceINR > 0 ? [{ label: "Log Reminder", className: "btn-ghost", onClick: () => { onClose(); onReminder(row); } }] : []),
        { label: "Record payment", className: "btn-primary", onClick: () => { onClose(); onOpenLab(row.id, "collections"); } },
      ]}>
      {cell.invoices.map((iv) => {
        const st = invoiceState(iv);
        const lab = [row.lab, ...(row.lab.children || [])].find((l) => l.id === iv.labId) || row.lab;
        const inr = (n) => toINR(n, lab.region);
        return (
          <div key={iv.id} className="cr-inv">
            <div className="cr-inv-head"><b>{iv.invoiceNumber || "Invoice"}</b> · {invoiceTypeLabel(iv.invoiceType)}{lab.id !== row.lab.id ? ` · ${lab.name}` : ""}
              <span className="status-chip" style={{ background: "transparent", border: `1px solid ${AGING_COLORS[st.status]}`, color: AGING_COLORS[st.status], marginLeft: 8 }}>{st.paid ? "Paid" : st.partial ? `Part paid · ${dueWords(st)}` : dueWords(st)}</span>
            </div>
            <div className="cr-inv-grid">
              <div><span>Invoice date</span>{fmtDate(iv.invoiceDate)}</div>
              <div><span>Due date</span>{fmtDate(iv.dueDate)}</div>
              <div><span>Amount</span><Money inr={inr(iv.total)} align="left" /></div>
              <div><span>Collected</span><Money inr={inr(Math.min(iv.collectedManual, iv.total))} align="left" /></div>
              <div><span>Still due</span><Money inr={inr(st.balance)} align="left" /></div>
              <div><span>Settled</span>{iv.settlementDate ? fmtDate(iv.settlementDate) : "—"}</div>
            </div>
          </div>
        );
      })}
    </Modal>
  );
}

// ---------------- CSM-wise Summary ----------------
export function CsmSummaryTab({ rows, year, csmNames, tasks, onPickCsm }) {
  const byCsm = useMemo(() => csmNames.map((name) => {
    const mine = rows.filter((r) => r.csm === name);
    const s = summarizeRows(mine);
    const followups = tasks.filter((t) => t.type === "collection" && t.owner === name && !(t.status === "Done" || t.done)).length;
    return { name, rows: mine, s, followups, perf: performanceOf(s.pct, s.avgTat, s.avgCredit) };
  }).filter((c) => c.rows.length), [rows, csmNames, tasks]);
  const all = summarizeRows(byCsm.flatMap((c) => c.rows));
  const stand = standing(byCsm.flatMap((c) => c.rows));
  const trend = tatByMonth(byCsm.flatMap((c) => c.rows), year);
  const maxBilled = Math.max(1, ...byCsm.map((c) => c.s.billedINR));
  const pct = all.pct ?? 0;
  const followTotal = byCsm.reduce((s, c) => s + c.followups, 0);
  const perfColor = { Excellent: "var(--ok)", "On track": "var(--ok)", "At risk": "var(--coll-today)" };

  if (!byCsm.length) return <div className="table-card" style={{ padding: 40, textAlign: "center", color: "var(--text-faint)" }}>No invoiced clients in this view for {year}.</div>;
  const tMax = Math.max(1, ...trend.map((t) => Math.max(t.avg ?? 0, t.credit ?? 0)));
  const pts = trend.map((t, i) => (t.avg == null ? null : `${(i / 11) * 290 + 5},${140 - (t.avg / tMax) * 125}`));
  const creditPts = trend.map((t, i) => (t.credit == null ? null : `${(i / 11) * 290 + 5},${140 - (t.credit / tMax) * 125}`));

  return (
    <div>
      <div className="cr-charts">
        <div className="table-card cr-chart">
          <div className="cr-chart-title">Billed vs Collected by CSM — {year}</div>
          <div className="cr-key"><span><i style={{ background: "var(--accent)" }} />Billed</span><span><i style={{ background: "var(--ok)" }} />Collected</span></div>
          <div className="cr-bars">
            {byCsm.map((c) => (
              <div key={c.name} className="cr-bar-group" title={`${c.name}: billed ${usdOf(c.s.billedINR)} (${fmtINR(c.s.billedINR)}), collected ${usdOf(c.s.collectedINR)} (${fmtINR(c.s.collectedINR)})`}>
                <div className="cr-bar-pair">
                  <div className="cr-bar" style={{ height: `${(c.s.billedINR / maxBilled) * 100}%`, background: "var(--accent)" }} />
                  <div className="cr-bar" style={{ height: `${(c.s.collectedINR / maxBilled) * 100}%`, background: "var(--ok)" }} />
                </div>
                <span>{c.name.split(" ")[0]}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="table-card cr-chart">
          <div className="cr-chart-title">Where the clients stand today</div>
          <div style={{ display: "flex", gap: 16, alignItems: "center", marginTop: 8 }}>
            <svg width="130" height="130" viewBox="0 0 36 36" role="img" aria-label={`${pct.toFixed(1)}% of billed collected`}>
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--surface-3)" strokeWidth="3.4" />
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--ok)" strokeWidth="3.4" strokeDasharray={`${pct} ${100 - pct}`} strokeDashoffset="25" />
              <text x="18" y="18.5" textAnchor="middle" fontSize="6.2" fontWeight="700" fill="var(--text)">{pct.toFixed(1)}%</text>
              <text x="18" y="23.5" textAnchor="middle" fontSize="2.8" fill="var(--text-dim)">collected</text>
            </svg>
            <div className="cr-stand">
              {["Paid up", "Upcoming", "Due today", "Overdue", "Critical", RAISE_STATUS].map((k) => (
                <div key={k}><span style={{ color: AGING_COLORS[k] || "var(--text-dim)" }}>{k === RAISE_STATUS ? "Invoice to be raised" : k}</span><b>{stand[k]} lab{stand[k] === 1 ? "" : "s"}</b></div>
              ))}
            </div>
          </div>
        </div>
        <div className="table-card cr-chart">
          <div className="cr-chart-title">Collection TAT by month <InfoTip>Average days from invoice date to settlement, by the month the payment settled; the dashed line is the average credit days of those labs.</InfoTip></div>
          <div className="cr-key"><span><i style={{ background: "var(--ok)" }} />Avg TAT</span><span><i style={{ background: "var(--accent)" }} />Avg credit days</span></div>
          <svg width="100%" height="150" viewBox="0 0 300 150" preserveAspectRatio="none" role="img" aria-label="Average collection TAT per month">
            <polyline fill="none" stroke="var(--accent)" strokeWidth="1.5" strokeDasharray="5 4" points={creditPts.filter(Boolean).join(" ")} />
            <polyline fill="none" stroke="var(--ok)" strokeWidth="2.2" points={pts.filter(Boolean).join(" ")} />
            {pts.map((p, i) => p && <circle key={i} cx={p.split(",")[0]} cy={p.split(",")[1]} r="2.6" fill="var(--ok)"><title>{`${MONTH_NAMES[i]}: ${trend[i].avg.toFixed(1)} days (${trend[i].n} invoice${trend[i].n === 1 ? "" : "s"})`}</title></circle>)}
            <line x1="0" y1="149" x2="300" y2="149" stroke="var(--border)" />
          </svg>
          <div className="cr-axis">{MONTH_NAMES.map((m) => <span key={m}>{m[0]}</span>)}</div>
        </div>
      </div>

      <div className="table-card" style={{ marginTop: 14 }}><div className="table-scroll"><table className="child-mini cr-csm-table">
        <thead><tr>
          <th>CSM</th><th className="num">Clients</th><th className="num">Billed</th><th className="num">Collected</th><th className="num">Outstanding</th><th className="num">Overdue</th>
          <th className="num">Coll. %</th><th className="num">Avg TAT / credit</th><th className="num">Overdue labs</th><th className="num">Follow-ups</th><th>Status</th>
        </tr></thead>
        <tbody>{byCsm.map((c) => {
          const diff = c.s.avgTat != null && c.s.avgCredit != null ? c.s.avgTat - c.s.avgCredit : null;
          return (
            <tr key={c.name} className="clickable" onClick={() => onPickCsm(c.name)} title={`Open ${c.name}'s labs in the Lab-wise View`}>
              <td className="lab-name">{c.name}</td>
              <td className="num">{c.s.clientsInvoiced}</td>
              <td className="num"><Money inr={c.s.billedINR} /></td>
              <td className="num"><Money inr={c.s.collectedINR} /></td>
              <td className="num"><Money inr={c.s.outstandingINR} /></td>
              <td className="num"><Money inr={c.s.overdueINR} tone={c.s.overdueINR > 0 ? "var(--coll-overdue)" : undefined} /></td>
              <td className="num" style={{ fontWeight: 700 }}>{c.s.pct == null ? "—" : `${c.s.pct.toFixed(1)}%`}</td>
              <td className="num" style={{ whiteSpace: "nowrap" }}>
                {fmtDays(c.s.avgTat)} / {fmtDays(c.s.avgCredit)}
                <small style={{ display: "block", color: diff == null ? "var(--text-faint)" : diff > 0 ? "var(--bad)" : "var(--ok)", fontWeight: 600 }}>{diff == null ? "—" : `${diff > 0 ? "▲ +" : "▼ "}${diff.toFixed(1)} d vs credit`}</small>
              </td>
              <td className="num">{c.s.overdueLabs}</td>
              <td className="num">{c.followups}</td>
              <td>{c.perf ? <span className="status-chip" style={{ background: "transparent", border: `1px solid ${perfColor[c.perf]}`, color: perfColor[c.perf], fontWeight: c.perf === "Excellent" ? 700 : 600 }}>{c.perf}</span> : "—"}</td>
            </tr>
          );
        })}</tbody>
        <tfoot><tr className="cr-total">
          <td>Total</td><td className="num">{all.clientsInvoiced}</td>
          <td className="num"><Money inr={all.billedINR} /></td><td className="num"><Money inr={all.collectedINR} /></td><td className="num"><Money inr={all.outstandingINR} /></td><td className="num"><Money inr={all.overdueINR} /></td>
          <td className="num">{all.pct == null ? "—" : `${all.pct.toFixed(1)}%`}</td><td className="num" style={{ whiteSpace: "nowrap" }}>{fmtDays(all.avgTat)} / {fmtDays(all.avgCredit)}</td>
          <td className="num">{all.overdueLabs}</td><td className="num">{followTotal}</td><td />
        </tr></tfoot>
      </table></div></div>
      <p className="cr-note">Open follow-ups = open "Payment follow-up" tasks. Status: <b>Excellent</b> = 90%+ collected and paid within credit days on average · <b>On track</b> = 80%+ and within credit days · <b>At risk</b> = under 80%, or paid slower than credit days. Click a row for that CSM's labs.</p>
    </div>
  );
}

// ---------------- Aging Analysis ----------------
export function AgingTab({ entries, csmNames, onOpenLab, onReminder }) {
  const [pick, setPick] = useSessionState("collections.aging.pick", { bucket: "", csm: "" });
  const sumOf = (list) => list.reduce((s, e) => s + e.balanceINR, 0);
  const labsOf = (list) => new Set(list.map((e) => e.client.id)).size;
  const names = csmNames.filter((n) => entries.some((e) => e.client.csm === n));
  const shown = entries.filter((e) => (!pick.bucket || e.bucket === pick.bucket) && (!pick.csm || e.client.csm === pick.csm));
  const tone = { notDue: "var(--accent)", d1: "var(--coll-today)", d16: "var(--coll-overdue)", d30: "var(--bad)", d61: "var(--bad)", d90: "var(--bad)" };
  const label = (k) => AGING_BUCKETS.find((b) => b.key === k)?.label;

  return (
    <div>
      <div className="summary-grid cr-aging-tiles" style={{ marginBottom: 16 }}>
        {AGING_BUCKETS.map((b) => {
          const list = entries.filter((e) => e.bucket === b.key);
          return (
            <button key={b.key} type="button" className={`stile cr-tile cr-click${pick.bucket === b.key && !pick.csm ? " cr-picked" : ""}`} onClick={() => setPick(pick.bucket === b.key && !pick.csm ? { bucket: "", csm: "" } : { bucket: b.key, csm: "" })}>
              <div className="slabel" style={{ color: tone[b.key], fontWeight: 700 }}>{b.label}</div>
              <div className="sval" style={{ fontSize: 19 }}>{usdOf(sumOf(list))}</div>
              <div className="tval-sub">({fmtINR(sumOf(list))}) · {labsOf(list)} lab{labsOf(list) === 1 ? "" : "s"}</div>
            </button>
          );
        })}
      </div>

      <div className="table-card"><div className="table-scroll"><table className="child-mini">
        <thead><tr><th>CSM</th>{AGING_BUCKETS.map((b) => <th key={b.key} className="num">{b.label}</th>)}<th className="num">Total unpaid</th></tr></thead>
        <tbody>{names.map((n) => (
          <tr key={n}>
            <td className="lab-name">{n}</td>
            {AGING_BUCKETS.map((b) => {
              const list = entries.filter((e) => e.client.csm === n && e.bucket === b.key);
              return <td key={b.key} className="num">{list.length ? <button type="button" className="cr-linkcell" onClick={() => setPick({ bucket: b.key, csm: n })}><Money inr={sumOf(list)} tone={b.key === "notDue" ? undefined : tone[b.key]} /></button> : "—"}</td>;
            })}
            <td className="num"><button type="button" className="cr-linkcell" onClick={() => setPick({ bucket: "", csm: n })}><Money inr={sumOf(entries.filter((e) => e.client.csm === n))} /></button></td>
          </tr>
        ))}</tbody>
        <tfoot><tr className="cr-total"><td>Total</td>{AGING_BUCKETS.map((b) => <td key={b.key} className="num"><Money inr={sumOf(entries.filter((e) => e.bucket === b.key))} /></td>)}<td className="num"><Money inr={sumOf(entries)} /></td></tr></tfoot>
      </table></div></div>

      <div className="cr-section-head">
        <b>Unpaid invoices{pick.bucket ? ` · ${label(pick.bucket)}` : ""}{pick.csm ? ` · ${pick.csm}` : ""}</b> <span style={{ color: "var(--text-dim)" }}>({shown.length})</span>
        <ClearFilters active={!!(pick.bucket || pick.csm)} onClear={() => setPick({ bucket: "", csm: "" })} />
      </div>
      {!shown.length ? <div className="table-card" style={{ padding: 30, textAlign: "center", color: "var(--text-faint)" }}>Nothing unpaid here.</div> : (
        <div className="table-card"><div className="table-scroll"><table className="child-mini">
          <thead><tr><th>Lab</th><th>CSM</th><th>Invoice</th><th>Invoice date</th><th>Due date</th><th>Status</th><th className="num">Still due</th><th /></tr></thead>
          <tbody>{shown.map((e) => (
            <tr key={e.invoice.id}>
              <td className="lab-name clickable" onClick={() => onOpenLab(e.lab.id, "collections")}>{e.lab.name}</td>
              <td>{e.client.csm || "—"}</td>
              <td>{e.invoice.invoiceNumber || "—"} · {invoiceTypeLabel(e.invoice.invoiceType)}</td>
              <td style={{ whiteSpace: "nowrap" }}>{fmtDate(e.invoice.invoiceDate)}</td>
              <td style={{ whiteSpace: "nowrap" }}>{fmtDate(e.invoice.dueDate)}</td>
              <td style={{ color: AGING_COLORS[e.status], fontWeight: 600, whiteSpace: "nowrap" }}>{e.partial ? "Part paid · " : ""}{dueWords({ paid: false, late: e.late })}</td>
              <td className="num"><Money inr={e.balanceINR} /></td>
              <td><button className="btn btn-ghost" style={{ fontSize: 11, padding: "4px 10px", whiteSpace: "nowrap" }} onClick={() => onReminder(e.client)}>Log Reminder</button></td>
            </tr>
          ))}</tbody>
        </table></div></div>
      )}
    </div>
  );
}

// ---------------- Excel export (exceljs loaded only when someone exports) ----------------
async function exportLabWise(rows, year) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(`Lab-wise ${year}`);
  const head = ["Lab ID", "Lab", "CSM", "Region", "Payment cycle", "Credit days", "Avg TAT (days)"];
  MONTH_NAMES.forEach((m) => head.push(`${m} USD`, `${m} INR`, `${m} status`));
  head.push(`Billed ${year} USD`, `Billed ${year} INR`, "Outstanding USD", "Outstanding INR", "Status today");
  ws.addRow(head).font = { bold: true };
  const usd = (inr) => Math.round(toUSD(inr, "Domestic"));
  rows.forEach((r) => {
    const line = [r.lab.labCode || "", r.lab.name, r.csm || "", r.lab.region || "", r.lab.paymentCycle ? cycleLabel(r.lab.paymentCycle) : "", r.creditDays ?? "", r.avgTat == null ? "" : Number(r.avgTat.toFixed(1))];
    r.cells.forEach((c) => {
      const words = c.kind === "paid" ? "Paid" : c.kind === "part" ? `Part paid · ${c.words}` : c.kind === "open" ? c.words : c.kind === "covered" ? "Covered" : c.kind === "raise" ? RAISE_STATUS : "";
      line.push(c.amountINR ? usd(c.amountINR) : "", c.amountINR ? Math.round(c.amountINR) : "", words);
    });
    line.push(usd(r.billedINR), Math.round(r.billedINR), usd(r.outstandingINR), Math.round(r.outstandingINR), r.status);
    ws.addRow(line);
  });
  ws.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];
  const buf = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  const a = document.createElement("a");
  a.href = url; a.download = `collections-lab-wise-${year}.xlsx`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
