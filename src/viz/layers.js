// Map layers. Each reads app.view (derived state) and the bundle; none invents positions.
// Gridded fields (plastic, habitat, overlap, avoided plastic, coverage, current speed) are drawn by
// EarthGL when WebGL2 is available; fieldsFallback draws plastic and habitat cells on canvas otherwise.
import { C, rgba } from './palette.js';

const d3 = window.d3;

/** Sequential plastic ramp for the canvas fallback and legends: dim → amber → pale. */
export const densityRamp = d3.scaleSequentialLog(d3.interpolateRgbBasis(C.plasticRamp));
export const refreshRamps = () => densityRamp.interpolator(d3.interpolateRgbBasis(C.plasticRamp));

function cellCorners(D) {
  const g = D.g; const out = new Float32Array(D.nCells * 2);
  for (let c = 0; c < D.nCells; c++) { out[2 * c] = g.lon0 + (c % g.nx) * g.res; out[2 * c + 1] = g.lat0 + Math.floor(c / g.nx) * g.res; }
  return out;
}

function fillCells(ctx, v, D, corners, values, colorOf, minV = 0) {
  const r = D.g.res;
  for (let c = 0; c < values.length; c++) {
    const x = values[c];
    if (!(x > minV)) continue;
    const lon = corners[2 * c], lat = corners[2 * c + 1];
    const a = v.pt(lon, lat), b = v.pt(lon + r, lat), cc = v.pt(lon + r, lat + r), d = v.pt(lon, lat + r);
    if (!a || !b || !cc || !d) continue;
    ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(cc[0], cc[1]); ctx.lineTo(d[0], d[1]); ctx.closePath();
    ctx.fillStyle = colorOf(x, c); ctx.fill();
  }
}

/** Canvas fallback for plastic and habitat when WebGL2 is unavailable. */
export function fieldsFallback(app) {
  const D = app.D; const corners = cellCorners(D);
  return {
    id: 'density',
    get enabled() { return !app.map.gl; },
    data(ctx, v) {
      const vw = app.view; const sel = v.pane.sel || 0;
      const field = vw.compare ? (sel === 1 ? vw.compare.plan : sel === 2 ? vw.compare.avoided : vw.compare.baseline) : vw.density;
      if (field && app.paneOn(v.pane, 'density')) {
        densityRamp.domain(vw.densityDomain); const [lo, hi] = vw.densityDomain;
        ctx.globalAlpha = 0.88 * app.store.get().opacity.density; fillCells(ctx, v, D, corners, field, (x) => densityRamp(Math.min(hi, x)), lo); ctx.globalAlpha = 1;
      }
      const hb = vw.habitat;
      if (hb && app.paneOn(v.pane, 'turtles')) {
        let mx = 0; for (let c = 0; c < hb.length; c++) if (hb[c] > mx) mx = hb[c];
        if (mx > 0) fillCells(ctx, v, D, corners, hb, (x) => rgba(C.turtle2, (0.07 + 0.45 * Math.sqrt(x / mx)) * app.store.get().opacity.turtles), mx * 0.02);
      }
    },
  };
}

/** Reef footprints (UNEP-WCMC outlines) and the selected receptor's 20 km proximity cells. */
export function reefLayer(app) {
  const D = app.D;
  const reefs = D.model.receptors.filter((r) => r.kind === 'footprint');
  return {
    id: 'reefs',
    get enabled() { return app.store.get().layers.reefs; },
    data(ctx, v) {
      const path = v.pathFor(ctx);
      const s = app.store.get(); const sel = s.receptor;
      const showSel = ['exposure', 'sources'].includes(s.mode);
      const ccw = app.ccwNow;
      const op = s.opacity.reefs;
      for (const r of reefs) {
        const on = showSel && (sel === r.id || sel === `${r.id}_BUF`);
        const mp = { type: 'MultiPolygon', coordinates: r.outline.map((ring) => [ring]) };
        ctx.beginPath(); path(mp);
        ctx.fillStyle = rgba(C.coral, (on ? 0.95 : 0.6) * op); ctx.fill();
        const hot = on && ccw;
        ctx.lineWidth = hot ? 2.2 : on ? 1.8 : 0.9; ctx.strokeStyle = hot ? C.exposure : rgba(C.coral, (on ? 1 : 0.85) * op); ctx.stroke();
      }
      const rec = D.model.receptors.find((r) => r.id === sel);
      if (showSel && rec && rec.group === 'reef') {
        const buf = rec.kind === 'proximity' ? rec : D.model.receptors.find((r) => r.id === `${rec.id}_BUF`);
        if (buf) {
          ctx.strokeStyle = rgba(ccw ? C.exposure : C.coral, 0.9); ctx.setLineDash([3, 3]); ctx.lineWidth = 1;
          const r = D.g.res; ctx.beginPath();
          for (const c of buf.cells) {
            const lon = D.cellLon(c) - r / 2, lat = D.cellLat(c) - r / 2;
            const pts = [[lon, lat], [lon + r, lat], [lon + r, lat + r], [lon, lat + r]].map((p) => v.pt(p[0], p[1]));
            if (pts.some((p) => !p)) continue;
            pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath();
          }
          ctx.stroke(); ctx.setLineDash([]);
        }
      }
    },
  };
}

