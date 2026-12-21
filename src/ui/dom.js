import { C } from '../viz/palette.js';

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const MON = MONTHS.map((m) => m.slice(0, 3));

/** h('div.class#id', {attrs}, ...children) */
export function h(tag, attrs = {}, ...kids) {
  const [, name, rest] = tag.match(/^([a-z0-9-]+)(.*)$/i);
  const el = document.createElement(name);
  (rest.match(/[.#][^.#]+/g) || []).forEach((t) => (t[0] === '.' ? el.classList.add(t.slice(1)) : (el.id = t.slice(1))));
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  return el;
}

const fmt0 = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 0 });
export const num = (x) => (Number.isFinite(x) ? fmt0.format(x) : '—');
export const pct = (x, d = 0) => (Number.isFinite(x) ? `${(x * 100).toFixed(d)}%` : '—');
export function pctSmart(x) {
  if (!Number.isFinite(x)) return '—';
  const v = x * 100;
  if (v === 0) return '0%';
  if (Math.abs(v) < 0.1) return '<0.1%';
  return `${Math.abs(v) < 10 ? v.toFixed(1) : Math.round(v)}%`;
}
/** Significant-figure formatting for model quantities (never more precision than the model supports). */
export function sig(x, n = 2) {
  if (!Number.isFinite(x)) return '—';
  if (x === 0) return '0';
  const a = Math.abs(x);
  if (a >= 1000) return fmt0.format(x);
  if (a < 1e-3) return x.toExponential(n - 1).replace('e', '×10^').replace(/\^(-?\d+)/, (_, e) => `${supers(e)}`);
  return Number(x.toPrecision(n)).toString();
}
const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
const supers = (s) => [...String(s)].map((c) => SUP[c] ?? c).join('');

export function dayLabel(doy, year = 2012) {
  const d = new Date(Date.UTC(year, 0, 1 + ((doy % 366) + 366) % 366));
  return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`;
}

/** Legend glyphs drawn like the map marks. */
export function glyph(kind, w = 38, hgt = 14) {
  const y = hgt / 2;
  const svg = {
    density: `<rect x="2" y="2" width="8" height="10" fill="#8A5A0C"/><rect x="11" y="2" width="8" height="10" fill="#D38E11"/><rect x="20" y="2" width="8" height="10" fill="#F1C76A"/><rect x="29" y="2" width="8" height="10" fill="#FBF0CF"/>`,
    currents: `<path d="M3 ${y} q 9 -6 17 0 t 16 0" stroke="${C.current}" stroke-width="1.2" fill="none" stroke-dasharray="3 5" stroke-linecap="round"/>`,
    tracks: `<path d="M3 ${y + 3} q 8 -7 16 -2 t 16 -3" stroke="${C.plastic}" stroke-width="1.2" fill="none" opacity=".7"/><circle cx="34" cy="${y - 2}" r="2" fill="#F6D58C"/>`,
    sources: `<circle cx="19" cy="${y}" r="4.8" fill="${C.abyss}" stroke="${C.plastic}" stroke-width="1.4"/>`,
    reefs: `<path d="M6 10 q4 -8 9 -4 q5 -6 9 1 q6 -3 8 4 z" fill="${C.coral}" opacity=".8" stroke="${C.coral}"/>`,
    turtles: `<rect x="4" y="2" width="30" height="10" fill="${C.turtle2}" opacity=".3" stroke="${C.turtle2}" stroke-width="1.1"/>`,
    prevented: `<circle cx="19" cy="${y}" r="5" fill="${C.abyss}" stroke="${C.plastic}" stroke-width="1.3"/><path d="M19 ${y} L19 ${y - 4} A4 4 0 0 1 22.8 ${y + 1.2} Z" fill="${C.prevented}"/>`,
  }[kind] || '';
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('width', w); el.setAttribute('height', hgt); el.setAttribute('viewBox', `0 0 38 ${hgt}`);
  el.setAttribute('aria-hidden', 'true'); el.classList.add('glyph');
  el.innerHTML = svg;
  return el;
}

/** Shared chart tooltip: any element with data-tip shows it on hover/focus. */
export function bindTips(root, tipEl) {
  const show = (e) => {
    const t = e.target.closest('[data-tip]'); if (!t || !root.contains(t)) { tipEl.hidden = true; return; }
    tipEl.innerHTML = t.getAttribute('data-tip'); tipEl.hidden = false;
    const r = (e.clientX != null && e.type !== 'focusin') ? { x: e.clientX, y: e.clientY } : (() => { const b = t.getBoundingClientRect(); return { x: b.right, y: b.top }; })();
    const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
    tipEl.style.left = `${Math.min(window.innerWidth - tw - 8, r.x + 14)}px`;
    tipEl.style.top = `${Math.max(8, Math.min(window.innerHeight - th - 8, r.y - th - 10))}px`;
  };
  root.addEventListener('pointermove', show);
  root.addEventListener('focusin', show);
  root.addEventListener('pointerleave', () => { tipEl.hidden = true; });
  root.addEventListener('focusout', () => { tipEl.hidden = true; });
}
