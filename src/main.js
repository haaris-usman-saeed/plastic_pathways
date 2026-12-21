import { loadBundle } from './data/bundle.js';
import { createStore } from './core/store.js';
import { EarthMap } from './viz/map.js';
import { fieldsFallback, reefLayer, sourcesLayer, tracksLayer, flowLayer, staticCurrentsLayer, revealLayer, hoverLayer, paneTitleLayer, refreshRamps } from './viz/layers.js';
import {
  MODES, monthDensity, annualDensity, evaluatePlan, precomputedPlan, apiAvailable, solveRemote, attribution, tracksReaching,
} from './model/plan.js';
import { renderPanel, srcLabel } from './ui/panels.js';
import { installAtlasTools, updateMapFields, activeWindows } from './ui/atlas.js';
import { worldContextLayer } from './viz/world-context.js';
import { C, onTheme } from './viz/palette.js';
import { timeline } from './ui/timeline.js';
import { h, bindTips, sig, num, MONTHS } from './ui/dom.js';
import { createStory } from './ui/story.js';
import { installSheet } from './ui/sheet.js';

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
    // Visitors see a plain message; the technical detail stays in the console.
    status.replaceChildren(h('div.msg', {}, 'The model data could not be loaded.'),
      h('p.err', {}, 'Reload the page to try again. If this keeps happening, the data files are missing from this copy of the site.'));
  }
}

