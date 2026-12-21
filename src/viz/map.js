// EarthMap: the atlas Earth in three projections that share one camera {lon, lat, z}.
//   globe  orthographic, rotates under the pointer; idles in a slow spin until touched
//   world  Equal Earth, horizontal drag rotates longitude, so no ocean is cut at a fixed seam
//   region conic equal-area fitted to the modelled domain (the original atlas map)
// Canvases, bottom to top:
//   gl   EarthGL: basemap and gridded model fields, inverse-projected per pixel
//   geo  graticule, coastlines, labels, modelled-region frame        (when the camera moves)
//   data reefs, sources, tracks, outlines                             (when view or data change)
//   flow current tracers with fading trails                           (every frame)
//   fx   particle heads, reveals, linked-hover crosshair              (every frame)
// Panes: one camera drawn into one or two panes. 'swipe' clips two panes of the same rect
// (baseline | plan), 'split' places two linked maps side by side, an 'overview' pane shows the
// globe around the main camera. Layers are { id, data?, flow?, fx?, enabled } and are drawn per pane.

import { C, mapFont } from './palette.js';
import { EarthGL } from './earthgl.js';
import { fixWinding } from '../data/bundle.js';

const d3 = window.d3;
const RAD = Math.PI / 180;
const ZOOM = { globe: [0.8, 70], world: [0.85, 70], region: [0.6, 18] };
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const LABELS = [
  // [name, lon, lat, tier]  tier 0: ocean basins (planet scale), 1: seas, 2: straits, passages and features
  ['North Atlantic Ocean', -40, 37, 0], ['South Atlantic Ocean', -15, -28, 0], ['North Pacific Ocean', -155, 30, 0],
  ['South Pacific Ocean', -120, -30, 0], ['Indian Ocean', 78, -18, 0], ['Southern Ocean', 20, -62, 0], ['Arctic Ocean', 10, 84, 0],
  ['Gulf of Mexico', -90.5, 25.2, 1], ['Caribbean Sea', -75, 14.6, 1], ['Sargasso Sea', -63, 28.3, 1], ['Bay of Campeche', -94.0, 19.9, 2],
  ['Straits of Florida', -80.3, 24.0, 2], ['Yucatán Channel', -85.6, 21.7, 2], ['Windward Passage', -73.9, 20.1, 2],
  ['Mona Passage', -67.9, 18.2, 2], ['Cayman Trench', -80.5, 18.9, 2], ['Puerto Rico Trench', -66, 19.9, 2], ['Lesser Antilles', -60.4, 14.2, 2],
];

export class EarthMap {
  constructor(el, { land50, land110, domain }) {
    this.el = el; this.land50 = land50; this.land110 = land110; this.domain = domain;
    this.layers = []; this.listeners = {};
    this.inset = { left: 0, bottom: 0, top: 0, right: 0 };
    this.cam = { proj: 'globe', lon: -58, lat: 21, z: 1 };
    this.look = { basemap: 'bathymetric', relief: true, lighting: true, atmosphere: true };
    this.layout = 'single'; this.compareX = 0.62;
    this.paneSpecs = [{ id: 'main' }];
    this.glState = () => ({ sel: 0, opacity: { density: 0, habitat: 0, overlap: 0, coverage: 0, speed: 0, veil: 0.2 } });
    this.spin = !reduced();
    this.dirtyGeo = true; this.dirtyData = true; this.dirtyGL = true;
    const d = domain;
    this.domainRing = { type: 'Polygon', coordinates: [densify([[d.lon_min, d.lat_min], [d.lon_max, d.lat_min], [d.lon_max, d.lat_max], [d.lon_min, d.lat_max], [d.lon_min, d.lat_min]])] };
    this.domainCenter = [(d.lon_min + d.lon_max) / 2, (d.lat_min + d.lat_max) / 2];
    this._grat = new Map(); this._s0c = new Map();

    const mk = (name) => { const c = document.createElement('canvas'); c.className = `map-canvas map-${name}`; c.setAttribute('aria-hidden', 'true'); el.appendChild(c); return c; };
    const glc = mk('gl');
    this.gl = new EarthGL(glc);
    if (!this.gl.ok) { glc.remove(); this.gl = null; }
    this.cGeo = mk('geo'); this.cData = mk('data'); this.cFlow = mk('flow'); this.cFx = mk('fx');
    this.g2d = [this.cGeo, this.cData, this.cFlow, this.cFx];
    [this.gGeo, this.gData, this.gFlow, this.gFx] = this.g2d.map((c) => c.getContext('2d'));
    this._resize();
    new ResizeObserver(() => this._resize()).observe(el);
    this._bindPointer();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
  }

