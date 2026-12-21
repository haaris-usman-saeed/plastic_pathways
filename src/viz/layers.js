// Map layers for the regional atlas. Each reads app.view (derived state) and the bundle.
import { C, rgba } from './palette.js';

const d3 = window.d3;

/** Sequential plastic ramp for a dark ground: dim → amber → pale. */
export const densityRamp = d3.scaleSequentialLog(d3.interpolateRgbBasis(['#3B2A12', '#8A5A0C', '#D38E11', '#F1C76A', '#FBF0CF']));

function cellCorners(D) {
  const g = D.g; const out = new Float32Array(D.nCells * 2);
  for (let c = 0; c < D.nCells; c++) { out[2 * c] = g.lon0 + (c % g.nx) * g.res; out[2 * c + 1] = g.lat0 + Math.floor(c / g.nx) * g.res; }
  return out;
}

function fillCells(ctx, v, D, corners, values, colorOf, minV = 0) {
  const r = D.g.res; const P = v.projection;
  for (let c = 0; c < values.length; c++) {
    const x = values[c];
    if (!(x > minV)) continue;
    const lon = corners[2 * c], lat = corners[2 * c + 1];
    const a = P([lon, lat]), b = P([lon + r, lat]), cc = P([lon + r, lat + r]), d = P([lon, lat + r]);
    if (!a || !b || !cc || !d) continue;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(cc[0], cc[1]); ctx.lineTo(d[0], d[1]); ctx.closePath();
    ctx.fillStyle = colorOf(x, c); ctx.fill();
  }
}

/** Floating plastic density (t per 1,000 km² of sea), optionally split baseline | plan. */
export function densityLayer(app) {
  const D = app.D; const corners = cellCorners(D);
  return {
    get enabled() { return app.store.get().layers.density; },
    data(ctx, v) {
      const vw = app.view; if (!vw.density && !vw.compare) return;
      densityRamp.domain(vw.densityDomain);
      const [lo, hi] = vw.densityDomain;
      const col = (x) => densityRamp(Math.min(hi, x));
      if (vw.compare && v.compare != null) {
        const xs = v.compare * v.w;
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, xs, v.h); ctx.clip();
        ctx.globalAlpha = 0.9; fillCells(ctx, v, D, corners, vw.compare.baseline, col, lo); ctx.restore();
        ctx.save(); ctx.beginPath(); ctx.rect(xs, 0, v.w - xs, v.h); ctx.clip();
        ctx.globalAlpha = 0.9; fillCells(ctx, v, D, corners, vw.compare.plan, col, lo); ctx.restore();
      } else {
        ctx.globalAlpha = 0.88; fillCells(ctx, v, D, corners, vw.density, col, lo);
      }
    },
  };
}

/** Turtle habitat use (monthly, kernel-smoothed on the 0.5° grid; deliberately coarse). */
export function habitatLayer(app) {
  const D = app.D; const corners = cellCorners(D);
  return {
    get enabled() { const s = app.store.get(); return s.layers.turtles && s.mode !== 'plan'; },
    data(ctx, v) {
      const h = app.view.habitat; if (!h) return;
      let mx = 0; for (let c = 0; c < h.length; c++) if (h[c] > mx) mx = h[c];
      if (!(mx > 0)) return;
      fillCells(ctx, v, D, corners, h, (x) => rgba(C.turtle2, 0.07 + 0.45 * Math.sqrt(x / mx)), mx * 0.02);
      const thr = mx * 0.25; const g = D.g; const P = v.projection; const r = g.res;
      ctx.strokeStyle = rgba(C.turtle2, 0.95); ctx.lineWidth = 1.1; ctx.beginPath();
      const edge = (p0, p1) => { const a = P(p0), b = P(p1); if (a && b) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); } };
      for (let c = 0; c < h.length; c++) {
        if (!(h[c] >= thr)) continue;
        const i = c % g.nx, j = Math.floor(c / g.nx); const lon = corners[2 * c], lat = corners[2 * c + 1];
        if (!(i > 0 && h[c - 1] >= thr)) edge([lon, lat], [lon, lat + r]);
        if (!(i < g.nx - 1 && h[c + 1] >= thr)) edge([lon + r, lat], [lon + r, lat + r]);
        if (!(j > 0 && h[c - g.nx] >= thr)) edge([lon, lat], [lon + r, lat]);
        if (!(j < g.ny - 1 && h[c + g.nx] >= thr)) edge([lon, lat + r], [lon + r, lat + r]);
      }
      ctx.stroke();
    },
  };
}

