// Client-side arithmetic on the cached matrices. All of it is linear algebra on the
// bundle (E, L, X5, occupancy); the optimisation itself runs in scipy (serve.py) or,
// when that server is not running, is read from the plans precomputed by the pipeline.

export const MODES = [
  { id: 'mass', label: 'Mass first', lam: 0.5, note: 'Prevent the most tonnes for the budget, ignoring where they go.' },
  { id: 'wildlife', label: 'Turtles first', lam: 1.0, note: 'Maximise the mean reduction across the three turtle populations.' },
  { id: 'reef', label: 'Reefs first', lam: 0.0, note: 'Maximise the mean reduction across reef footprints.' },
  { id: 'balanced', label: 'Balanced', lam: null, note: 'Weighted mix of the turtle and reef objectives; set the weight below.' },
  { id: 'maxmin', label: 'Max–min', lam: 0.5, note: 'Raise whichever group is doing worse, turtles or reefs, as high as possible.' },
];

const idx = (D, q, r) => q * D.R + r;

/** Exposure time series (5-day bins on the recurring year) for receptor r, with optional allocation y. */
export function receptorSeries(D, r, y = null) {
  const out = new Float64Array(D.nb);
  for (let q = 0; q < D.Q; q++) {
    const w = D.E[q] - (y ? y[q] : 0);
    if (w <= 0) continue;
    const base = (q * D.R + r) * D.nb;
    for (let b = 0; b < D.nb; b++) out[b] += w * D.X5[base + b];
  }
  return out;
}

/** Baseline exposure R_r = Σ_q w_q L[q,r]. */
export function exposureOf(D, r, w = D.E) {
  let s = 0;
  for (let q = 0; q < D.Q; q++) s += w[q] * D.L[idx(D, q, r)];
  return s;
}

/** Attribution for receptor r: shares by source, by source×month, by country. */
export function attribution(D, r, w = D.E) {
  const bySrc = new Float64Array(D.S);
  const srcMonth = Array.from({ length: D.S }, () => new Float64Array(12));
  let tot = 0;
  for (let q = 0; q < D.Q; q++) {
    const v = w[q] * D.L[idx(D, q, r)];
    bySrc[D.srcOf[q]] += v; srcMonth[D.srcOf[q]][D.monthOf[q]] += v; tot += v;
  }
  return { tot, bySrc, srcMonth, share: Array.from(bySrc, (v) => (tot > 0 ? v / tot : NaN)) };
}

/** Lag histogram (fraction of exposure by days since release) for receptor r. */
export function lagHist(D, r, w = D.E) {
  const nbins = D.model.files.lag_q.shape[2];
  const h = new Float64Array(nbins);
  for (let q = 0; q < D.Q; q++) {
    const base = (q * D.R + r) * nbins;
    for (let b = 0; b < nbins; b++) h[b] += w[q] * D.lagQ[base + b];
  }
  const s = h.reduce((a, b) => a + b, 0);
  return s > 0 ? Array.from(h, (v) => v / s) : null;
}

/** Evaluate an allocation y on the objective receptors, mirroring optimize.evaluate in Python. */
export function evaluatePlan(D, y, lam = 0.5) {
  const o = D.model.optimization;
  const red = o.objective_receptors.map((id, k) => {
    const r = D.objIdx[k];
    const B = o.B[k];
    if (!(B > 0)) return NaN;
    let a = 0;
    for (let q = 0; q < D.Q; q++) a += y[q] * D.L[idx(D, q, r)];
    return a / B;
  });
  const mean = (grp) => {
    const v = red.filter((x, k) => o.objective_groups[k] === grp && Number.isFinite(x));
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  };
  const Jw = mean('wildlife'), Jr = mean('reef');
  const prevented = y.reduce((a, b) => a + b, 0);
  return {
    y, red, J_wildlife: Jw, J_reef: Jr, J_balanced: lam * Jw + (1 - lam) * Jr,
    prevented_tonnes: prevented, residual_tonnes: D.E.reduce((a, b) => a + b, 0) - prevented,
    cost: planCost(D, y),
    excluded: o.objective_receptors.filter((_, k) => !(o.B[k] > 0)),
  };
}

/** Resource used by y under the convex tiers (cheapest tonnes first within each cohort). */
export function planCost(D, y) {
  const tiers = D.model.optimization.config.tiers;
  let c = 0;
  for (let q = 0; q < D.Q; q++) {
    let left = y[q];
    for (const [share, cost] of tiers) {
      const take = Math.min(left, share * D.E[q]);
      c += take * cost; left -= take;
      if (left <= 1e-9) break;
    }
  }
  return c;
}

/** Precomputed plan nearest to the requested settings (API offline fallback). */
export function precomputedPlan(D, mode, budget, lam) {
  const o = D.model.optimization;
  const b = o.budgets.reduce((best, x) => (Math.abs(x - budget) < Math.abs(best - budget) ? x : best), o.budgets[0]);
  const m = MODES.find((x) => x.id === mode);
  const l = m.lam ?? Math.round(lam * 10) / 10;
  const key = `${mode}|${l.toFixed(1)}|${b.toFixed(0)}`;
  const y = D.plans[key];
  return y ? { key, budget: b, lam: l, y: Float64Array.from(y) } : { key, budget: b, lam: l, y: null };
}

/** Floating plastic by cell for one calendar month (mean tonnes), optionally for one source. */
export function monthDensity(D, month, source = -1) {
  const out = new Float32Array(D.nCells);
  const { m, c, s, v } = D.geo;
  for (let i = 0; i < m.length; i++) {
    if (m[i] !== month) continue;
    if (source >= 0 && s[i] !== source) continue;
    out[c[i]] += v[i];
  }
  return out;
}

