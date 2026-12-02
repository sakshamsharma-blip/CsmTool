import { useSessionState } from "../lib/useSessionState";
import { ONE_TIME_PERIODS, oneTimeRange, oneTimeIn, oneTimeDate } from "../lib/oneTime";
import { fmtCompactMoney } from "../lib/analyticsFormat";
import { todayISO } from "../lib/dates";
import { TipCard } from "./ChartTooltip";

// Expansion → Deals & Purchases: the "One-time revenue" tile (decision Dec 2 2026), the last of the tiles and the same size as
// the rest. One-time deals in the chosen period (by deal-won date, Lost left out), kept apart from Expansion MRR / ARR. Hover lists
// them. `rows` = the expansion list for the current scope; `convert` → INR; `bind` = the page's hover-card binder.
const LIST_MAX = 8;
export default function OneTimeRevenue({ rows, labById, convert, bind }) {
  const [kind, setKind] = useSessionState("expansion.oneTimePeriod", "year");
  const [from, setFrom] = useSessionState("expansion.oneTimeFrom", "");
  const [to, setTo] = useSessionState("expansion.oneTimeTo", "");
  const range = oneTimeRange(kind, from, to);
  const { list, count, total } = oneTimeIn(rows, range, convert);
  const today = todayISO();
  const sorted = list.slice().sort((a, b) => String(oneTimeDate(b)).localeCompare(String(oneTimeDate(a))));
  const tip = (
    <TipCard title={`One-time revenue · ${range.label}`} rows={[["Total", fmtCompactMoney(total)], ["Deals", count]]}
      list={sorted.slice(0, LIST_MAX).map((r) => `${r.title || "Untitled"} — ${labById[r.labId]?.name}: ${fmtCompactMoney(convert(r.oneTime, r.labId))}`)} more={sorted.length - LIST_MAX} />
  );
  const money = fmtCompactMoney(total).match(/^(.*?) (\(₹.*\))$/);
  return (
    <div className="stile an-tile ot-tile" aria-label="One-time revenue" {...(bind ? bind(tip) : {})}>
      <div className="sval">{money ? <>{money[1]}<span className="tval-sub">{money[2]}</span></> : fmtCompactMoney(total)}</div>
      <div className="slabel ot-head">
        One-time revenue
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="One-time period" title="Period (by deal-won date)">
          {ONE_TIME_PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
      </div>
      {kind === "custom" && (
        <span className="ot-dates">
          <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} aria-label="One-time from" />
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} aria-label="One-time to" />
        </span>
      )}
      <div className="an-tile-sub">{count} deal{count === 1 ? "" : "s"} · not in MRR / ARR</div>
    </div>
  );
}
