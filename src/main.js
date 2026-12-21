import { loadBundle } from './data/bundle.js';
import { createStore } from './core/store.js';
import { RegionMap } from './viz/map.js';
import { densityLayer, habitatLayer, reefLayer, sourcesLayer, tracksLayer, currentsLayer } from './viz/layers.js';
import {
  MODES, monthDensity, annualDensity, evaluatePlan, precomputedPlan, apiAvailable, solveRemote, attribution,
} from './model/plan.js';
import { renderPanel, srcLabel } from './ui/panels.js';
import { timeline } from './ui/timeline.js';
import { h, bindTips, sig, num, MONTHS } from './ui/dom.js';

const $ = (s) => document.querySelector(s);
const appEl = $('#app');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const isNarrow = () => window.matchMedia('(max-width: 860px)').matches;
const status = $('.map-status');

async function boot() {
  if (location.protocol === 'file:') return;
  let step = 0;
  try {
    const D = await loadBundle((msg) => { status.querySelector('.msg').textContent = msg; status.querySelector('.progress i').style.width = `${20 + ++step * 25}%`; });
    start(D);
  } catch (e) {
    console.error(e);
    status.replaceChildren(h('div.msg', {}, 'The model bundle could not be loaded.'),
      h('p.err', {}, `${e.message}. Build it with `, h('code', {}, 'scripts/build_model.sh'), ' and serve the project with ', h('code', {}, '.venv/bin/python serve.py'), '.'));
  }
}

