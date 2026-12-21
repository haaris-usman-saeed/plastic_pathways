// Small SVG charts for the column. Thin marks, recessive axes, one y-scale each,
// hover text through data-tip (see bindTips). Colours keep their map meaning.
import { C, rgba } from '../viz/palette.js';
import { MON, sig, pct, num, dayLabel } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';
function svg(w, hgt, cls = 'chart') {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', `0 0 ${w} ${hgt}`); s.setAttribute('width', '100%'); s.classList.add(cls);
  s.setAttribute('role', 'img');
  return s;
}
function el(name, attrs, parent) {
  const e = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const MONTH_START = [0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366]; // 2012 (leap)

/**
 * Exposure through the recurring year in 5-day bins.
 * base, plan: Float64Array(nb); known: bool[366]; windows: [{start_day,end_day,n_days}]
 */
export function exposureTimeline({ base, plan = null, known, windows = [], units, label }) {
  const W = 328, H = 150, m = { l: 6, r: 6, t: 12, b: 22 };
  const nb = base.length, iw = W - m.l - m.r, ih = H - m.t - m.b;
  const s = svg(W, H); s.setAttribute('aria-label', label);
  const x = (day) => m.l + (day / 366) * iw;
  const mx = Math.max(...base, ...(plan || [0])) || 1;
  const y = (v) => m.t + ih - (v / mx) * ih;
  // unknown periods (no habitat information): hatched
  const defs = el('defs', {}, s);
  const pat = el('pattern', { id: 'unk', width: 5, height: 5, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' }, defs);
  el('line', { x1: 0, y1: 0, x2: 0, y2: 5, stroke: rgba(C.salt, 0.16), 'stroke-width': 1.4 }, pat);
  let d = 0;
  while (d < 366) {
    if (!known[d]) { let e = d; while (e < 366 && !known[e]) e++; el('rect', { x: x(d), y: m.t, width: x(e) - x(d), height: ih, fill: 'url(#unk)' }, s); d = e; } else d++;
  }
  // CCW bands
  for (const w of windows) {
    const segs = w.end_day >= w.start_day ? [[w.start_day, w.end_day + 1]] : [[w.start_day, 366], [0, w.end_day + 1]];
    for (const [a, b] of segs) {
      el('rect', { x: x(a), y: m.t - 6, width: Math.max(1.5, x(b) - x(a)), height: ih + 6, fill: rgba(C.exposure, 0.16), 'data-tip': `<b>Critical window</b><br>${dayLabel(w.start_day)} – ${dayLabel(w.end_day)} (${w.n_days} days)<br><span class="t-sub">exposure above this receptor’s 90th percentile</span>` }, s);
      el('rect', { x: x(a), y: m.t - 6, width: Math.max(1.5, x(b) - x(a)), height: 2, fill: C.exposure }, s);
    }
  }
  // month ticks
  for (let k = 0; k < 12; k++) {
    el('line', { x1: x(MONTH_START[k]), x2: x(MONTH_START[k]), y1: m.t + ih, y2: m.t + ih + 4, stroke: rgba(C.salt, 0.3) }, s);
    const t = el('text', { x: x((MONTH_START[k] + MONTH_START[k + 1]) / 2), y: H - 6, 'text-anchor': 'middle', class: 'ax' }, s); t.textContent = MON[k][0];
  }
  el('line', { x1: m.l, x2: W - m.r, y1: m.t + ih, y2: m.t + ih, stroke: rgba(C.salt, 0.3) }, s);
  const area = (arr) => {
    let p = `M${x(0)},${y(0)}`;
    for (let b = 0; b < nb; b++) { const a = b * 5, e = Math.min(366, a + 5); p += `L${x(a)},${y(arr[b])}L${x(e)},${y(arr[b])}`; }
    return `${p}L${x(366)},${y(0)}Z`;
  };
  el('path', { d: area(base), fill: rgba(C.exposure, 0.55), stroke: C.exposure, 'stroke-width': 1 }, s);
  if (plan) el('path', { d: area(plan), fill: rgba(C.prevented, 0.0), stroke: C.salt, 'stroke-width': 1.4, 'stroke-dasharray': '3 2' }, s);
  // hover targets
  for (let b = 0; b < nb; b++) {
    const a = b * 5;
    el('rect', { x: x(a), y: m.t, width: x(Math.min(366, a + 5)) - x(a), height: ih, fill: 'transparent', 'data-tip':
      `<b>${dayLabel(a)} – ${dayLabel(Math.min(365, a + 4))}</b><br>${known[a] ? `${sig(base[b])} ${esc(units)}${plan ? `<br>with plan: ${sig(plan[b])}` : ''}` : 'habitat use unknown in this period'}` }, s);
  }
  return s;
}

/** Horizontal share bars (HTML) — rows: {label, sub, value, share, color, onClick, selected} */
export function shareBars(rows, { max = null } = {}) {
  const ul = document.createElement('ul'); ul.className = 'bars';
  const mx = max ?? Math.max(...rows.map((r) => r.share || 0), 1e-9);
  for (const r of rows) {
    const li = document.createElement('li');
    const btn = document.createElement(r.onClick ? 'button' : 'div');
    btn.className = 'bar-row'; if (r.selected) btn.classList.add('is-sel');
    if (r.onClick) { btn.type = 'button'; btn.addEventListener('click', r.onClick); }
    btn.innerHTML = `<span class="bl">${esc(r.label)}${r.sub ? `<small>${esc(r.sub)}</small>` : ''}</span><span class="bv num">${r.text ?? pct(r.share, 1)}</span><span class="bt"><i style="width:${Math.max(0.5, (r.share / mx) * 100)}%;background:${r.color || C.plastic}"></i></span>`;
    btn.setAttribute('data-tip', r.tip || `<b>${esc(r.label)}</b><br>${r.text ?? pct(r.share, 1)}`);
    li.appendChild(btn); ul.appendChild(li);
  }
  return ul;
}

/** Rows × 12 months heatmap. values[r][m] ≥ 0. */
export function monthHeatmap({ rows, values, color = C.plastic, tip, label, colLabels = MON.map((x) => x[0]) }) {
  const cw = 20, rh = 15, lw = 118, top = 16;
  const W = lw + 12 * cw, H = top + rows.length * rh + 2;
  const s = svg(W, H); s.setAttribute('aria-label', label);
  let mx = 0; values.forEach((r) => r.forEach((v) => { if (v > mx) mx = v; }));
  colLabels.forEach((m, k) => { const t = el('text', { x: lw + k * cw + cw / 2, y: 10, 'text-anchor': 'middle', class: 'ax' }, s); t.textContent = m; });
  rows.forEach((name, i) => {
    const t = el('text', { x: lw - 6, y: top + i * rh + rh / 2 + 3.5, 'text-anchor': 'end', class: 'ax lab' }, s); t.textContent = name.length > 20 ? `${name.slice(0, 19)}…` : name;
    for (let k = 0; k < 12; k++) {
      const v = values[i][k];
      el('rect', { x: lw + k * cw + 1, y: top + i * rh + 1, width: cw - 2, height: rh - 2, rx: 1,
        fill: v > 0 ? rgba(color, 0.12 + 0.88 * Math.sqrt(v / (mx || 1))) : rgba(C.salt, 0.04),
        'data-tip': tip(i, k, v) }, s);
    }
  });
  return s;
}

/** Histogram of exposure by days since release. */
export function lagChart(hist, binDays, label) {
  const W = 328, H = 92, m = { l: 4, r: 4, t: 6, b: 18 };
  const s = svg(W, H); s.setAttribute('aria-label', label);
  const n = hist.length, bw = (W - m.l - m.r) / n, mx = Math.max(...hist) || 1;
  hist.forEach((v, i) => {
    const hh = (v / mx) * (H - m.t - m.b);
    el('rect', { x: m.l + i * bw + 0.5, y: H - m.b - hh, width: Math.max(1, bw - 1), height: Math.max(0, hh), fill: C.exposure, rx: 0.5 }, s);
    el('rect', { x: m.l + i * bw, y: m.t, width: bw, height: H - m.t - m.b, fill: 'transparent', 'data-tip': `${i * binDays}–${(i + 1) * binDays} days after release<br><b>${pct(v, 1)}</b> of exposure` }, s);
  });
  for (const d of [0, 30, 60, 90, 120, 150, 180]) {
    const t = el('text', { x: m.l + (d / binDays) * bw, y: H - 4, 'text-anchor': d === 0 ? 'start' : 'middle', class: 'ax' }, s); t.textContent = d === 0 ? '0 days' : d;
  }
  el('line', { x1: m.l, x2: W - m.r, y1: H - m.b, y2: H - m.b, stroke: rgba(C.salt, 0.3) }, s);
  return s;
}

/** Pareto scatter: turtles (x) vs reefs (y) reduction; marks: [{x,y,label,kind}] */
export function paretoChart({ front, marks, label }) {
  const W = 328, H = 228, m = { l: 36, r: 12, t: 12, b: 34 };
  const s = svg(W, H); s.setAttribute('aria-label', label);
  const all = [...front, ...marks].flatMap((p) => [p.x, p.y]).filter(Number.isFinite);
  const mx = Math.min(1, Math.max(0.1, ...all) * 1.1);
  const x = (v) => m.l + (v / mx) * (W - m.l - m.r), y = (v) => H - m.b - (v / mx) * (H - m.t - m.b);
  for (let t = 0; t <= mx + 1e-9; t += mx > 0.5 ? 0.2 : 0.1) {
    el('line', { x1: x(0), x2: x(mx), y1: y(t), y2: y(t), stroke: rgba(C.salt, t === 0 ? 0.3 : 0.07) }, s);
    const a = el('text', { x: m.l - 6, y: y(t) + 3.5, 'text-anchor': 'end', class: 'ax' }, s); a.textContent = pct(t);
    const b = el('text', { x: x(t), y: H - m.b + 14, 'text-anchor': 'middle', class: 'ax' }, s); b.textContent = pct(t);
  }
  const tx = el('text', { x: (m.l + W - m.r) / 2, y: H - 4, 'text-anchor': 'middle', class: 'ax' }, s); tx.textContent = 'Mean reduction, turtle populations';
  const ty = el('text', { x: 10, y: (m.t + H - m.b) / 2, 'text-anchor': 'middle', class: 'ax', transform: `rotate(-90 10 ${(m.t + H - m.b) / 2})` }, s); ty.textContent = 'Mean reduction, reefs';
  const fr = [...front].sort((a, b) => a.x - b.x);
  if (fr.length) el('path', { d: fr.map((p, i) => `${i ? 'L' : 'M'}${x(p.x)},${y(p.y)}`).join(''), fill: 'none', stroke: rgba(C.salt, 0.45), 'stroke-width': 1.2 }, s);
  for (const p of fr) el('circle', { cx: x(p.x), cy: y(p.y), r: 3, fill: C.abyss, stroke: C.salt2, 'stroke-width': 1.2, 'data-tip': `<b>Efficient plan</b> (${p.method}${p.lam != null ? `, turtle weight ${p.lam}` : ''})<br>turtles ${pct(p.x)}, reefs ${pct(p.y)}<br>${num(p.t)} t prevented` }, s);
  for (const p of marks) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const r = p.kind === 'current' ? 6 : 4.5;
    const c = el('circle', { cx: x(p.x), cy: y(p.y), r, fill: p.kind === 'current' ? C.prevented : C.abyss, stroke: p.kind === 'current' ? C.salt : C.plastic, 'stroke-width': 2, 'data-tip': `<b>${esc(p.label)}</b><br>turtles ${pct(p.x)}, reefs ${pct(p.y)}${p.t != null ? `<br>${num(p.t)} t prevented` : ''}` }, s);
    void c;
    if (p.tag) { const t = el('text', { x: x(p.x) + r + 4, y: y(p.y) + 4, class: 'ax lab' }, s); t.textContent = p.tag; }
  }
  return s;
}

/** Receptor reductions as bars on a shared 0–100% scale. rows: {label, value, group} */
export function reductionBars(rows, label) {
  const W = 328, rh = 17, lw = 150, H = rows.length * rh + 18;
  const s = svg(W, H); s.setAttribute('aria-label', label);
  const x = (v) => lw + v * (W - lw - 40);
  rows.forEach((r, i) => {
    const yy = i * rh;
    const t = el('text', { x: lw - 6, y: yy + 12, 'text-anchor': 'end', class: 'ax lab' }, s); t.textContent = r.label;
    el('rect', { x: lw, y: yy + 4, width: x(1) - lw, height: 9, fill: rgba(C.salt, 0.05) }, s);
    if (Number.isFinite(r.value)) {
      el('rect', { x: lw, y: yy + 4, width: Math.max(1, x(Math.max(0, r.value)) - lw), height: 9, fill: r.group === 'wildlife' ? C.turtle2 : C.coral, rx: 1 }, s);
      const v = el('text', { x: x(Math.max(0, r.value)) + 4, y: yy + 12, class: 'ax' }, s); v.textContent = pct(r.value);
    } else {
      const v = el('text', { x: lw + 4, y: yy + 12, class: 'ax' }, s); v.textContent = 'no modelled exposure';
    }
    el('rect', { x: 0, y: yy, width: W, height: rh, fill: 'transparent', 'data-tip': `<b>${esc(r.full || r.label)}</b><br>${Number.isFinite(r.value) ? `${pct(r.value, 1)} lower modelled exposure than baseline` : 'excluded: zero baseline exposure in the model'}` }, s);
  });
  for (const v of [0, 0.5, 1]) { const t = el('text', { x: x(v), y: H - 2, 'text-anchor': 'middle', class: 'ax' }, s); t.textContent = pct(v); }
  return s;
}