  // ------------------------------------------------------------------ events and state
  on(evt, fn) { (this.listeners[evt] ||= []).push(fn); }
  emit(evt, ...a) { (this.listeners[evt] || []).forEach((f) => f(...a)); }
  addLayer(l) { this.layers.push(l); this.invalidate(); return l; }
  invalidate() { this.dirtyData = true; this.dirtyGL = true; }
  invalidateAll() { this.dirtyGeo = true; this.dirtyData = true; this.dirtyGL = true; }
  setInset(i) { Object.assign(this.inset, i); this._s0c.clear(); this.invalidateAll(); this._viewChanged = true; this._clearFlow = true; }
  setLook(patch) {
    Object.assign(this.look, patch);
    if (this.gl && this.look.basemap === 'planetary') this.gl.loadPlanet().then(() => this.invalidateAll()).catch((e) => console.warn(e));
    this.invalidateAll();
  }
  setLayout(layout, specs, compareX = this.compareX) {
    this.layout = layout; this.paneSpecs = specs; this.compareX = compareX; this.invalidateAll(); this._clearFlow = true; this._viewChanged = true;
  }
  setCompare(x) { this.compareX = x; this.invalidateAll(); }
  get k() { return this.cam.z; }
  get proj() { return this.cam.proj; }

  freeArea() {
    const i = this.inset; return { x: i.left, y: i.top, w: Math.max(40, this.w - i.left - i.right), h: Math.max(40, this.h - i.top - i.bottom) };
  }

  panes() {
    const fa = this.freeArea(); const full = { x: 0, y: 0, w: this.w, h: this.h }; const S = this.paneSpecs;
    if (this.layout === 'swipe' && S.length > 1) {
      const xs = this.compareX * this.w;
      return [{ ...S[0], rect: fa, clip: { x: 0, y: 0, w: xs, h: this.h } }, { ...S[1], rect: fa, clip: { x: xs, y: 0, w: this.w - xs, h: this.h } }];
    }
    if (this.layout === 'split' && S.length > 1) {
      const gap = 2;
      if (fa.w < 620) {
        const hh = (fa.h - gap) / 2; const a = { x: fa.x, y: fa.y, w: fa.w, h: hh }, b = { x: fa.x, y: fa.y + hh + gap, w: fa.w, h: hh };
        return [{ ...S[0], rect: a, clip: { x: 0, y: 0, w: this.w, h: a.y + a.h } }, { ...S[1], rect: b, clip: { x: 0, y: b.y, w: this.w, h: this.h - b.y } }];
      }
      const hw = (fa.w - gap) / 2; const a = { x: fa.x, y: fa.y, w: hw, h: fa.h }, b = { x: fa.x + hw + gap, y: fa.y, w: hw, h: fa.h };
      return [{ ...S[0], rect: a, clip: { x: 0, y: 0, w: a.x + a.w, h: this.h } }, { ...S[1], rect: b, clip: { x: b.x, y: 0, w: this.w - b.x, h: this.h } }];
    }
    if (this.layout === 'overview' && S.length > 1) {
      const size = Math.min(148, fa.w * 0.25, fa.h * 0.3);
      const rect = { x: fa.x + 10, y: fa.w < 600 ? fa.y + 10 : fa.y + fa.h - size - 94, w: size, h: size };
      return [{ ...S[0], rect:fa, clip:full }, { ...S[1], rect, clip:rect }];
    }
    return [{ ...S[0], rect: fa, clip: full }];
  }
  paneAt(x, y) { const ps = this.panes(); return [...ps].reverse().find((p) => x >= p.clip.x && x < p.clip.x + p.clip.w && y >= p.clip.y && y < p.clip.y + p.clip.h) || ps[0]; }