/** Reef footprints (UNEP-WCMC outlines) and the selected receptor's 20 km proximity cells. */
export function reefLayer(app) {
  const D = app.D;
  const reefs = D.model.receptors.filter((r) => r.kind === 'footprint');
  return {
    get enabled() { return app.store.get().layers.reefs; },
    data(ctx, v) {
      const path = v.pathFor(ctx);
      const sel = app.store.get().receptor;
      const showSel = ['exposure', 'sources'].includes(app.store.get().mode);
      for (const r of reefs) {
        const on = showSel && (sel === r.id || sel === `${r.id}_BUF`);
        const mp = { type: 'MultiPolygon', coordinates: r.outline.map((ring) => [ring]) };
        ctx.beginPath(); path(mp);
        ctx.fillStyle = rgba(C.coral, on ? 0.95 : 0.6); ctx.fill();
        ctx.lineWidth = on ? 1.8 : 0.9; ctx.strokeStyle = rgba(C.coral, on ? 1 : 0.85); ctx.stroke();
      }
      const rec = D.model.receptors.find((r) => r.id === sel);
      if (showSel && rec && rec.group === 'reef') {
        const buf = rec.kind === 'proximity' ? rec : D.model.receptors.find((r) => r.id === `${rec.id}_BUF`);
        if (buf) {
          ctx.strokeStyle = rgba(C.coral, 0.9); ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
          const r = D.g.res; ctx.beginPath();
          for (const c of buf.cells) {
            const lon = D.cellLon(c) - r / 2, lat = D.cellLat(c) - r / 2;
            const pts = [[lon, lat], [lon + r, lat], [lon + r, lat + r], [lon, lat + r]].map((p) => v.projection(p));
            if (pts.some((p) => !p)) continue;
            pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();
          }
          ctx.stroke(); ctx.setLineDash([]);
        }
      }
    },
  };
}

/** River sources (Meijer 2021 outlets), sized by annual emission or by attributed share. */
export function sourcesLayer(app) {
  const D = app.D; const S = D.model.sources;
  const rOf = (t) => 2.4 + Math.sqrt(t) * 0.12;
  app.sourceRadius = rOf;
  return {
    get enabled() { return app.store.get().layers.sources; },
    data(ctx, v) {
      const s = app.store.get(); const vw = app.view;
      const order = S.map((_, i) => i).sort((a, b) => S[b].annual_t - S[a].annual_t);
      for (const i of order) {
        const src = S[i];
        const p = v.project(src.release_lon, src.release_lat); if (!p) continue;
        const x = p[0], y = p[1];
        const o = v.project(src.lon, src.lat);
        if (o && Math.hypot(o[0] - x, o[1] - y) > 3) {
          ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(x, y); ctx.strokeStyle = rgba(C.salt, 0.35); ctx.lineWidth = 0.8; ctx.stroke();
        }
        let r = rOf(src.annual_t);
        const share = vw.sourceShare ? vw.sourceShare[i] : null;
        if (share != null) r = Number.isFinite(share) && share > 0 ? 2.5 + Math.sqrt(share) * 24 : 2;
        const dim = vw.sourceShare && !(share > 0.001);
        const sel = s.source === i;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = rgba(C.abyss, 0.85); ctx.fill();
        ctx.lineWidth = sel ? 2.4 : 1.3;
        ctx.strokeStyle = dim ? rgba(C.plastic, 0.35) : (sel ? C.salt : C.plastic);
        ctx.stroke();
        if (vw.planFrac && vw.planFrac[i] > 0.0005) {
          ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, Math.max(1, r - 1), -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * vw.planFrac[i]); ctx.closePath();
          ctx.fillStyle = C.whale; ctx.fill();
        }
        app.sourceScreen ||= []; app.sourceScreen[i] = [x, y, r];
      }
    },
  };
}