function start(D) {
  const o = D.model.optimization;
  const store = createStore({
    mode: 'pathways', month: 8, playing: false,
    layers: { density: true, currents: true, tracks: true, sources: true, reefs: true, turtles: true },
    receptor: 'W_EREIMB_BON', pop: 'W_EREIMB_BON', source: -1,
    plan: { mode: 'balanced', budget: o.default_budget, lam: 0.5, annualCap: 0, monthlyCap: 0 },
    planRes: null, planBusy: false, planError: null, api: null, compareX: 0.62,
  });
  const map = new RegionMap($('#stage'), { land50: D.land50, land110: D.land110, domain: D.model.domain });
  const app = { D, store, map, reducedMotion, view: {} };
  window.__pp = app; // inspection handle for the console

  // ------------------------------------------------------------ cached fields
  const monthCache = new Map();
  const perArea = (arr) => { const out = new Float32Array(arr.length); for (let c = 0; c < arr.length; c++) out[c] = arr[c] / D.oceanArea[c] * 1000; return out; };
  app.perArea = perArea;
  app.monthField = (m, s = -1) => {
    const k = `${m}|${s}`;
    if (!monthCache.has(k)) monthCache.set(k, perArea(monthDensity(D, m, s)));
    return monthCache.get(k);
  };
  const q995 = (arrs) => { const v = []; arrs.forEach((a) => a.forEach((x) => { if (x > 0) v.push(x); })); v.sort((a, b) => a - b); return v[Math.floor(v.length * 0.995)] || 1; };
  const monthHi = q995(Array.from({ length: 12 }, (_, m) => app.monthField(m)));
  app.monthDomain = [monthHi / 2000, monthHi];
  app.baselineAnnual = perArea(annualDensity(D, D.E));
  const annHi = q995([app.baselineAnnual]);
  app.annualDomain = [annHi / 2000, annHi];
  app.floatingByMonth = Array.from({ length: 12 }, (_, m) => monthDensity(D, m).reduce((a, b) => a + b, 0));

  const trackMeta = D.model.transport.track_meta;
  app.tracksFor = (month, source = -1, cap = 260) => {
    const ks = [];
    for (let k = 0; k < D.nTracks; k++) {
      const q = trackMeta[k][0];
      if (month >= 0 && D.monthOf[q] !== month) continue;
      if (source >= 0 && D.srcOf[q] !== source) continue;
      ks.push(k);
    }
    if (ks.length <= cap) return ks;
    const stride = ks.length / cap; return Array.from({ length: cap }, (_, i) => ks[Math.floor(i * stride)]);
  };

  // ------------------------------------------------------------ view derivation
  const popIndex = Object.fromEntries(D.popIds.map((id, i) => [id, i]));
  app.habitatFor = (popId, m) => {
    const p = popIndex[popId]; if (p == null) return null;
    const off = (p * 12 + m) * D.nCells; const arr = D.H.subarray(off, off + D.nCells);
    return Number.isFinite(arr[0]) ? arr : null; // NaN month = unknown, never drawn as zero
  };
  function computeView() {
    const s = store.get(); const v = { densityDomain: app.monthDomain };
    const rec = D.model.receptors[D.recIndex[s.receptor]];
    if (s.mode === 'plan') {
      v.densityDomain = app.annualDomain;
      if (s.planRes?.y) {
        const w = Array.from(D.E, (e, q) => e - s.planRes.y[q]);
        v.compare = { baseline: app.baselineAnnual, plan: perArea(annualDensity(D, w)) };
        const frac = new Float64Array(D.S); const ann = new Float64Array(D.S);
        for (let q = 0; q < D.Q; q++) { frac[D.srcOf[q]] += s.planRes.y[q]; ann[D.srcOf[q]] += D.E[q]; }
        v.planFrac = Array.from(frac, (x, i) => (ann[i] > 0 ? x / ann[i] : 0));
      } else v.density = app.baselineAnnual;
    } else {
      v.density = app.monthField(s.month, (s.mode === 'sources' || s.mode === 'pathways') ? s.source : -1);
      const popId = rec?.group === 'wildlife' && (s.mode === 'exposure' || s.mode === 'sources') ? rec.id : s.pop;
      v.habitat = app.habitatFor(popId, s.month);
      v.habitatPop = popId;
      if (s.mode === 'pathways') v.tracks = app.tracksFor(s.month, s.source);
      if (s.mode === 'sources') {
        v.sourceShare = attribution(D, D.recIndex[s.receptor]).share;
        if (s.source >= 0) v.tracks = app.tracksFor(-1, s.source, 200);
      }
    }
    app.view = v;
    map.invalidate();
  }
  app.computeView = computeView;

  // ------------------------------------------------------------ layers
  map.addLayer(densityLayer(app));
  map.addLayer(habitatLayer(app));
  map.addLayer(currentsLayer(app, isNarrow() ? 800 : 1500));
  map.addLayer(reefLayer(app));
  map.addLayer(tracksLayer(app));
  map.addLayer(sourcesLayer(app));

  // ------------------------------------------------------------ plan solving
  let planSeq = 0;
  app.solvePlan = async () => {
    const s = store.get(); const p = s.plan; const seq = ++planSeq;
    store.set({ planBusy: true, planError: null });
    const lam = MODES.find((m) => m.id === p.mode).lam ?? p.lam;
    try {
      let res;
      if (s.api) {
        const r = await solveRemote({ mode: p.mode, budget: p.budget, lam, annual_cap_share: p.annualCap || null, monthly_cap_share: p.monthlyCap || null });
        if (seq !== planSeq) return;
        const y = r.plan.y ? Float64Array.from(r.plan.y) : null;
        res = { origin: 'scipy', budget: p.budget, lam, y, ev: y ? evaluatePlan(D, y, lam) : null, api: r,
          status: r.plan.feasibility_status, binding: r.plan.binding_constraints, elapsed: r.elapsed_ms };
      } else {
        const pc = precomputedPlan(D, p.mode, p.budget, lam);
        if (seq !== planSeq) return;
        res = { origin: 'precomputed', budget: pc.budget, lam: pc.lam, y: pc.y, ev: pc.y ? evaluatePlan(D, pc.y, pc.lam) : null,
          status: pc.y ? 'optimal' : 'not precomputed', key: pc.key };
      }
      store.set({ planRes: res, planBusy: false });
    } catch (e) {
      if (seq === planSeq) store.set({ planBusy: false, planError: e.message });
    }
  };
  let planTimer = null;
  app.setPlan = (patch) => {
    store.set({ plan: { ...store.get().plan, ...patch } });
    clearTimeout(planTimer); planTimer = setTimeout(app.solvePlan, store.get().api ? 140 : 0);
  };

  // ------------------------------------------------------------ actions
  app.setMode = (mode) => {
    const s = store.get(); if (mode === s.mode) return;
    store.set({ mode, playing: false });
    if (mode === 'plan' && !s.planRes) app.solvePlan();
    if (mode === 'plan' || mode === 'evidence') map.reset();
    if (mode === 'exposure' || mode === 'sources') app.selectReceptor(s.receptor, true);
    $('#column').scrollTop = 0;
  };
  app.selectReceptor = (id, fly = true) => {
    store.set({ receptor: id });
    const rec = D.model.receptors[D.recIndex[id]];
    if (!fly || !rec) return;
    if (rec.group === 'reef') {
      const cells = rec.cells.length ? rec.cells : (D.model.receptors.find((r) => r.id === `${id}_BUF`)?.cells || []);
      if (cells.length) {
        const lon = cells.reduce((a, c) => a + D.cellLon(c), 0) / cells.length, lat = cells.reduce((a, c) => a + D.cellLat(c), 0) / cells.length;
        map.flyTo([lon, lat], 2.0);
      }
    } else map.flyTo([-68.3, 14], 1.7);
  };
  app.selectSource = (i) => {
    const next = store.get().source === i ? -1 : i;
    store.set({ source: next });
    app.restartTracks?.();
    if (next >= 0) { const src = D.model.sources[next]; map.flyTo([src.release_lon, src.release_lat], Math.max(map.k, 1.8)); }
  };

  // ------------------------------------------------------------ chrome
  const tabs = [...document.querySelectorAll('.modes button')];
  tabs.forEach((b) => b.addEventListener('click', () => app.setMode(b.dataset.mode)));
  $('.modes').addEventListener('keydown', (e) => {
    const i = tabs.indexOf(document.activeElement); if (i < 0) return;
    const j = e.key === 'ArrowRight' ? (i + 1) % tabs.length : e.key === 'ArrowLeft' ? (i + tabs.length - 1) % tabs.length : -1;
    if (j >= 0) { e.preventDefault(); tabs[j].focus(); tabs[j].click(); }
  });
  $('.provenance-btn').addEventListener('click', () => app.setMode('evidence'));
  document.querySelectorAll('[data-zoom]').forEach((b) => b.addEventListener('click', () => {
    const z = b.dataset.zoom; if (z === 'reset') map.reset(); else map.zoomAt(z === 'in' ? 1.4 : 1 / 1.4);
  }));
  $('#stage').addEventListener('keydown', (e) => map.handleKey(e));

  const tip = $('.tooltip');
  bindTips($('#column'), tip);
  bindTips($('#timeline'), tip);
  const srcs = D.model.sources;
  const reefCell = new Map();
  D.model.receptors.forEach((r) => { if (r.kind === 'footprint') r.cells.forEach((c, i) => { if (r.F[i] > 0) reefCell.set(c, r); }); });
  function hitSource(x, y) {
    if (!store.get().layers.sources || !app.sourceScreen) return -1;
    let best = -1, bd = 1e9;
    app.sourceScreen.forEach((p, i) => { if (!p) return; const d = Math.hypot(p[0] - x, p[1] - y); if (d < Math.max(8, p[2] + 3) && d < bd) { bd = d; best = i; } });
    return best;
  }
  map.on('hover', (ll, x, y) => {
    if (!ll) { tip.hidden = true; return; }
    const rows = [];
    const hit = hitSource(x, y);
    const st = store.get(); const vw = app.view;
    if (hit >= 0) {
      const s = srcs[hit];
      rows.push(`<b>${srcLabel(s)}</b><br>${num(s.annual_t)} t a year (modelled estimate, Meijer 2021)`);
      if (s.snap_km > 1) rows.push(`<span class="t-sub">released ${sig(s.snap_km)} km offshore, at the nearest open-water cell</span>`);
      if (vw.sourceShare) rows.push(`<span class="t-sub">${sig(vw.sourceShare[hit] * 100)}% of the selected receptor’s modelled exposure</span>`);
      if (vw.planFrac) rows.push(`<span class="t-sub">plan prevents ${sig(vw.planFrac[hit] * 100)}% of its annual load</span>`);
      if (st.mode === 'pathways' || st.mode === 'sources') rows.push('<span class="t-sub">Click to follow this source</span>');
    } else {
      const c = D.cellOf(ll[0], ll[1]);
      if (c >= 0) {
        const left = vw.compare && x < st.compareX * map.w;
        const field = vw.compare ? (left ? vw.compare.baseline : vw.compare.plan) : vw.density;
        if (field && field[c] > 0) rows.push(`<b>${sig(field[c])} t</b> per 1,000 km² afloat <span class="t-sub">(${vw.compare ? `annual mean, ${left ? 'baseline' : 'with plan'}` : `${MONTHS[st.month]} mean`})</span>`);
        if (vw.habitat && vw.habitat[c] > 0 && st.layers.turtles && st.mode !== 'plan') rows.push(`<span class="t-sub">${sig(vw.habitat[c] * 100)}% of the tracked turtles’ ${MONTHS[st.month]} time</span>`);
        const r = reefCell.get(c);
        if (r && st.layers.reefs) rows.push(`<span class="t-sub">${r.name.replace('Coral reefs - ', 'Reefs: ')}</span>`);
      }
    }
    if (!rows.length) { tip.hidden = true; return; }
    tip.innerHTML = rows.join('<br>'); tip.hidden = false;
    const sr = $('#stage').getBoundingClientRect();
    tip.style.left = `${Math.min(window.innerWidth - tip.offsetWidth - 8, sr.left + x + 14)}px`;
    tip.style.top = `${Math.max(8, sr.top + y - tip.offsetHeight - 12)}px`;
  });
  map.on('click', (ll, x, y) => {
    const i = hitSource(x, y);
    const mode = store.get().mode;
    if (i >= 0 && (mode === 'pathways' || mode === 'sources')) app.selectSource(i);
  });

  // swipe comparison divider
  const div = $('.divider'); const handle = div.querySelector('.handle');
  const placeDivider = () => { div.style.left = `${store.get().compareX * map.w}px`; };
  const dragTo = (clientX) => {
    const r = $('#stage').getBoundingClientRect();
    const minX = (isNarrow() ? 0 : map.inset.left) + 30;
    store.set({ compareX: Math.max(minX, Math.min(r.width - 30, clientX - r.left)) / r.width });
  };
  handle.addEventListener('pointerdown', (e) => { handle.setPointerCapture(e.pointerId); handle.dataset.drag = '1'; });
  handle.addEventListener('pointermove', (e) => { if (handle.dataset.drag) dragTo(e.clientX); });
  handle.addEventListener('pointerup', () => { delete handle.dataset.drag; });
  handle.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowLeft' ? -0.03 : e.key === 'ArrowRight' ? 0.03 : 0; if (!d) return;
    e.preventDefault(); store.set({ compareX: Math.max(0.3, Math.min(0.97, store.get().compareX + d)) });
  });
  map.on('resize', placeDivider);

  const tl = timeline(app);
  $('#timeline').append(tl.el);

  const applyInset = () => { map.setInset({ left: isNarrow() ? 0 : 384, bottom: isNarrow() ? 0 : 104 }); placeDivider(); };
  applyInset(); window.addEventListener('resize', applyInset);

  // ------------------------------------------------------------ render on change
  const panelEl = $('#panel');
  const legend = $('.map-legend');
  let panel = null;
  function legendFor(s) {
    const dom = s.mode === 'plan' ? app.annualDomain : app.monthDomain;
    return [h('div.lg-title', {}, s.mode === 'plan' ? 'Plastic afloat, annual mean' : `Plastic afloat, ${MONTHS[s.month]} mean`),
      h('div.lg-ramp', {}), h('div.lg-ax', {}, h('span', {}, sig(dom[0] * 10)), h('span', {}, `${sig(dom[1])} t per 1,000 km²`))];
  }
  store.subscribe((s, ch) => {
    if (ch.has('mode')) {
      tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === s.mode)));
      appEl.className = `mode-${s.mode}`;
    }
    if (['mode', 'month', 'source', 'receptor', 'planRes', 'pop', 'layers'].some((k) => ch.has(k))) computeView();
    if (ch.has('mode') || ch.has('receptor') || ch.has('pop')) { panel = renderPanel(app); panelEl.replaceChildren(panel.el); } else panel.update?.(s, ch);
    if (ch.has('mode') || ch.has('planRes') || ch.has('compareX')) {
      const cmp = s.mode === 'plan' && !!app.view.compare;
      div.hidden = !cmp; map.setCompare(cmp ? s.compareX : null); placeDivider();
    }
    if (ch.has('mode') || ch.has('month')) legend.replaceChildren(...legendFor(s));
    tl.update(s, ch);
  });

  apiAvailable().then((ok) => { store.set({ api: ok }); if (store.get().mode === 'plan') app.solvePlan(); });
  appEl.className = 'mode-pathways';
  computeView();
  panel = renderPanel(app); panelEl.replaceChildren(panel.el);
  tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === 'pathways')));
  legend.replaceChildren(...legendFor(store.get()));
  tl.update(store.get(), new Set(['month', 'mode', 'playing']));
  status.classList.add('is-done');
  setTimeout(() => { status.hidden = true; }, 800);
}

boot();
