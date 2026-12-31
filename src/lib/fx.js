// Live USD→INR exchange rate, used app-wide so a ROW (USD) lab's numbers can be shown
// side-by-side with their INR equivalent, and so cross-currency totals (Total MRR, segment
// bucketing, Collections aggregates) can be normalized to one currency before summing.
//
// Frankfurter (https://api.frankfurter.dev) is a free, no-API-key, CORS-friendly rate service
// backed by the ECB — good enough for this use (not for financial settlement). We cache the
// last good rate in localStorage so a page load never blocks on the network and never shows a
// broken number if the fetch fails or the person is offline.
//
// Frankfurter moved its API from the old api.frankfurter.app host to api.frankfurter.dev (the
// old host now 302-redirects, which silently fails as a same-origin `fetch()` in some browser/
// CORS setups) — that's why the live rate was getting stuck on the stale fallback below. We hit
// the new host first and fall back to the old one only if that ever stops working.

const FX_ENDPOINTS = [
  "https://api.frankfurter.dev/v1/latest?from=USD&to=INR",
  "https://api.frankfurter.app/latest?from=USD&to=INR",
];
const DEFAULT_USD_INR = 93; // sane fallback if we've never successfully fetched a rate — update this occasionally so it stays in the right ballpark
const STORAGE_KEY = "csm_fx_usd_inr_v1";
const MAX_CACHE_AGE_MS = 6 * 60 * 60 * 1000; // 6h — plenty fresh for MRR display, avoids hammering the API

function readCache() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const { rate, at, date } = JSON.parse(raw);
    if (!rate || !Number.isFinite(rate) || Date.now() - at > MAX_CACHE_AGE_MS) return null;
    currentDate = date || null;
    return rate;
  } catch {
    return null;
  }
}
function writeCache(rate, date) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ rate, at: Date.now(), date }));
  } catch {
    // best-effort only — private browsing / storage-disabled shouldn't break the app
  }
}

let currentDate = null; // the day the rate was published (YYYY-MM-DD); null while on the fallback
let currentRate = (typeof localStorage !== "undefined" && readCache()) || DEFAULT_USD_INR;
let listeners = [];

export function getUsdInrRate() {
  return currentRate;
}
// What the top bar shows: the rate, the day it's for, and whether it's live or the fallback.
export function getUsdInrInfo() {
  return { rate: currentRate, date: currentDate, live: currentDate != null };
}

// Subscribe to rate updates (used once at the app root to force a re-render when the live
// rate arrives, since components read the rate via getUsdInrRate() rather than React state).
export function onFxRateChange(fn) {
  listeners.push(fn);
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
}

export async function refreshUsdInrRate() {
  for (const url of FX_ENDPOINTS) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`FX rate fetch failed (${res.status})`);
      const data = await res.json();
      const rate = data && data.rates && data.rates.INR;
      if (rate && Number.isFinite(rate)) {
        currentRate = rate;
        currentDate = data.date || null;
        writeCache(rate, currentDate);
        listeners.forEach((fn) => fn(rate));
        return currentRate;
      }
    } catch (err) {
      // Try the next endpoint before giving up — silent by design either way. The app keeps
      // working off the cached/default rate; surfacing this as a toast on every load would be
      // noise, it only matters if every endpoint fails for days in a row.
      console.warn(`Live USD→INR rate unavailable from ${url}, trying next fallback if any.`, err);
    }
  }
  return currentRate;
}

// ---- the rate on a given day (decision Dec 31 2026) ----
// £ / € invoices are converted to USD at the ECB rate of the INVOICE DATE. Frankfurter keeps every past day's rate; a
// weekend or holiday returns the last working day before it. A date still in the future has no rate yet, so the latest
// one is returned with `estimated: true` (the invoice is re-priced at its own day's rate once that day arrives).
// Returns { rate, date, estimated } — `date` is the day the rate is actually for.
const dayRateCache = {};
export async function fetchRateOn(from, to, isoDate, today) {
  if (from === to) return { rate: 1, date: isoDate, estimated: false };
  const future = !isoDate || (today && isoDate > today);
  const key = `${from}-${to}-${future ? "latest" : isoDate}`;
  if (dayRateCache[key]) return dayRateCache[key];
  const path = future ? "latest" : isoDate;
  let lastErr = null;
  for (const host of ["https://api.frankfurter.dev/v1", "https://api.frankfurter.app"]) {
    try {
      const res = await fetch(`${host}/${path}?from=${from}&to=${to}`);
      if (!res.ok) throw new Error(`rate fetch failed (${res.status})`);
      const data = await res.json();
      const rate = data?.rates?.[to];
      if (rate && Number.isFinite(rate)) {
        const out = { rate, date: data.date || isoDate, estimated: future };
        dayRateCache[key] = out;
        return out;
      }
    } catch (err) { lastErr = err; }
  }
  throw new Error(`Couldn't get the ${from}→${to} rate${future ? "" : ` for ${isoDate}`} — check the connection and try again. (${lastErr?.message || "no rate"})`);
}
