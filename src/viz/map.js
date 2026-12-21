// RegionMap: an equal-area regional atlas map of the modelled domain with pan/zoom.
//   geo  canvas: sea, graticule, land, outside-domain veil      (redrawn when the view moves)
//   data canvas: density, habitat, reefs, sources, tracks        (redrawn when view or data change)
//   fx   canvas: animated currents and particle heads            (every frame)
// Layers are plain objects: { data?(ctx, v), fx?(ctx, v, now, dt), enabled? }.

import { C } from './palette.js';
import { fixWinding } from '../data/bundle.js';

const d3 = window.d3;

export class RegionMap {
  constructor(el, { land50, land110, domain }) {
    this.el = el; this.land50 = land50; this.land110 = land110; this.domain = domain;
    this.layers = []; this.listeners = {};
    this.k = 1; this.tx = 0; this.ty = 0;           // zoom transform on top of the fitted projection
    this.inset = { left: 0, bottom: 0, top: 0 };
    this.compare = null;
    this.dirtyGeo = true; this.dirtyData = true;
    const d = domain;
    this.domainRing = { type: 'Polygon', coordinates: [densify([[d.lon_min, d.lat_min], [d.lon_max, d.lat_min], [d.lon_max, d.lat_max], [d.lon_min, d.lat_max], [d.lon_min, d.lat_min]])] };
    this.viewRing = { type: 'Polygon', coordinates: [densify([[d.lon_min - 6, d.lat_min - 4], [d.lon_max + 6, d.lat_min - 4], [d.lon_max + 6, d.lat_max + 4], [d.lon_min - 6, d.lat_max + 4], [d.lon_min - 6, d.lat_min - 4]])] };
    this.graticule = d3.geoGraticule().step([5, 5]).extent([[d.lon_min - 20, d.lat_min - 10], [d.lon_max + 20, d.lat_max + 10]])();
    this.base = d3.geoConicEqualArea().parallels([12, 38]).rotate([65, 0]).center([0, 25]);

    this.canvases = ['geo', 'data', 'fx'].map((name) => {
      const c = document.createElement('canvas');
      c.className = `map-canvas map-${name}`;
      c.setAttribute('aria-hidden', 'true');
      el.appendChild(c);
      return c;
    });
    [this.cGeo, this.cData, this.cFx] = this.canvases;
    this.gGeo = this.cGeo.getContext('2d'); this.gData = this.cData.getContext('2d'); this.gFx = this.cFx.getContext('2d');
    this._resize();
    new ResizeObserver(() => this._resize()).observe(el);
    this._bindPointer();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  on(evt, fn) { (this.listeners[evt] ||= []).push(fn); }
  emit(evt, ...a) { (this.listeners[evt] || []).forEach((f) => f(...a)); }
  addLayer(l) { this.layers.push(l); this.invalidate(); return l; }
  invalidate() { this.dirtyData = true; }
  invalidateAll() { this.dirtyGeo = true; this.dirtyData = true; }
  setInset(i) { Object.assign(this.inset, i); this._fit(); }
  setCompare(c) { this.compare = c; this.invalidate(); }

  _fit() {
    const pad = this.w < 600 ? 8 : 26;
    const x0 = this.inset.left + pad, y0 = this.inset.top + pad + 14;
    const x1 = this.w - pad, y1 = this.h - this.inset.bottom - pad;
    this.base.fitExtent([[x0, y0], [Math.max(x0 + 10, x1), Math.max(y0 + 10, y1)]], this.domainRing);
    this.s0 = this.base.scale(); this.t0 = this.base.translate();
    this.invalidateAll();
  }

  _resize() {
    const r = this.el.getBoundingClientRect();
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    for (const c of this.canvases) {
      c.width = Math.round(this.w * this.dpr); c.height = Math.round(this.h * this.dpr);
      c.style.width = `${this.w}px`; c.style.height = `${this.h}px`;
    }
    this._fit();
    this.emit('resize');
  }

  _view() {
    const p = d3.geoConicEqualArea().parallels([12, 38]).rotate([65, 0]).center([0, 25])
      .scale(this.s0 * this.k).translate([this.t0[0] * this.k + this.tx, this.t0[1] * this.k + this.ty])
      .clipExtent([[-10, -10], [this.w + 10, this.h + 10]]).precision(0.3);
    const out = [0, 0];
    return {
      projection: p, w: this.w, h: this.h, dpr: this.dpr, k: this.k, moving: this.moving, compare: this.compare,
      project: (lon, lat) => { const q = p([lon, lat]); if (!q) return null; out[0] = q[0]; out[1] = q[1]; return out; },
      pathFor: (ctx) => d3.geoPath(p, ctx),
    };
  }

  _prep(ctx) { ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, this.w, this.h); }