  // ------------------------------------------------------------------ projections
  _factory(proj, lon, lat) {
    if (proj === 'globe') return d3.geoOrthographic().rotate([-lon, -lat]).clipAngle(90);
    if (proj === 'world') return d3.geoEqualEarth().rotate([-lon, 0]);
    return d3.geoConicEqualArea().parallels([12, 38]).center([0, 0]).rotate([65, 0]);
  }
  _s0(proj, rect) {
    const key = `${proj}|${Math.round(rect.w)}|${Math.round(rect.h)}`;
    if (!this._s0c.has(key)) {
      let s;
      if (proj === 'globe') s = 0.42 * Math.min(rect.w, rect.h);
      else if (proj === 'world') s = d3.geoEqualEarth().fitSize([rect.w * 0.94, rect.h * 0.92], { type: 'Sphere' }).scale();
      else s = this._factory('region').fitSize([rect.w * 0.94, rect.h * 0.9], this.domainRing).scale();
      this._s0c.set(key, s);
    }
    return this._s0c.get(key);
  }
  _cameraFor(pane) { return pane.kind === 'overview' ? { proj: 'globe', lon: this.cam.lon, lat: Math.max(-60, Math.min(60, this.cam.lat)), z: 0.95 } : this.cam; }
  _project(cam, rect) {
    const p = this._factory(cam.proj, cam.lon, cam.lat).scale(this._s0(cam.proj, rect) * cam.z).translate([0, 0]);
    const q = p([cam.lon, cam.lat]);
    return p.translate([rect.x + rect.w / 2 - q[0], rect.y + rect.h / 2 - q[1]]);
  }

  view(pane) {
    const cam = this._cameraFor(pane); const c = pane.clip;
    const p = this._project(cam, pane.rect).clipExtent([[c.x - 4, c.y - 4], [c.x + c.w + 4, c.y + c.h + 4]]).precision(0.4);
    const globe = cam.proj === 'globe';
    const cl = Math.cos(cam.lat * RAD); const cx = cl * Math.cos(cam.lon * RAD), cy = cl * Math.sin(cam.lon * RAD), cz = Math.sin(cam.lat * RAD);
    const visible = (lon, lat) => {
      if (!globe) return true;
      const a = lat * RAD, b = lon * RAD, ca = Math.cos(a);
      return ca * Math.cos(b) * cx + ca * Math.sin(b) * cy + Math.sin(a) * cz > 0.015;
    };
    const out = [0, 0];
    return {
      projection: p, w: this.w, h: this.h, dpr: this.dpr, z: cam.z, k: cam.z, cam, pane, clip: c, moving: this.moving, globe,
      ppd: p.scale() * RAD, visible, compare: null,
      project(lon, lat) { if (!visible(lon, lat)) return null; const q = p([lon, lat]); if (!q || !Number.isFinite(q[0])) return null; out[0] = q[0]; out[1] = q[1]; return out; },
      pt(lon, lat) { if (!visible(lon, lat)) return null; const q = p([lon, lat]); return q && Number.isFinite(q[0]) ? q : null; },
      pathFor: (ctx) => d3.geoPath(p, ctx),
    };
  }
  mainView() { return this.view(this.panes()[0]); }

  invert(x, y) {
    const pane = this.paneAt(x, y); const v = this.view(pane);
    const ll = v.projection.invert([x, y]);
    if (!ll || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) return null;
    if (v.globe && !v.visible(ll[0], ll[1])) return null;
    const q = v.projection(ll); if (!q || Math.hypot(q[0] - x, q[1] - y) > 1.5) return null;
    return ll;
  }

  // ------------------------------------------------------------------ camera
  _clampCam() {
    const c = this.cam; const [z0, z1] = ZOOM[c.proj];
    c.z = Math.max(z0, Math.min(z1, c.z));
    c.lon = ((c.lon + 540) % 360) - 180;
    if (c.proj === 'region') { c.lon = Math.max(-135, Math.min(5, c.lon)); c.lat = Math.max(-15, Math.min(65, c.lat)); }
    else c.lat = Math.max(c.proj === 'world' ? -70 : -88, Math.min(c.proj === 'world' ? 75 : 88, c.lat));
  }
  _moved() {
    this.moving = true; this.invalidateAll(); this._viewChanged = true; this._clearFlow = true;
    clearTimeout(this._mt);
    this._mt = setTimeout(() => { this.moving = false; this.invalidateAll(); }, 180);
  }
  stopSpin() { if (this.spin) { this.spin = false; this.emit('spin', false); } }
  startSpin() { if (!reduced()) { this.spin = true; this.emit('spin', true); } }