/** Annual-mean floating plastic by cell for cohort weights w (baseline: w = E; plan: E - y). */
export function annualDensity(D, w) {
  const out = new Float32Array(D.nCells);
  const { q, c, v } = D.occ;
  for (let i = 0; i < q.length; i++) out[c[i]] += w[q[i]] * v[i];
  return out;
}

// ------------------------------------------------------------ optimiser API (serve.py)
let apiState = null;
export async function apiAvailable() {
  if (apiState !== null) return apiState;
  // The live optimiser only runs beside a local copy (serve.py). A static host has none,
  // so skip the probe there rather than log a 404 for every visitor.
  if (!/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return (apiState = false);
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 1500);
    const r = await fetch('api/health', { signal: ctl.signal });
    clearTimeout(t);
    apiState = r.ok && (await r.json()).ok === true;
  } catch { apiState = false; }
  return apiState;
}

export async function solveRemote(req) {
  const r = await fetch('api/optimize', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(req),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || `optimiser returned HTTP ${r.status}`);
  return j;
}

// ------------------------------------------------------------ conventional benchmarks (mirror optimize.py)
/** Heuristic: fund cohorts in order of baseline mass, cheapest tier first, until the budget is spent. */
export function largestEmitters(D, budget) {
  const { tiers, preventable_fraction: alpha } = D.model.optimization.config;
  const y = new Float64Array(D.Q); let left = budget;
  const order = Array.from(D.E, (_, q) => q).sort((a, b) => D.E[b] - D.E[a] || a - b);
  for (const [share, cost] of tiers) {
    for (const q of order) {
      const cap = Math.min(share * D.E[q], alpha * D.E[q] - y[q]);
      const take = Math.min(cap, left / cost);
      if (take <= 0) continue;
      y[q] += take; left -= take * cost;
      if (left <= 1e-12) return y;
    }
  }
  return y;
}

/** Uniform proportional prevention: the same share of every cohort, cheapest tier first. */
export function proportional(D, budget) {
  const { tiers } = D.model.optimization.config;
  const y = new Float64Array(D.Q); let left = budget;
  const tot = D.E.reduce((a, b) => a + b, 0);
  for (const [share, cost] of tiers) {
    const need = share * tot * cost; const f = need > 0 ? Math.min(1, left / need) : 0;
    for (let q = 0; q < D.Q; q++) y[q] += f * share * D.E[q];
    left -= f * need; if (left <= 1e-12) break;
  }
  return y;
}

export async function paretoRemote(budget) {
  const r = await fetch('api/pareto', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ budget }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// ---------------------------------------------------------------- encounter timing (from X5)
const MONTH_LEN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // 2012, the recurring model year
export const MONTH_START = MONTH_LEN.reduce((a, d, i) => (a.push(i ? a[i - 1] + MONTH_LEN[i - 1] : 0), a), []);
export const monthOfDay = (doy) => { const d = ((doy % 366) + 366) % 366; let m = 11; while (MONTH_START[m] > d) m--; return m; };

/** Exposure that occurs in each calendar month at receptor r (5-day bins assigned by start day). */
export function exposureByMonth(D, r, y = null) {
  const s = receptorSeries(D, r, y); const out = new Float64Array(12);
  const bd = D.model.calendar.bin_days;
  for (let b = 0; b < s.length; b++) out[monthOfDay(b * bd)] += s[b];
  return out;
}

/** Exposure occurring in month m at receptor r, split by the month the plastic left a river and by source. */
export function encounterBreakdown(D, r, m) {
  const bd = D.model.calendar.bin_days; const bins = [];
  for (let b = 0; b < D.nb; b++) if (monthOfDay(b * bd) === m) bins.push(b);
  const byEm = new Float64Array(12); const bySrc = new Float64Array(D.S); let tot = 0;
  for (let q = 0; q < D.Q; q++) {
    const base = (q * D.R + r) * D.nb; let x = 0;
    for (const b of bins) x += D.X5[base + b];
    x *= D.E[q]; if (!(x > 0)) continue;
    byEm[D.monthOf[q]] += x; bySrc[D.srcOf[q]] += x; tot += x;
  }
  return { tot, byEm, bySrc };
}

/** Per-source median transport time (days from river to exposure) at receptor r, from lag_q. */
export function sourceLags(D, r) {
  const nb = D.model.files.lag_q.shape[2]; const bw = 5;
  const h = Array.from({ length: D.S }, () => new Float64Array(nb));
  for (let q = 0; q < D.Q; q++) {
    const base = (q * D.R + r) * nb; const w = D.E[q] * D.L[q * D.R + r]; if (!(w > 0)) continue;
    for (let b = 0; b < nb; b++) h[D.srcOf[q]][b] += w * D.lagQ[base + b];
  }
  return h.map((x) => { const s = x.reduce((a, b) => a + b, 0); if (!(s > 0)) return null; let c = 0; for (let b = 0; b < nb; b++) { c += x[b]; if (c >= s / 2) return (b + 0.5) * bw; } return null; });
}

/** Stored sample tracks that enter any of the given cells; first day of entry. */
export function tracksReaching(D, cellSet) {
  const out = [];
  for (let k = 0; k < D.nTracks; k++) {
    const base = k * D.H1 * 2;
    for (let d = 0; d < D.H1; d++) {
      const lon = D.tracks[base + 2 * d]; if (!Number.isFinite(lon)) continue;
      const c = D.cellOf(lon, D.tracks[base + 2 * d + 1]);
      if (c >= 0 && cellSet.has(c)) { out.push({ k, day: d, src: D.srcOf[D.model.transport.track_meta[k][0]] }); break; }
    }
  }
  return out;
}