  _drawGeo(v) {
    const ctx = this.gGeo; this._prep(ctx);
    const path = v.pathFor(ctx);
    ctx.fillStyle = C.abyss; ctx.fillRect(0, 0, this.w, this.h);
    ctx.beginPath(); path(this.viewRing); ctx.fillStyle = '#0A2030'; ctx.fill();
    ctx.beginPath(); path(this.domainRing); ctx.fillStyle = C.ocean; ctx.fill();
    ctx.beginPath(); path(this.graticule); ctx.strokeStyle = C.graticule; ctx.lineWidth = 0.6; ctx.stroke();
    ctx.beginPath(); path(v.moving ? this.land110 : this.land50);
    ctx.fillStyle = C.land; ctx.fill(); ctx.strokeStyle = C.coast; ctx.lineWidth = 0.5; ctx.stroke();
    // modelled-domain frame
    ctx.beginPath(); path(this.domainRing);
    ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(236,229,213,.45)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
    const tl = v.project(this.domain.lon_min, this.domain.lat_max);
    if (tl) {
      ctx.font = 'italic 13px Newsreader, Georgia, serif'; ctx.fillStyle = 'rgba(236,229,213,.62)';
      ctx.textBaseline = 'bottom'; ctx.fillText('Modelled region, OSCAR currents of 2012', tl[0] + 4, tl[1] - 4);
    }
    // sea names
    ctx.font = `italic ${Math.round(12 + 2 * Math.min(2, this.k - 1))}px Newsreader, Georgia, serif`;
    ctx.fillStyle = 'rgba(167,182,189,.46)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0.12em';
    for (const [name, lon, lat] of [['Gulf of Mexico', -90.5, 25.2], ['Caribbean Sea', -75, 14.6], ['North Atlantic Ocean', -52, 33], ['Sargasso Sea', -63, 28.3]]) {
      const p = v.project(lon, lat); if (p) ctx.fillText(name, p[0], p[1]);
    }
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.textAlign = 'start';
  }

  _loop(now) {
    const dt = this._last ? Math.min(0.05, (now - this._last) / 1000) : 0;
    this._last = now;
    const v = this._view();
    this.lastView = v;
    if (this.dirtyGeo) { this._drawGeo(v); this.dirtyGeo = false; this.dirtyData = true; }
    if (this.dirtyData) {
      this._prep(this.gData);
      for (const l of this.layers) if (l.data && l.enabled !== false) { this.gData.save(); l.data(this.gData, v); this.gData.restore(); }
      this.dirtyData = false;
    }
    this._prep(this.gFx);
    for (const l of this.layers) if (l.fx && l.enabled !== false) { this.gFx.save(); l.fx(this.gFx, v, now, dt); this.gFx.restore(); }
    requestAnimationFrame(this._loop);
  }

  invert(x, y) { const p = (this.lastView || this._view()).projection.invert([x, y]); return p && Number.isFinite(p[0]) ? p : null; }

  zoomAt(factor, x = this.w / 2 + this.inset.left / 2, y = this.h / 2) {
    const k1 = Math.max(1, Math.min(10, this.k * factor));
    const f = k1 / this.k;
    this.tx = x - (x - this.tx) * f; this.ty = y - (y - this.ty) * f; this.k = k1;
    this._clamp(); this._moved();
  }