  panBy(dx, dy, pane = this.panes()[0]) {
    const v = this.view(pane); const r = pane.rect; const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const ll = v.projection.invert([cx - dx, cy - dy]);
    const ok = ll && Number.isFinite(ll[0]) && Number.isFinite(ll[1]) && (!v.globe || Math.hypot(dx, dy) < v.projection.scale() * 0.9);
    if (ok) { this.cam.lon = ll[0]; this.cam.lat = ll[1]; }
    else { const s = v.projection.scale(); this.cam.lon -= dx / s / RAD; this.cam.lat += dy / s / RAD; }
    this._clampCam(); this._moved();
  }

  zoomAt(factor, x, y) {
    const fa = this.freeArea(); if (x == null) { x = fa.x + fa.w / 2; y = fa.y + fa.h / 2; }
    const pane = this.paneAt(x, y); if (pane.kind === 'overview') return;
    const ll = this.invert(x, y);
    this.cam.z *= factor; this._clampCam();
    if (ll) { const v = this.view(pane); const q = v.projection(ll); if (q && Number.isFinite(q[0])) this.panBy(x - q[0], y - q[1], pane); }
    this._moved();
  }

  /** Camera that fits [lon0, lat0, lon1, lat1] in the main pane, in projection proj. */
  fitBox([lon0, lat0, lon1, lat1], proj = this.cam.proj, pad = 0.08) {
    const rect = this.panes()[0].rect; const lon = (lon0 + lon1) / 2, lat = (lat0 + lat1) / 2;
    const ring = densify([[lon0, lat0], [lon1, lat0], [lon1, lat1], [lon0, lat1], [lon0, lat0]], 2);
    const p = this._factory(proj, lon, lat);
    const px = rect.w * pad, py = rect.h * pad;
    p.fitExtent([[rect.x + px, rect.y + py], [rect.x + rect.w - px, rect.y + rect.h - py]], { type: 'Polygon', coordinates: [ring] });
    const [z0, z1] = ZOOM[proj];
    return { proj, lon, lat, z: Math.max(z0, Math.min(z1, p.scale() / this._s0(proj, rect))) };
  }

  /** Smooth flight: great-circle centre, log zoom with a lift for long hops. */
  flyTo(target, ms) {
    this.stopSpin();
    if (target.proj && target.proj !== this.cam.proj) this.setProjection(target.proj, false);
    const a = { ...this.cam }; const b = { ...a, ...target, proj: a.proj };
    const dist = d3.geoDistance([a.lon, a.lat], [b.lon, b.lat]);
    const dur = ms ?? Math.round(750 + 900 * Math.min(1, dist / 1.4));
    const gi = d3.geoInterpolate([a.lon, a.lat], [b.lon, b.lat]);
    const l0 = Math.log(a.z), l1 = Math.log(b.z);
    const lift = Math.min(1.1, dist * 1.3) * Math.min(1, Math.max(0, Math.min(l0, l1) + 0.4));
    const start = performance.now(); const id = (this._fly = (this._fly || 0) + 1);
    const step = (now) => {
      if (id !== this._fly) return;
      const e = Math.min(1, (now - start) / dur); const s = e < 0.5 ? 4 * e * e * e : 1 - (-2 * e + 2) ** 3 / 2;
      const [lon, lat] = gi(s);
      this.cam.lon = lon; this.cam.lat = lat; this.cam.z = Math.exp(l0 + (l1 - l0) * s - lift * Math.sin(Math.PI * s));
      this._clampCam(); this._moved();
      if (e < 1) requestAnimationFrame(step); else this.emit('arrived', target);
    };
    if (reduced()) step(start + dur); else requestAnimationFrame(step);
  }

  focusRegion(ms) { this.flyTo(this.fitBox([this.domain.lon_min, this.domain.lat_min, this.domain.lon_max, this.domain.lat_max], this.cam.proj, 0.04), ms); }
  overview() {
    this.flyTo({ proj: this.cam.proj === 'region' ? 'globe' : this.cam.proj, lon: this.domainCenter[0] + 6, lat: 22, z: 1 });
    setTimeout(() => this.startSpin(), 1800);
  }