const DEFAULT_LAYERS = { density: true, currents: true, tracks: true, sources: true, reefs: true, turtles: true, overlap: true, coverage: false, worldReefs: true, worldMigration: true, worldPlastic: true, worldCurrents: true };
const TABS = ['pathways', 'exposure', 'sources', 'plan', 'evidence'];
/** #story/3 or #explore/plan in the address; otherwise first-time visitors get the story. */
function route() {
  const m = location.hash.match(/^#(story|explore)(?:\/(\w+))?$/);
  if (m?.[1] === 'story') return { ui: 'story', stage: Math.max(0, Math.min(5, (+m[2] || 1) - 1)) };
  if (m?.[1] === 'explore') return { ui: 'explore', tab: TABS.includes(m[2]) ? m[2] : 'pathways' };
  let seen = false; try { seen = localStorage.getItem('pp-visited') === '1'; } catch {}
  return seen ? { ui: 'explore', tab: 'pathways' } : { ui: 'story', stage: 0 };
}

function start(D) {
  const o = D.model.optimization;
  const r0 = route();
  const store = createStore({
    ui: r0.ui,
    mode: 'pathways', month: 8, playing: false, playback: 1, comparison: 'swipe',
    opacity: Object.fromEntries(['density','currents','tracks','sources','reefs','turtles','overlap','coverage','worldReefs','worldMigration','worldPlastic','worldCurrents'].map(k => [k, 1])),
    layers: { ...DEFAULT_LAYERS },
    receptor: 'W_EREIMB_BON', pop: 'W_EREIMB_BON', source: -1,
    plan: { mode: 'balanced', budget: o.default_budget, lam: 0.5, annualCap: 0, monthlyCap: 0 },
    planRes: null, planBusy: false, planError: null, api: null, compareX: 0.62,
  });
  const map = new EarthMap($('#stage'), { land50: D.land50, land110: D.land110, domain: D.model.domain });
  const app = { D, store, map, reducedMotion, view: {}, speed: 1 };
  window.__pp = app;
  app.paneOn = (pane, k) => !!store.get().layers[k] && (!pane.show || pane.show(k));
  map.gridInfo = { lon0: D.g.lon0, lat0: D.g.lat0, lonSpan: D.g.nx * D.g.res, latSpan: D.g.ny * D.g.res };
  map.curInfo = D.cur;
  map.glState = pane => {
    const s = store.get(); const alpha = k => app.paneOn(pane, k) ? s.opacity[k] : 0;
    return { sel: pane.sel || 0, opacity: { density: alpha('density'), habitat: app.view.habitat ? alpha('turtles') : 0,
      overlap: app.view.overlap ? alpha('overlap') : 0, coverage: alpha('coverage'), speed: 0, veil: 0.18 }};
  };
  if (map.gl) {
    map.gl.setRamps(C);
    map.gl.loadRelief(D.land50).then(() => map.invalidateAll()).catch(e => console.warn('Basemap relief unavailable', e));
  }
  onTheme(() => { refreshRamps(); map.gl?.setRamps(C); map.invalidateAll(); });
  const flyRegion = (lon, lat, z) => map.flyTo({ proj: 'region', lon, lat, z });
  const reaches = new Map();
  let revealKey = ''; // inspection handle for the console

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
        const plan = perArea(annualDensity(D, w));
        v.compare = { baseline: app.baselineAnnual, plan, avoided: app.baselineAnnual.map((x,i) => Math.max(0,x-plan[i])) };
        const frac = new Float64Array(D.S); const ann = new Float64Array(D.S);
        for (let q = 0; q < D.Q; q++) { frac[D.srcOf[q]] += s.planRes.y[q]; ann[D.srcOf[q]] += D.E[q]; }
        v.planFrac = Array.from(frac, (x, i) => (ann[i] > 0 ? x / ann[i] : 0));
        v.planRank = new Array(D.S).fill(null);
        [...frac.keys()].filter((i) => frac[i] > 0.5).sort((a, b) => frac[b] - frac[a]).forEach((i, k) => { v.planRank[i] = k; });
      } else v.density = app.baselineAnnual;
    } else {
      v.density = app.monthField(s.month, (s.mode === 'sources' || s.mode === 'pathways') ? s.source : -1);
      const popId = rec?.group === 'wildlife' && (s.mode === 'exposure' || s.mode === 'sources') ? rec.id : s.pop;
      v.habitat = app.habitatFor(popId, s.month);
      v.habitatPop = popId;
      if (s.mode === 'pathways') v.tracks = app.tracksFor(s.month, s.source);
      if (s.mode === 'sources') {
        v.sourceShare = attribution(D, D.recIndex[s.receptor]).share;
        // rank numbers drawn beside the circles; the panels list rivers in the same order
        v.shareRank = new Array(D.S).fill(null);
        [...v.sourceShare.keys()].filter((i) => v.sourceShare[i] > 0).sort((a, b) => v.sourceShare[b] - v.sourceShare[a]).forEach((i, k) => { v.shareRank[i] = k; });
        if (s.source >= 0) v.tracks = app.tracksFor(-1, s.source, 200);
      }
    }
    app.ccwNow = activeWindows(rec, s.month).length > 0;
    if (['exposure','sources'].includes(s.mode) && v.density && rec) {
      const weights = rec.group === 'wildlife' ? v.habitat : null;
      if (weights || rec.cells?.length) {
        v.overlap = new Float32Array(D.nCells);
        if (weights) for (let c = 0; c < D.nCells; c++) v.overlap[c] = Math.max(0, v.density[c] * weights[c]);
        else rec.cells.forEach((c,i) => { v.overlap[c] = v.density[c] * (rec.F?.[i] ?? 1); });
      }
    }
    const key = s.mode === 'sources' && s.source < 0 ? s.receptor : '';
    if (key !== revealKey) {
      revealKey = key; app.reveal = null;
      if (key && rec) {
        if (!reaches.has(key)) {
          const cells = new Set(rec.cells?.filter((c,i) => (rec.F?.[i] ?? 1) > 0) || []);
          if (rec.group === 'wildlife') for (let m=0;m<12;m++) app.habitatFor(rec.id,m)?.forEach((w,c)=>{if(w>0) cells.add(c);});
          reaches.set(key, tracksReaching(D, cells));
        }
        const rank = [...v.sourceShare.keys()].sort((a,b)=>v.sourceShare[b]-v.sourceShare[a]).slice(0,6);
        app.revealAt = reducedMotion ? 0 : performance.now();
        app.reveal = {t0:performance.now(), tracks:rank.flatMap((src,i)=>reaches.get(key).filter(t=>t.src===src).slice(0,6).map(t=>({...t,rank:i,share:v.sourceShare[src]})))};
      }
    }
    app.view = v;
    updateMapFields(app);
    map.invalidate();
  }
  app.computeView = computeView;

  // ------------------------------------------------------------ layers
  map.addLayer(fieldsFallback(app));
  map.addLayer(flowLayer(app, isNarrow() ? 550 : 950));
  map.addLayer(staticCurrentsLayer(app));
  map.addLayer(reefLayer(app));
  map.addLayer(tracksLayer(app));
  map.addLayer(sourcesLayer(app));
  map.addLayer(revealLayer(app));
  map.addLayer(hoverLayer(app));
  map.addLayer(paneTitleLayer(app));
  map.addLayer(worldContextLayer(app));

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
    if (mode === 'plan') { map.setProjection('region'); map.focusRegion(); }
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
        flyRegion(lon, lat, 2);
      }
    } else flyRegion(-68.3, 14, 1.7);
  };
  app.selectSource = (i) => {
    const next = store.get().source === i ? -1 : i;
    store.set({ source: next });
    app.restartTracks?.();
    if (next >= 0) { const src = D.model.sources[next]; flyRegion(src.release_lon, src.release_lat, 1.8); }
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
    const z = b.dataset.zoom; if (z === 'reset') app.enterRegion(); else map.zoomAt(z === 'in' ? 1.4 : 1 / 1.4);
  }));
  $('#stage').addEventListener('keydown', (e) => { if (e.target === e.currentTarget) map.handleKey(e); });

  const tip = $('.tooltip');
  bindTips($('#column'), tip);
  bindTips($('#timeline'), tip);
  const srcs = D.model.sources;
  const reefCell = new Map();
  D.model.receptors.forEach((r) => { if (r.kind === 'footprint') r.cells.forEach((c, i) => { if (r.F[i] > 0) reefCell.set(c, r); }); });
  function hitSource(x, y, pane) {
    if (!store.get().layers.sources || pane?.kind === 'overview') return -1;
    let best = -1, bd = 1e9;
    const v = map.view(pane || map.paneAt(x,y));
    srcs.forEach((src, i) => {
      const point = v.project(src.release_lon,src.release_lat); if(!point)return;
      const d = Math.hypot(point[0]-x,point[1]-y);
      if(d < 12 && d < bd){bd=d;best=i;}
    });
    return best;
  }
  map.on('hover', (ll, x, y, pane) => {
    app.hoverLL = ll; app.hoverPane = pane;
    if (!ll) { tip.hidden = true; return; }
    const rows = [];
    const hit = hitSource(x, y, pane);
    const st = store.get(); const vw = app.view;
    if (hit >= 0) {
      const s = srcs[hit];
      rows.push(`<b>${srcLabel(s)}</b><br>${num(s.annual_t)} t a year (modelled estimate, Meijer 2021)`);
      if (s.snap_km > 1) rows.push(`<span class="t-sub">released ${sig(s.snap_km)} km offshore, at the nearest open-water cell</span>`);
      if (vw.sourceShare) rows.push(`<span class="t-sub">${sig(vw.sourceShare[hit] * 100)}% of the selected habitat’s modelled overlap</span>`);
      if (vw.planFrac) rows.push(`<span class="t-sub">plan prevents ${sig(vw.planFrac[hit] * 100)}% of its annual load</span>`);
      if (st.mode === 'pathways' || st.mode === 'sources') rows.push('<span class="t-sub">Click to follow this source</span>');
    } else {
      const c = D.cellOf(ll[0], ll[1]);
      if (c >= 0) {
        const left = (pane?.sel || 0) === 0;
        const field = vw.compare ? ([vw.compare.baseline,vw.compare.plan,vw.compare.avoided][pane?.sel || 0]) : vw.density;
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
  map.on('click', (ll, x, y, pane) => {
    if (map.proj !== 'region' && ll && D.cellOf(ll[0], ll[1]) >= 0) { app.enterRegion(); return; }
    const i = hitSource(x, y, pane);
    const mode = store.get().mode;
    if (i >= 0 && (mode === 'pathways' || mode === 'sources')) { app.selectSource(i); return; }
    // Clicking a reef shows the rivers behind it (the explorer switches to "Find the source").
    const c = ll ? D.cellOf(ll[0], ll[1]) : -1; const reef = c >= 0 && store.get().layers.reefs ? reefCell.get(c) : null;
    if (!reef || mode === 'plan' || mode === 'evidence') return;
    if (store.get().ui === 'explore' && mode !== 'sources' && mode !== 'exposure') app.setMode('sources');
    app.selectReceptor(reef.id, true);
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

  const tools = installAtlasTools(app);
  const tl = timeline(app);
  $('#timeline').append(tl.el);

  // ------------------------------------------------------------ frame: margin column, timeline, mobile sheet
  let sheetInfo = null;
  const tlOn = () => !appEl.classList.contains('tl-off');
  const applyInset = () => {
    const narrow = isNarrow();
    const tlH = tlOn() ? (narrow ? 86 : 104) : 0;
    const sheetH = narrow && sheetInfo ? Math.min(sheetInfo.visible, sheetInfo.peek) : 0;
    appEl.style.setProperty('--sheet-vis', `${narrow && sheetInfo ? sheetInfo.visible : 0}px`);
    appEl.style.setProperty('--map-bottom', `${sheetH + tlH}px`);
    map.setInset({ left: narrow || appEl.classList.contains('panel-closed') ? 0 : 384, bottom: sheetH + tlH });
    placeDivider();
  };
  app.applyInset = applyInset;
  app.setTimelineVisible = (on) => { appEl.classList.toggle('tl-off', !on); $('#timeline').hidden = !on; applyInset(); };
  const sheet = installSheet(app, $('#column'), (info) => {
    const was = sheetInfo; sheetInfo = info;
    if (!was || !info || was.state !== info.state) applyInset(); else appEl.style.setProperty('--sheet-vis', `${info.visible}px`);
  });
  app.sheet = sheet;
  applyInset(); window.addEventListener('resize', applyInset);

  // ------------------------------------------------------------ render on change
  const panelEl = $('#panel');
  const legend = $('.map-legend');
  let panel = null;
  function legendFor(s) {
    const dom = s.mode === 'plan' ? app.annualDomain : app.monthDomain;
    const L = s.layers; const rows = [];
    if (L.density) rows.push(h('div.lg-title', {}, s.mode === 'plan' ? 'Plastic afloat, annual mean' : `Plastic afloat, ${MONTHS[s.month]} mean`),
      h('div.lg-ramp', {}), h('div.lg-ax', {}, h('span', {}, sig(dom[0] * 10)), h('span', {}, `${sig(dom[1])} t per 1,000 km²`)));
    const key = (cls, text) => h('div.lg-key', {}, h(`i.lg-sw.${cls}`), text);
    if (L.sources) rows.push(key('src', s.mode === 'sources' ? 'River outlet, sized by share; numbers rank them' : s.mode === 'plan' ? (app.view.planFrac ? 'River outlet; green wedge = share stopped, numbers rank by tonnes' : 'River outlet, sized by tonnes') : 'River outlet, sized by tonnes'));
    if (L.tracks && s.mode !== 'plan') rows.push(key('trk', 'Simulated drift path'));
    if (L.reefs && map.proj === 'region') rows.push(key('reef', 'Mapped coral reef'));
    if (L.turtles && app.view.habitat && s.mode !== 'plan') rows.push(key('hab', 'Turtle habitat (tracked)'));
    if (L.overlap && app.view.overlap) rows.push(key('ovl', 'Overlap with habitat (exposure proxy)'));
    return rows;
  }
  store.subscribe((s, ch) => {
    if (ch.has('ui')) {
      appEl.classList.toggle('ui-story', s.ui === 'story'); appEl.classList.toggle('ui-explore', s.ui === 'explore');
      uiBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ui === s.ui)));
    }
    if (ch.has('mode')) {
      tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === s.mode)));
      tabs.find((b) => b.dataset.mode === s.mode)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      for (const cls of [...appEl.classList]) if (cls.startsWith('mode-')) appEl.classList.remove(cls);
      appEl.classList.add(`mode-${s.mode}`);
    }
    if (['mode', 'month', 'source', 'receptor', 'planRes', 'pop', 'layers'].some((k) => ch.has(k))) computeView();
    if (s.ui === 'explore') {
      if (ch.has('ui') || ch.has('mode') || ch.has('receptor') || ch.has('pop')) { panel = renderPanel(app); panelEl.replaceChildren(panel.el); } else panel?.update?.(s, ch);
    } else story.update(s, ch);
    if (['mode','planRes','compareX','comparison','overview'].some(k=>ch.has(k))) { tools.layout(s); placeDivider(); }
    if (ch.has('opacity')) map.invalidateAll();
    app.speed = s.playback;
    tools.update(s);
    if (['mode', 'month', 'layers', 'receptor', 'planRes'].some((k) => ch.has(k))) legend.replaceChildren(...legendFor(s));
    tl.update(s, ch);
  });

  // ------------------------------------------------------------ two ways in: guided story and the full explorer
  const story = createStory(app);
  app.story = story;
  const uiBtns = [...document.querySelectorAll('[data-ui]')];
  app.enterExplore = (tab) => {
    const s = store.get();
    story.unmount();
    try { localStorage.setItem('pp-visited', '1'); } catch {}
    const mode = tab || (s.mode === 'plan' && s.planRes ? 'plan' : TABS.includes(s.mode) ? s.mode : 'pathways');
    store.set({ ui: 'explore', layers: { ...DEFAULT_LAYERS }, opacity: Object.fromEntries(Object.keys(s.opacity).map((k) => [k, 1])), playing: false });
    app.setTimelineVisible(true);
    if (mode !== store.get().mode) app.setMode(mode);
    else { panel = renderPanel(app); panelEl.replaceChildren(panel.el); if (mode === 'plan' && !store.get().planRes) app.solvePlan(); }
    history.replaceState(null, '', `#explore/${store.get().mode}`);
    $('#column').scrollTop = 0;
  };
  app.enterStory = (stage = 0) => {
    store.set({ ui: 'story', playing: false });
    story.mount(panelEl, $('#column'), stage);
  };
  uiBtns.forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.ui === store.get().ui) return;
    if (b.dataset.ui === 'story') app.enterStory(0); else app.enterExplore();
  }));
  window.addEventListener('popstate', () => {
    const r = route();
    if (r.ui === 'story') app.enterStory(r.stage); else app.enterExplore(r.tab);
  });
  // keep the address in step with the explorer's tab so it can be shared
  store.subscribe((s, ch) => { if (s.ui === 'explore' && ch.has('mode')) history.replaceState(null, '', `#explore/${s.mode}`); });

  apiAvailable().then((ok) => { store.set({ api: ok }); if (store.get().mode === 'plan' && store.get().ui === 'explore') app.solvePlan(); });
  appEl.classList.add('mode-pathways', `ui-${r0.ui}`);
  uiBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.ui === r0.ui)));
  computeView();
  if (r0.ui === 'story') story.mount(panelEl, $('#column'), r0.stage);
  else { panel = renderPanel(app); panelEl.replaceChildren(panel.el); if (r0.tab !== 'pathways') app.setMode(r0.tab); }
  tabs.forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === store.get().mode)));
  tabs.find((b) => b.dataset.mode === store.get().mode)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  legend.replaceChildren(...legendFor(store.get()));
  tools.layout(store.get()); tools.update(store.get());
  tl.update(store.get(), new Set(['month', 'mode', 'playing']));
  onTheme(() => { if (store.get().ui === 'explore') { panel = renderPanel(app); panelEl.replaceChildren(panel.el); } legend.replaceChildren(...legendFor(store.get())); tl.update(store.get(), new Set(['playing'])); });
  status.classList.add('is-done');
  setTimeout(() => { status.hidden = true; }, 800);
}

boot();