/** River sources (Meijer 2021 outlets), sized by annual emission, by attributed share, or by plan. */
export function sourcesLayer(app) {
  const D = app.D; const S = D.model.sources;
  const rOf = (t) => 2.4 + Math.sqrt(t) * 0.12;
  app.sourceRadius = rOf;
  return {
    id: 'sources',
    get enabled() { return app.store.get().layers.sources; },
    data(ctx, v) {
      const s = app.store.get(); const vw = app.view; const op = s.opacity.sources;
      const scale = Math.min(1.6, Math.max(0.55, Math.sqrt(v.ppd / 12)));
      const order = S.map((_, i) => i).sort((a, b) => S[b].annual_t - S[a].annual_t);
      const now = performance.now(); const rv = app.revealAt;
      app.sourceScreen ||= [];
      for (const i of order) {
        const src = S[i];
        const p = v.project(src.release_lon, src.release_lat); if (!p) { if (v.pane.id === 'main' || v.pane.id === 'a') app.sourceScreen[i] = null; continue; }
        const x = p[0], y = p[1];
        const o = v.project(src.lon, src.lat);
        if (o && Math.hypot(o[0] - x, o[1] - y) > 3) {
          ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(x, y); ctx.strokeStyle = rgba(C.salt, 0.35 * op); ctx.lineWidth = 0.8; ctx.stroke();
        }
        let r = rOf(src.annual_t) * scale;
        const share = vw.sourceShare ? vw.sourceShare[i] : null;
        let grow = 1;
        if (share != null) {
          r = Number.isFinite(share) && share > 0 ? (2.5 + Math.sqrt(share) * 24) * scale : 2;
          if (rv && vw.shareRank) { const k = vw.shareRank[i]; grow = k == null ? 1 : Math.max(0, Math.min(1, (now - rv - k * 140) / 380)); }
        } else if (rv && app.revealOrder) {
          // guided story: outlets appear one by one, largest first
          const k = app.revealOrder[i]; grow = k == null ? 1 : Math.max(0, Math.min(1, (now - rv - k * 70) / 380));
        }
        if (grow <= 0) continue;
        r *= grow;
        const dim = vw.sourceShare && !(share > 0.001);
        const sel = s.source === i;
        ctx.globalAlpha = op;
        ctx.beginPath(); ctx.arc(x, y, Math.max(1.2, r), 0, Math.PI * 2);
        ctx.fillStyle = rgba(C.abyss, 0.85); ctx.fill();
        ctx.lineWidth = sel ? 2.4 : 1.3;
        ctx.strokeStyle = dim ? rgba(C.plastic, 0.35) : (sel ? C.salt : C.plastic);
        ctx.stroke();
        if (vw.planFrac && vw.planFrac[i] > 0.0005) {
          ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, Math.max(1, r - 1), -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * vw.planFrac[i]); ctx.closePath();
          ctx.fillStyle = C.prevented; ctx.fill();
        }
        const rank = vw.planRank ? vw.planRank[i] : vw.shareRank ? vw.shareRank[i] : null;
        if (rank != null && rank < 5 && grow >= 1 && v.ppd > 6) {
          ctx.font = `600 11px ${getComputedStyle(document.documentElement).getPropertyValue('--sans') || 'sans-serif'}`;
          ctx.fillStyle = C.salt; ctx.textBaseline = 'middle'; ctx.fillText(String(rank + 1), x + r + 4, y - r * 0.6);
        }
        ctx.globalAlpha = 1;
        if (v.pane === app.map.lastView?.pane || v.pane.id === 'main' || v.pane.id === 'a') app.sourceScreen[i] = [x, y, r];
      }
      if (rv && now - rv < 3400) app.map.invalidate();
    },
  };
}