/** Modelled particle tracks for the selected cohorts, with moving heads on the fx canvas. */
export function tracksLayer(app) {
  const D = app.D; const H1 = D.H1;
  let t0 = performance.now();
  app.restartTracks = () => { t0 = performance.now(); };
  return {
    get enabled() { return app.store.get().layers.tracks && !!app.view.tracks; },
    data(ctx, v) {
      const ks = app.view.tracks; if (!ks) return;
      ctx.strokeStyle = rgba(C.plastic, ks.length > 150 ? 0.18 : 0.32); ctx.lineWidth = 0.8;
      ctx.beginPath();
      for (const k of ks) {
        let pen = false; const base = k * H1 * 2;
        for (let d = 0; d < H1; d++) {
          const lon = D.tracks[base + 2 * d], lat = D.tracks[base + 2 * d + 1];
          if (!Number.isFinite(lon)) { pen = false; continue; }
          const p = v.projection([lon, lat]); if (!p) { pen = false; continue; }
          if (pen) ctx.lineTo(p[0], p[1]); else { ctx.moveTo(p[0], p[1]); pen = true; }
        }
      }
      ctx.stroke();
    },
    fx(ctx, v, now) {
      const ks = app.view.tracks; if (!ks || app.reducedMotion) return;
      const day = ((now - t0) / 1000 * 10) % (H1 + 15); // 10 model days per second of animation
      const d = Math.floor(day); app.trackDay = d; if (d >= H1) return;
      ctx.fillStyle = '#F6D58C';
      for (const k of ks) {
        const base = k * H1 * 2; const lon = D.tracks[base + 2 * d], lat = D.tracks[base + 2 * d + 1];
        if (!Number.isFinite(lon)) continue;
        const p = v.project(lon, lat); if (!p) continue;
        ctx.beginPath(); ctx.arc(p[0], p[1], 1.9, 0, Math.PI * 2); ctx.fill();
      }
    },
  };
}

/** Monthly-mean OSCAR surface currents as drifting strokes (static arrows with reduced motion). */
export function currentsLayer(app, n = 1500) {
  const D = app.D; const cu = D.cur;
  const sample = (lon, lat, m) => {
    const fx = (lon - cu.lon0) / cu.dlon, fy = (lat - cu.lat0) / cu.dlat;
    const i = Math.floor(fx), j = Math.floor(fy);
    if (i < 0 || j < 0 || i >= cu.nx - 1 || j >= cu.ny - 1) return null;
    const a = fx - i, b = fy - j; const o = m * cu.nx * cu.ny;
    const at = (arr, ii, jj) => arr[o + jj * cu.nx + ii];
    const bil = (arr) => (1 - a) * (1 - b) * at(arr, i, j) + a * (1 - b) * at(arr, i + 1, j) + (1 - a) * b * at(arr, i, j + 1) + a * b * at(arr, i + 1, j + 1);
    const u = bil(cu.u), w = bil(cu.v);
    return Number.isFinite(u) && Number.isFinite(w) ? [u, w] : null;
  };
  app.sampleCurrent = sample;
  const dom = D.model.domain;
  const seed = () => [dom.lon_min + Math.random() * (dom.lon_max - dom.lon_min), dom.lat_min + Math.random() * (dom.lat_max - dom.lat_min), 1 + Math.random() * 4];
  const parts = Array.from({ length: n }, seed);
  return {
    get enabled() { return app.store.get().layers.currents && app.store.get().mode !== 'plan'; },
    data(ctx, v) {
      if (!app.reducedMotion) return;
      const m = app.store.get().month; ctx.strokeStyle = rgba(C.current, 0.5); ctx.lineWidth = 0.8; ctx.beginPath();
      for (let lat = dom.lat_min + 0.5; lat < dom.lat_max; lat += 1.5) {
        for (let lon = dom.lon_min + 0.5; lon < dom.lon_max; lon += 1.5) {
          const s = sample(lon, lat, m); if (!s || Math.hypot(s[0], s[1]) < 0.05) continue;
          const p = v.projection([lon, lat]); const q = v.projection([lon + s[0] * 1.2, lat + s[1] * 1.2]); if (!p || !q) continue;
          ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
        }
      }
      ctx.stroke();
    },
    fx(ctx, v, now, dt) {
      if (app.reducedMotion) return;
      const m = app.store.get().month;
      const k = 2.2 * dt; // display speed only: degrees per (m/s) per animation second
      ctx.lineWidth = 1.1; ctx.lineCap = 'round'; ctx.strokeStyle = rgba(C.current, 0.6); ctx.beginPath();
      for (const p of parts) {
        const s = sample(p[0], p[1], m);
        p[2] -= dt;
        if (!s || p[2] <= 0) { const q = seed(); p[0] = q[0]; p[1] = q[1]; p[2] = 2 + Math.random() * 4; continue; }
        const cl = Math.cos(p[1] * Math.PI / 180);
        const a = v.project(p[0], p[1]); if (!a) { p[2] = 0; continue; }
        const ax = a[0], ay = a[1];
        if (Math.hypot(s[0], s[1]) > 0.04) {
          const t = v.project(p[0] - s[0] * 1.6 / cl, p[1] - s[1] * 1.6);
          if (t) { ctx.moveTo(t[0], t[1]); ctx.lineTo(ax, ay); }
        }
        p[0] += s[0] * k / cl; p[1] += s[1] * k;
      }
      ctx.stroke();
    },
  };
}
