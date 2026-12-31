import { INVOICE_TYPES, customMonthsOf, customType, MAX_CUSTOM_MONTHS, PAYMENT_CYCLES, cycleMonths, customCycle, isCustomCycle, monthsWords } from "../lib/invoiceRules";

// Invoice Type and Payment Cycle pickers with a Custom choice (decision Dec 31 2026): besides the fixed periods (Monthly …
// 5 years), "Custom" asks for years (0–5) + months (0–11). An invoice stores it as "Months:<n>", a lab's cycle as "<n> Months".

function YearsMonths({ months, onChange, style }) {
  const y = Math.floor((months || 0) / 12), m = (months || 0) % 12;
  const set = (ny, nm) => onChange(Math.max(1, Math.min(MAX_CUSTOM_MONTHS, ny * 12 + nm)));
  return (
    <span className="period-custom">
      <select style={style} value={y} onChange={(e) => set(Number(e.target.value), m)} aria-label="Years">
        {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n} year{n === 1 ? "" : "s"}</option>)}
      </select>
      <select style={style} value={m} onChange={(e) => set(y, Number(e.target.value))} aria-label="Months">
        {Array.from({ length: 12 }, (_, n) => <option key={n} value={n}>{n} month{n === 1 ? "" : "s"}</option>)}
      </select>
      {months ? <span className="hint">= {months} months ({monthsWords(months)})</span> : null}
    </span>
  );
}

export function InvoiceTypeSelect({ value, onChange, style }) {
  const custom = customMonthsOf(value);
  const picked = custom != null ? "Custom" : value;
  return (
    <>
      <select style={style} value={picked} aria-label="Invoice type"
        onChange={(e) => onChange(e.target.value === "Custom" ? customType(custom || 18) : e.target.value)}>
        {INVOICE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
      </select>
      {custom != null && <YearsMonths months={custom} onChange={(n) => onChange(customType(n))} style={style} />}
    </>
  );
}

export function PaymentCycleSelect({ value, onChange, style }) {
  const custom = isCustomCycle(value) ? cycleMonths(value) : null;
  const picked = custom != null ? "Custom" : value || "Monthly";
  return (
    <>
      <select style={style} value={picked} aria-label="Payment cycle"
        onChange={(e) => onChange(e.target.value === "Custom" ? customCycle(custom || 18) : e.target.value)}>
        {PAYMENT_CYCLES.map((c) => <option key={c} value={c}>{c}</option>)}
        <option value="Custom">Custom (years + months)…</option>
      </select>
      {custom != null && <YearsMonths months={custom} onChange={(n) => onChange(customCycle(n))} style={style} />}
    </>
  );
}