/** Modelled particle tracks for the selected cohorts, with moving heads on the fx canvas. */
export function tracksLayer(app) {
  const D = app.D; const H1 = D.H1;
  let t0 = performance.now();
  app.restartTracks = () => { t0 = performance.now(); };
  const line = (ctx, v, k, upTo = H1) => {
    let pen = false; const base = k * H1 * 2;
    for (let d = 0; d < upTo; d++) {
      const lon = D.tracks[base + 2 * d], lat = D.tracks[base + 2 * d + 1];
      if (!Number.isFinite(lon)) { pen = false; continue; }
      const p = v.project(lon, lat); if (!p) { pen = false; continue; }
      if (pen) ctx.lineTo(p[0], p[1]); else { ctx.moveTo(p[0], p[1]); pen = true; }
    }
  };
  app.drawTrack = line;
  return {
    id: 'tracks',
    get enabled() { return app.store.get().layers.tracks && !!app.view.tracks; },
    data(ctx, v) {
      const ks = app.view.tracks; if (!ks) return;
      const op = app.store.get().opacity.tracks;
      const one = app.store.get().source >= 0; // a single traced river gets a stronger line
      ctx.strokeStyle = rgba(one ? C.plasticHead : C.plastic, (one ? 0.62 : ks.length > 150 ? 0.2 : 0.34) * op); ctx.lineWidth = one ? 1.2 : 0.8;
      ctx.beginPath(); for (const k of ks) line(ctx, v, k); ctx.stroke();
    },
    fx(ctx, v, now) {
      const ks = app.view.tracks; if (!ks || app.reducedMotion) return;
      const day = ((now - t0) / 1000 * 10 * app.speed) % (H1 + 15);
      const d = Math.floor(day); app.trackDay = d; if (d >= H1) return;
      ctx.fillStyle = C.plasticHead;
      for (const k of ks) {
        const base = k * H1 * 2; const lon = D.tracks[base + 2 * d], lat = D.tracks[base + 2 * d + 1];
        if (!Number.isFinite(lon)) continue;
        const p = v.project(lon, lat); if (!p) continue;
        ctx.beginPath(); ctx.arc(p[0], p[1], 1.9, 0, Math.PI * 2); ctx.fill();
      }
    },
  };
}

/** Reverse attribution: simulated tracks that actually enter the receptor, revealed source by source. */
export function revealLayer(app) {
  const D = app.D; const H1 = D.H1;
  return {
    id: 'tracks',
    get enabled() { return app.store.get().mode === 'sources' && app.store.get().source < 0 && !!app.reveal; },
    fx(ctx, v, now) {
      const rv = app.reveal; if (!rv) return;
      const el = app.reducedMotion ? 1e9 : now - rv.t0;
      ctx.lineWidth = 1.1; ctx.lineCap = 'round';
      for (const t of rv.tracks) {
        const local = el - t.rank * 140 - 200;
        if (local <= 0) continue;
        const upTo = Math.min(t.day + 1, Math.floor(local / 1000 * 45));
        ctx.strokeStyle = rgba(C.plastic, 0.25 + 0.6 * Math.min(1, t.share * 3));
        ctx.beginPath(); app.drawTrack(ctx, v, t.k, upTo); ctx.stroke();
        if (upTo > t.day) {
          const b = t.k * H1 * 2; const p = v.project(D.tracks[b + 2 * t.day], D.tracks[b + 2 * t.day + 1]);
          if (p) { ctx.beginPath(); ctx.arc(p[0], p[1], 2.6, 0, Math.PI * 2); ctx.fillStyle = C.exposure; ctx.fill(); }
        }
      }
    },
  };
}