  setProjection(proj, animate = true) {
    if (proj === this.cam.proj) return;
    const rect = this.panes()[0].rect;
    const ppd = (cam) => { const p = this._project(cam, rect); const a = p([cam.lon, cam.lat - 0.25]), b = p([cam.lon, cam.lat + 0.25]); return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) / 0.5 : 1; };
    const before = ppd(this.cam);
    this.cam = { ...this.cam, proj, z: 1 }; this._clampCam(); this.cam.z = 1;
    const unit = ppd(this.cam);
    this.cam.z = before / unit; this._clampCam();
    if (proj !== 'globe') this.stopSpin();
    if (animate && !reduced()) { this.el.classList.add('is-switching'); setTimeout(() => this.el.classList.remove('is-switching'), 260); }
    this._moved(); this.emit('projection', proj);
  }

  // ------------------------------------------------------------------ drawing
  _resize() {
    const r = this.el.getBoundingClientRect();
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = Math.round(this.w * this.dpr), H = Math.round(this.h * this.dpr);
    for (const c of this.g2d) { c.width = W; c.height = H; c.style.width = `${this.w}px`; c.style.height = `${this.h}px`; }
    if (this.gl) { this.gl.resize(W, H); this.gl.canvas.style.width = `${this.w}px`; this.gl.canvas.style.height = `${this.h}px`; }
    this._s0c.clear(); this.invalidateAll(); this._viewChanged = true; this._clearFlow = true;
    this.emit('resize');
  }
  _prep(ctx) { ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0); ctx.clearRect(0, 0, this.w, this.h); }
  _clip(ctx, c) { ctx.beginPath(); ctx.rect(c.x, c.y, c.w, c.h); ctx.clip(); }

  _graticule(step) {
    if (!this._grat.has(step)) this._grat.set(step, d3.geoGraticule().step([step, step]).extentMinor([[-180, -80 - 1e-6], [180, 80 + 1e-6]]).precision(2.5)());
    return this._grat.get(step);
  }

  _drawGeo(views) {
    const ctx = this.gGeo; this._prep(ctx);
    const raster = this.gl && this.gl.reliefReady;
    for (const v of views) {
      ctx.save(); this._clip(ctx, v.clip);
      const path = v.pathFor(ctx);
      const sphere = { type: 'Sphere' };
      if (!this.gl) { // 2D fallback: flat sea and land
        ctx.fillStyle = C.space; ctx.fillRect(v.clip.x, v.clip.y, v.clip.w, v.clip.h);
        ctx.beginPath(); path(sphere); ctx.fillStyle = C.abyss2; ctx.fill();
        ctx.beginPath(); path(this.domainRing); ctx.fillStyle = C.ocean; ctx.fill();
      }
      const ppd = v.ppd;
      const step = ppd < 2.2 ? 30 : ppd < 7 ? 10 : ppd < 26 ? 5 : ppd < 90 ? 2 : 1;
      ctx.beginPath(); path(this._graticule(step)); ctx.strokeStyle = C.graticule; ctx.lineWidth = 0.6; ctx.stroke();
      const land = (v.moving || ppd < 5) ? this.land110 : this.land50;
      ctx.beginPath(); path(land);
      if (!raster) { ctx.fillStyle = C.land; ctx.fill(); }
      ctx.strokeStyle = C.coast; ctx.lineWidth = this.look.basemap === 'planetary' ? 0.35 : 0.55;
      ctx.globalAlpha = this.look.basemap === 'planetary' ? 0.5 : 1; ctx.stroke(); ctx.globalAlpha = 1;
      if (v.cam.proj !== 'region') { ctx.beginPath(); path(sphere); ctx.strokeStyle = C.ruleStrong; ctx.lineWidth = 0.8; ctx.stroke(); }
      // modelled-region frame
      ctx.beginPath(); path(this.domainRing);
      ctx.setLineDash([5, 4]); ctx.strokeStyle = 'rgba(236,229,213,.5)'; ctx.lineWidth = 1; ctx.stroke(); ctx.setLineDash([]);
      const tl = v.project(this.domain.lon_min + 0.4, this.domain.lat_max);
      if (tl && ppd > 2.4) {
        ctx.font = mapFont(12.5); ctx.fillStyle = 'rgba(236,229,213,.7)'; ctx.textBaseline = 'bottom';
        ctx.fillText('Modelled region, OSCAR currents of 2012', tl[0], tl[1] - 5);
      }
      this._labels(ctx, v);
      if (v.pane.kind === 'overview') this._footprint(ctx, v);
      ctx.restore();
    }
    if (this.layout === 'split' && views.length > 1) {
      const a = views[0].pane.rect, b = views[1].pane.rect;
      ctx.fillStyle = C.abyss;
      if (b.x > a.x) ctx.fillRect(a.x + a.w, 0, b.x - a.x - a.w, this.h); else ctx.fillRect(0, a.y + a.h, this.w, b.y - a.y - a.h);
    }
  }

  _labels(ctx, v) {
    const ppd = v.ppd;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const [name, lon, lat, tier] of LABELS) {
      if (tier === 0 && ppd > 5.5) continue;
      if (tier === 1 && (ppd < 2.4 || ppd > 70)) continue;
      if (tier === 2 && ppd < 13) continue;
      const p = v.project(lon, lat); if (!p) continue;
      const size = tier === 0 ? 13 : tier === 1 ? 12.5 + Math.min(4, ppd / 14) : 11.5;
      ctx.font = mapFont(size);
      if ('letterSpacing' in ctx) ctx.letterSpacing = tier === 2 ? '0.04em' : '0.14em';
      ctx.fillStyle = tier === 1 ? 'rgba(200,214,220,.58)' : 'rgba(200,214,220,.5)';
      ctx.fillText(name, p[0], p[1]);
    }
    if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
    ctx.textAlign = 'start';
  }

  _footprint(ctx, v) {
    const main = this.panes().find((p) => p.kind !== 'overview'); if (!main) return;
    const mv = this.view(main); const r = main.rect; const ring = [];
    const n = 16;
    const edge = (x0, y0, x1, y1) => { for (let i = 0; i < n; i++) { const t = i / n; const ll = mv.projection.invert([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]); if (ll && Number.isFinite(ll[0]) && mv.visible(ll[0], ll[1])) ring.push(ll); } };
    edge(r.x, r.y, r.x + r.w, r.y); edge(r.x + r.w, r.y, r.x + r.w, r.y + r.h); edge(r.x + r.w, r.y + r.h, r.x, r.y + r.h); edge(r.x, r.y + r.h, r.x, r.y);
    ctx.strokeStyle = C.salt; ctx.lineWidth = 1.4;
    if (ring.length > 8) {
      ctx.beginPath(); let pen = false;
      for (const ll of ring) { const p = v.project(ll[0], ll[1]); if (!p) { pen = false; continue; } if (pen) ctx.lineTo(p[0], p[1]); else { ctx.moveTo(p[0], p[1]); pen = true; } }
      ctx.closePath(); ctx.stroke();
    } else {
      const p = v.project(this.cam.lon, this.cam.lat); if (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 6, 0, Math.PI * 2); ctx.stroke(); }
    }
  }

  _loop(now) {
    const dt = this._last ? Math.min(0.05, (now - this._last) / 1000) : 0;
    this._last = now;
    if (this.spin && this.cam.proj === 'globe' && !this._dragging && this.cam.z < 1.7 && !document.hidden) {
      this.cam.lon -= 4.5 * dt; this._clampCam(); this.invalidateAll(); this._viewChanged = true; this._clearFlow = true;
    }
    const views = this.panes().map((p) => this.view(p));
    this.lastViews = views; this.lastView = views[0];
    if (this.gl && (this.dirtyGL || this.dirtyGeo)) {
      const glPanes = views.map((v) => {
        const p = v.projection;
        return { proj: v.cam.proj, k: p.scale(), t: p.translate(), rot: p.rotate(), clip: v.clip, ...this.glState(v.pane) };
      });
      const d = this.domain;
      const g = this.gridInfo || { lon0: d.lon_min, lat0: d.lat_min, lonSpan: d.lon_max - d.lon_min, latSpan: d.lat_max - d.lat_min };
      this.gl.render(glPanes, { ...this.look, h: this.h }, this.dpr, g, this.curInfo || { lon0: -100, lat0: 5, nx: 71, ny: 41 });
      this.dirtyGL = false;
    }
    if (this.dirtyGeo) { this._drawGeo(views); this.dirtyGeo = false; this.dirtyData = true; }
    if (this.dirtyData) {
      this._prep(this.gData);
      for (const v of views) {
        this.gData.save(); this._clip(this.gData, v.clip);
        for (const l of this.layers) if (l.data && this._on(l, v)) { this.gData.save(); l.data(this.gData, v); this.gData.restore(); }
        this.gData.restore();
      }
      this.dirtyData = false;
    }
    const fl = this.gFlow; fl.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this._clearFlow) { fl.clearRect(0, 0, this.w, this.h); this._clearFlow = false; }
    else { fl.globalCompositeOperation = 'destination-in'; fl.fillStyle = `rgba(0,0,0,${Math.pow(0.9, dt * 60)})`; fl.fillRect(0, 0, this.w, this.h); fl.globalCompositeOperation = 'source-over'; }
    for (const l of this.layers) if (l.flow && l.enabled !== false) { const vs = views.filter((v) => this._on(l, v)); if (vs.length) l.flow(fl, vs, now, dt); }
    this._prep(this.gFx);
    for (const v of views) {
      this.gFx.save(); this._clip(this.gFx, v.clip);
      for (const l of this.layers) if (l.fx && this._on(l, v)) { this.gFx.save(); l.fx(this.gFx, v, now, dt); this.gFx.restore(); }
      this.gFx.restore();
    }
    if (this._viewChanged) { this._viewChanged = false; this.emit('view', views[0]); }
    requestAnimationFrame(this._loop);
  }
  _on(l, v) { return l.enabled !== false && (!v.pane.show || v.pane.show(l.id)); }

  // ------------------------------------------------------------------ input
  _bindPointer() {
    const el = this.cFx;
    el.style.touchAction = 'none';
    const pts = new Map();
    let moved = 0, startDist = 0, startZ = 1, dragPane = null;
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      this.interrupt();
      const r = el.getBoundingClientRect();
      pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0;
      dragPane = this.paneAt(e.clientX - r.left, e.clientY - r.top);
      if (pts.size === 2) { const [a, b] = [...pts.values()]; startDist = Math.hypot(a[0] - b[0], a[1] - b[1]); startZ = this.cam.z; }
    });
    el.addEventListener('pointermove', (e) => {
      const r = el.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
      if (!pts.has(e.pointerId)) { this.emit('hover', this.invert(x, y), x, y, this.paneAt(x, y)); return; }
      const prev = pts.get(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()]; const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        this.stopSpin(); this.zoomAt((startZ * d / (startDist || d)) / this.cam.z, (a[0] + b[0]) / 2 - r.left, (a[1] + b[1]) / 2 - r.top);
        return;
      }
      const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved < 4 || (dragPane && dragPane.kind === 'overview')) return;
      this._dragging = true; this.stopSpin();
      this.panBy(dx, dy, dragPane && dragPane.kind !== 'overview' ? dragPane : undefined);
      this.emit('hover', null);
    });
    const end = (e) => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId); this._dragging = false;
      if (pts.size === 0 && moved < 5 && e.type === 'pointerup') {
        const r = el.getBoundingClientRect(); const x = e.clientX - r.left, y = e.clientY - r.top;
        const pane = this.paneAt(x, y); const ll = this.invert(x, y);
        if (pane.kind === 'overview') { if (ll) this.flyTo({ lon: ll[0], lat: ll[1] }); return; }
        this.emit('click', ll, x, y, pane);
      }
    };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('pointerleave', () => this.emit('hover', null));
    el.addEventListener('wheel', (e) => {
      e.preventDefault(); this.stopSpin(); this.interrupt();
      const r = el.getBoundingClientRect();
      this.zoomAt(Math.exp(-e.deltaY * 0.0018), e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
  }

  /** Any direct input takes over from a flight in progress, from wherever the camera is now. */
  interrupt() { this._fly = (this._fly || 0) + 1; this.stopSpin(); }

  handleKey(e) {
    const s = 50;
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', '+', '=', '-', '_'].includes(e.key)) this.interrupt();
    const m = { ArrowLeft: [s, 0], ArrowRight: [-s, 0], ArrowUp: [0, s], ArrowDown: [0, -s] };
    if (m[e.key]) { e.preventDefault(); this.stopSpin(); this.panBy(m[e.key][0], m[e.key][1]); return true; }
    if (e.key === '+' || e.key === '=') { this.stopSpin(); this.zoomAt(1.3); return true; }
    if (e.key === '-' || e.key === '_') { this.zoomAt(1 / 1.3); return true; }
    if (e.key === '0') { this.setProjection('region'); this.focusRegion(); return true; }
    if (e.key === 'g' || e.key === 'G') { this.overview(); return true; }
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