  /** Animate so that [lon, lat] sits at the centre of the free area at zoom k (screen = k*base(p) + t). */
  flyTo([lon, lat], k = 2.4, ms = 900) {
    const k0 = this.k, tx0 = this.tx, ty0 = this.ty;
    const cx = this.inset.left + (this.w - this.inset.left) / 2, cy = this.inset.top + (this.h - this.inset.top - this.inset.bottom) / 2;
    const bp = this.base([lon, lat]);
    const sx0 = bp[0] * k0 + tx0, sy0 = bp[1] * k0 + ty0;
    const start = performance.now();
    const step = (now) => {
      const e = Math.min(1, (now - start) / ms); const s = e < 0.5 ? 4 * e * e * e : 1 - (-2 * e + 2) ** 3 / 2;
      this.k = k0 + (k - k0) * s;
      this.tx = sx0 + (cx - sx0) * s - bp[0] * this.k; this.ty = sy0 + (cy - sy0) * s - bp[1] * this.k;
      this._clamp(); this.moving = e < 1; this.invalidateAll();
      if (e < 1) requestAnimationFrame(step); else this.emit('view');
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) step(start + ms); else requestAnimationFrame(step);
  }

  reset() { this.k = 1; this.tx = 0; this.ty = 0; this._moved(); }

  _clamp() {
    // keep the domain on screen
    const k = this.k;
    const minTx = this.w * 0.5 - this.w * k, maxTx = this.w * 0.5;
    const minTy = this.h * 0.5 - this.h * k, maxTy = this.h * 0.5;
    if (k <= 1.0001) { this.tx = 0; this.ty = 0; return; }
    this.tx = Math.max(minTx, Math.min(maxTx, this.tx));
    this.ty = Math.max(minTy, Math.min(maxTy, this.ty));
  }

  _moved() {
    this.moving = true; this.invalidateAll();
    clearTimeout(this._mt);
    this._mt = setTimeout(() => { this.moving = false; this.invalidateAll(); }, 160);
    this.emit('view');
  }

  _bindPointer() {
    const el = this.cFx;
    el.style.touchAction = 'none';
    const pts = new Map();
    let moved = 0, startDist = 0, startK = 1;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0;
      if (pts.size === 2) { const [a, b] = [...pts.values()]; startDist = Math.hypot(a[0] - b[0], a[1] - b[1]); startK = this.k; }
    });
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect();
      if (!pts.has(e.pointerId)) { this.emit('hover', this.invert(e.clientX - r.left, e.clientY - r.top), e.clientX - r.left, e.clientY - r.top); return; }
      const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.zoomAt((startK * d / (startDist || d)) / this.k, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top);
        return;
      }
      const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved < 3 || this.k <= 1.0001) return;
      this.tx += dx; this.ty += dy; this._clamp(); this._moved();
      this.emit('hover', null);
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      if (pts.size === 0 && moved < 5 && e.type === 'pointerup') {
        const r = el.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
        this.emit('click', this.invert(x, y), x, y);
      }
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => this.emit('hover', null));
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      this.zoomAt(Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }

  handleKey(e) {
    const s = 40;
    const m = { ArrowLeft: [s, 0], ArrowRight: [-s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] };
    if (m[e.key] && this.k > 1) { e.preventDefault(); this.tx += m[e.key][0]; this.ty += m[e.key][1]; this._clamp(); this._moved(); return true; }
    if (e.key === '+' || e.key === '=') { this.zoomAt(1.3); return true; }
    if (e.key === '-' || e.key === '_') { this.zoomAt(1 / 1.3); return true; }
    if (e.key === '0') { this.reset(); return true; }
    return false;
  }
}

function densify(ring, step = 1) {
  const out = [];
  for (let i = 0; i < ring.length - 1; i++) {
    const [a, b] = [ring[i], ring[i + 1]];
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / step));
    for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  out.push(ring[ring.length - 1]);
  return fixWinding(out);
}