/** Monthly-mean OSCAR currents as fine tracers with fading trails (moved by the real field). */
export function flowLayer(app, n = 1600) {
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
  // seed only where the field has values (the sea inside the modelled region)
  const valid = [];
  for (let j = 0; j < cu.ny - 1; j++) for (let i = 0; i < cu.nx - 1; i++) if (Number.isFinite(cu.u[j * cu.nx + i])) valid.push([cu.lon0 + i * cu.dlon, cu.lat0 + j * cu.dlat]);
  const seed = (p) => { const c = valid[Math.floor(Math.random() * valid.length)]; p[0] = c[0] + Math.random() * cu.dlon; p[1] = c[1] + Math.random() * cu.dlat; p[2] = 1 + Math.random() * 3.5; p[3] = NaN; return p; };
  let parts = Array.from({ length: n }, () => seed([0, 0, 0, 0]));
  app.setFlowCount = (k) => { parts = Array.from({ length: k }, () => seed([0, 0, 0, 0])); };
  const buckets = [[], [], [], []];
  return {
    id: 'currents',
    get enabled() { const s = app.store.get(); return s.layers.currents && s.mode !== 'plan' && !app.reducedMotion; },
    flow(ctx, views, now, dt) {
      const s = app.store.get(); const m = s.month; const op = s.opacity.currents;
      const zf = Math.max(1, Math.sqrt(views[0].ppd / 12));
      const k = 2.0 * dt * app.speed / zf;
      buckets.forEach((b) => { b.length = 0; });
      for (const p of parts) {
        const sv = sample(p[0], p[1], m);
        p[2] -= dt;
        if (!sv || p[2] <= 0) { seed(p); continue; }
        const cl = Math.cos(p[1] * Math.PI / 180);
        const lon0 = p[0], lat0 = p[1];
        p[0] += sv[0] * k / cl; p[1] += sv[1] * k;
        const sp = Math.hypot(sv[0], sv[1]);
        if (sp < 0.015) continue;
        const bi = sp < 0.1 ? 0 : sp < 0.25 ? 1 : sp < 0.5 ? 2 : 3;
        buckets[bi].push(lon0, lat0, p[0], p[1]);
      }
      ctx.lineCap = 'round';
      for (const v of views) {
        ctx.save(); ctx.beginPath(); ctx.rect(v.clip.x, v.clip.y, v.clip.w, v.clip.h); ctx.clip();
        buckets.forEach((b, bi) => {
          ctx.strokeStyle = rgba(C.current, op * [0.32, 0.5, 0.72, 0.92][bi]); ctx.lineWidth = [0.7, 0.9, 1.1, 1.3][bi];
          ctx.beginPath();
          for (let q = 0; q < b.length; q += 4) {
            const a = v.pt(b[q], b[q + 1]); if (!a) continue; const c = v.pt(b[q + 2], b[q + 3]); if (!c) continue;
            ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]);
          }
          ctx.stroke();
        });
        ctx.restore();
      }
      void now; void dom;
    },
  };
}

/** Reduced motion: static arrows of the same monthly-mean field. */
export function staticCurrentsLayer(app) {
  const D = app.D; const dom = D.model.domain;
  return {
    id: 'currents',
    get enabled() { const s = app.store.get(); return s.layers.currents && s.mode !== 'plan' && app.reducedMotion; },
    data(ctx, v) {
      const m = app.store.get().month; ctx.strokeStyle = rgba(C.current, 0.55); ctx.lineWidth = 0.8; ctx.beginPath();
      for (let lat = dom.lat_min + 0.5; lat < dom.lat_max; lat += 1.5) {
        for (let lon = dom.lon_min + 0.5; lon < dom.lon_max; lon += 1.5) {
          const s = app.sampleCurrent(lon, lat, m); if (!s || Math.hypot(s[0], s[1]) < 0.05) continue;
          const p = v.pt(lon, lat); const q = v.pt(lon + s[0] * 1.2, lat + s[1] * 1.2); if (!p || !q) continue;
          ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
          const a = Math.atan2(q[1] - p[1], q[0] - p[0]);
          ctx.moveTo(q[0], q[1]); ctx.lineTo(q[0] - 3 * Math.cos(a - 0.5), q[1] - 3 * Math.sin(a - 0.5));
        }
      }
      ctx.stroke();
    },
  };
}

/** Linked hover: the location under the pointer, marked in every pane. */
export function hoverLayer(app) {
  return {
    id: 'hover',
    fx(ctx, v) {
      const ll = app.hoverLL; if (!ll) return;
      const p = v.project(ll[0], ll[1]); if (!p) return;
      const own = app.hoverPane && app.hoverPane.id === v.pane.id;
      if (own && app.map.layout !== 'split') return;
      ctx.strokeStyle = C.salt; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.arc(p[0], p[1], 7, 0, Math.PI * 2);
      ctx.moveTo(p[0] - 13, p[1]); ctx.lineTo(p[0] - 9, p[1]); ctx.moveTo(p[0] + 9, p[1]); ctx.lineTo(p[0] + 13, p[1]);
      ctx.moveTo(p[0], p[1] - 13); ctx.lineTo(p[0], p[1] - 9); ctx.moveTo(p[0], p[1] + 9); ctx.lineTo(p[0], p[1] + 13);
      ctx.stroke();
    },
  };
}

/** Pane titles for linked and compared maps. */
export function paneTitleLayer(app) {
  return {
    id: 'title',
    data(ctx, v) {
      const t = v.pane.title; if (!t || app.map.layout === 'single') return;
      const x = v.pane.rect.x + 14, y = v.pane.rect.y + 14;
      ctx.font = `600 12.5px ${getComputedStyle(document.documentElement).getPropertyValue('--sans')}`;
      const w = ctx.measureText(t).width + 16;
      if (app.map.layout === 'swipe') return; // swipe has its own tags
      ctx.fillStyle = C.panel; ctx.fillRect(x, y, w, 24); ctx.strokeStyle = C.ruleStrong; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 23);
      ctx.fillStyle = C.salt; ctx.textBaseline = 'middle'; ctx.fillText(t, x + 8, y + 12.5);
    },
  };
}
