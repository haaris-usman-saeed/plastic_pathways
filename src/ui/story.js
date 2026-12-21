// Guided story: six stages told over the same Earth, store, layers and model as the explorer.
// Every figure is computed from the bundle when the page loads; none is typed into the copy.
import { h, num, pct, MONTHS, MON, dayLabel } from './dom.js';
import { evidenceLine } from './evidence.js';
import { srcLabel, recLabel } from './panels.js';
import { attribution, evaluatePlan, precomputedPlan, MONTH_START, monthOfDay } from '../model/plan.js';

export const STORY_LAYERS = {
  base: { density: false, currents: false, tracks: false, sources: false, reefs: false, turtles: false, overlap: false, coverage: false, worldReefs: false, worldMigration: false, worldPlastic: false, worldCurrents: false },
};
const L = (...on) => ({ ...STORY_LAYERS.base, ...Object.fromEntries(on.map((k) => [k, true])) });
const OP = (store, density) => ({ ...store.get().opacity, density }); // the field steps back when paths and overlap carry the story

export const CHOICES = [
  { id: 'mass', label: 'Stop the most plastic', note: 'Remove as many tonnes as the budget allows, wherever they are.' },
  { id: 'wildlife', label: 'Protect turtles', note: 'Cut plastic overlap with the three tracked turtle populations.' },
  { id: 'reef', label: 'Protect coral reefs', note: 'Cut plastic overlap with the mapped reef regions.' },
  { id: 'balanced', label: 'Balance both', note: 'Give turtles and reefs equal weight.' },
];
const LAM = { mass: 0.5, wildlife: 1, reef: 0, balanced: 0.5 };
const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)]}`;

/** Month ranges such as "Jan–Mar, Oct", wrapping over the new year. */
export function monthRanges(on) {
  const n = on.filter(Boolean).length;
  if (n === 12) return 'all year'; if (!n) return 'none';
  const runs = [];
  for (let i = 0; i < 12; i++) {
    if (!on[i] || on[(i + 11) % 12]) continue;
    let j = i; while (on[(j + 1) % 12] && (j + 1) % 12 !== i) j++;
    runs.push([i, j % 12]);
  }
  return runs.map(([a, b]) => (a === b ? MON[a] : `${MON[a]}–${MON[b]}`)).join(', ');
}

export function createStory(app) {
  const { D, store, map } = app; const m = D.model; const o = m.optimization; const S = m.sources;
  const totalT = S.reduce((a, s) => a + s.annual_t, 0);
  const byTonnes = S.map((s, i) => i).sort((a, b) => S[b].annual_t - S[a].annual_t);
  const tonnesRank = new Map(byTonnes.map((i, r) => [i, r + 1]));
  const recOf = (id) => m.receptors[D.recIndex[id]];
  const atCache = new Map();
  const attr = (id) => { if (!atCache.has(id)) atCache.set(id, attribution(D, D.recIndex[id])); return atCache.get(id); };
  const ranked = (id) => { const sh = attr(id).share; return [...sh.keys()].filter((i) => sh[i] > 0).sort((a, b) => sh[b] - sh[a]); };
  const habitats = [
    ...m.receptors.filter((r) => r.group === 'wildlife' && r.baseline_R > 0),
    ...m.receptors.filter((r) => r.kind === 'footprint' && r.baseline_R > 0),
  ];
  const domainCam = () => map.fitBox([m.domain.lon_min, m.domain.lat_min, m.domain.lon_max, m.domain.lat_max], 'region', 0.04);
  const budgets = o.budgets.filter((b) => b > 0);
  const defaultBudgetIdx = Math.max(0, budgets.findIndex((b) => Math.abs(b - o.default_budget) < 1));

  // Stage 4: real habitats whose largest contributor is a comparatively small river. Rule, not hand-picking:
  // at least three rivers each send 5% or more, and the top contributor ranks below 5th by tonnes released.
  const discoveries = habitats.map((rec) => {
    const order = ranked(rec.id); const sh = attr(rec.id).share;
    if (order.length < 1 || order.filter((i) => sh[i] >= 0.05).length < 3) return null;
    const top = order[0]; const rank = tonnesRank.get(top);
    return rank > 5 ? { rec, top, rank, share: sh[top], largest: byTonnes[0], largestShare: sh[byTonnes[0]] } : null;
  }).filter(Boolean).sort((a, b) => b.rank - a.rank);

  const st = {
    stage: 0, habitat: habitats.find((r) => r.id === 'R_GREATERANT')?.id || habitats[0].id,
    choice: null, budgetIdx: defaultBudgetIdx, revealed: false, example: 0,
  };

  // ------------------------------------------------------------------ plan maths (precomputed set only)
  function planFor(mode, b) {
    const pc = precomputedPlan(D, mode, b, LAM[mode]);
    return pc.y ? { pc, ev: evaluatePlan(D, pc.y, pc.lam) } : null;
  }
  function comparison() {
    const b = budgets[st.budgetIdx];
    const conv = planFor('mass', b);
    const optMode = st.choice === 'mass' ? 'balanced' : st.choice;
    const opt = planFor(optMode, b);
    return { b, conv, opt, optMode };
  }
  function setPlanOnMap(show) {
    if (!show) { store.set({ planRes: null }); return; }
    const mode = st.choice || 'balanced'; const b = budgets[st.budgetIdx];
    const p = planFor(mode, b); if (!p) { store.set({ planRes: null }); return; }
    store.set({
      plan: { ...store.get().plan, mode, budget: b, lam: LAM[mode], annualCap: 0, monthlyCap: 0 },
      planRes: { origin: 'precomputed', budget: p.pc.budget, lam: p.pc.lam, y: p.pc.y, ev: p.ev, status: 'optimal', key: p.pc.key },
    });
  }

  // ------------------------------------------------------------------ stage definitions
  const stages = [
    {
      key: 'problem', short: 'The problem', timeline: false,
      apply() {
        store.set({ mode: 'pathways', source: -1, month: 8, layers: L('density', 'sources', 'worldPlastic', 'worldCurrents'), planRes: null, opacity: OP(store, 1) });
        app.setBasemap?.('planetary');   // the opening globe is the satellite Earth
        map.flyTo({ proj: 'globe', lon: map.domainCenter[0] + 6, lat: 20, z: 1 });
        clearTimeout(st.spinT); st.spinT = setTimeout(() => { if (st.stage === 0 && map.proj === 'globe') map.startSpin(); }, 1900);
      },
      render() {
        const reefs = m.receptors.filter((r) => r.kind === 'footprint').length;
        const pops = m.populations.filter((p) => p.eligible).length;
        return [
          h('h2.story-q', {}, 'Where should we stop plastic to protect the most marine life?'),
          h('p.story-lede', {}, 'Plastic flows from rivers into the ocean. With limited resources, we cannot stop it everywhere. Where we intervene matters.'),
          h('p.story-scope', {}, `This model follows ${S.length} river outlets around the Gulf of Mexico, the Caribbean and the western North Atlantic, carried by the surface currents of 2012, and asks where their plastic meets ${pops} tracked sea-turtle populations and ${reefs} reef regions.`),
          h('p.story-hint', {}, 'The lines on the globe are schematic global currents and plastic accumulation zones, drawn for context. The modelled region is the outlined box.'),
          evidenceLine('schematic', 'published'),
        ];
      },
    },
    {
      key: 'follow', short: 'Follow the plastic', timeline: true,
      apply() {
        store.set({ mode: 'pathways', source: st.source ?? -1, layers: L('density', 'currents', 'tracks', 'sources'), planRes: null, opacity: OP(store, 1) });
        const s = st.source ?? -1;
        if (s >= 0) map.flyTo({ proj: 'region', lon: S[s].release_lon, lat: S[s].release_lat, z: 1.25 });
        else map.flyTo(domainCam());
        app.revealOrder = Object.fromEntries(byTonnes.map((i, r) => [i, r]));
        app.revealAt = app.reducedMotion ? 0 : performance.now() + 500;
      },
      render() {
        const fate = m.transport.stats.final_fate;
        const list = h('ol.river-list', {}, ...byTonnes.slice(0, 8).map((i) => h('li', {}, h('button.river', {
          type: 'button', 'data-i': i, 'aria-pressed': String(st.source === i), onclick: () => pickRiver(i),
        }, h('span.rv-name', {}, srcLabel(S[i])), h('span.rv-val.num', {}, `${num(S[i].annual_t)} t`),
          h('span.rv-bar', { 'aria-hidden': 'true' }, h('i', { style: { width: `${(100 * S[i].annual_t / S[byTonnes[0]].annual_t).toFixed(1)}%` } }))))));
        st.riverCard = h('div.river-card', { 'aria-live': 'polite' });
        drawRiverCard();
        return [
          h('h2', {}, 'Follow the plastic'),
          h('p.story-lede', {}, `We studied ${S.length} river outlets and simulated how floating plastic from each travels through the ocean.`),
          h('p', {}, `Together they release an estimated ${num(totalT)} tonnes of floating plastic a year. In the model, ${pct(fate.beached)} of it washes ashore somewhere within six months; the rest drifts, sometimes for hundreds of kilometres.`),
          h('h3', {}, 'Pick a river to see where its plastic goes'),
          st.riverCard, list,
          h('p.story-hint', {}, 'Amber trails are simulated particles released in the month shown below the map. Press play to run through the year.'),
          evidenceLine('published', 'simulated'),
        ];
      },
    },
    {
      key: 'life', short: 'Where plastic meets life', timeline: true,
      apply() {
        store.set({ mode: 'sources', layers: L('density', 'tracks', 'sources', 'reefs', 'turtles', 'overlap'), planRes: null, source: st.traced ?? -1, opacity: OP(store, 0.4) });
        selectHabitat(st.habitat, { fly: true, keepTrace: true });
      },
      render() {
        st.lifeBox = h('div.life');
        drawLife();
        return [
          h('h2', {}, 'Where plastic meets life'),
          h('p.story-lede', {}, 'Plastic released from different rivers can reach very different habitats.'),
          st.lifeBox,
          h('p.story-caveat', {}, 'Overlap means plastic and habitat share the same water at the same time: a potential exposure. The model does not show ingestion, injury or death.'),
          evidenceLine('observed', 'simulated', 'proxy'),
        ];
      },
    },
    {
      key: 'discovery', short: 'The unexpected discovery', timeline: false,
      apply() {
        const d = discoveries[st.example % Math.max(1, discoveries.length)];
        store.set({ mode: 'sources', layers: L('density', 'tracks', 'sources', 'reefs', 'turtles', 'overlap'), planRes: null, source: -1, opacity: OP(store, 0.4) });
        if (d) app.selectReceptor(d.rec.id, true);
      },
      render() {
        st.discBox = h('div.disc');
        drawDiscovery();
        return [
          h('h2', {}, 'Should we simply clean up the biggest polluters?'),
          st.discBox,
          h('p.story-lede', {}, 'A smaller river can matter more to a particular habitat because of where its plastic travels.'),
          evidenceLine('published', 'simulated', 'proxy'),
        ];
      },
    },
    {
      key: 'solve', short: 'Your turn', timeline: false,
      apply() {
        store.set({ mode: 'plan', layers: L('density', 'sources', 'reefs'), source: -1, opacity: OP(store, 1) });
        setPlanOnMap(st.revealed && !!st.choice);
        map.flyTo(domainCam());
      },
      render() {
        const choiceBox = h('div.choices', { role: 'radiogroup', 'aria-label': 'What would you prioritise?' },
          ...CHOICES.map((c) => h('label.choice', {}, h('input', { type: 'radio', name: 'story-choice', value: c.id, checked: st.choice === c.id, onchange: () => { st.choice = c.id; drawSolve(); } }),
            h('span.ch-label', {}, c.label), h('span.ch-note', {}, c.note))));
        const out = h('output.budget-out', { for: 'story-budget' });
        const slider = h('input#story-budget', { type: 'range', min: 0, max: budgets.length - 1, step: 1, value: st.budgetIdx, 'aria-label': 'Cleanup budget',
          oninput: (e) => { st.budgetIdx = +e.target.value; drawSolve(); } });
        st.solve = { out, slider, see: h('button.btn', { type: 'button', onclick: () => { st.revealed = true; drawSolve(); setPlanOnMap(true); } }, 'See what happens'), results: h('div.solve-results', { 'aria-live': 'polite' }) };
        drawSolve();
        return [
          h('h2', {}, 'You have a limited cleanup budget. Where would you spend it?'),
          h('fieldset.field', {}, h('legend', {}, 'What would you prioritise?'), choiceBox),
          h('div.field', {}, h('label.lab', { for: 'story-budget' }, 'Budget ', out), slider,
            h('p.note.tight', {}, 'Budgets are a share of what it would cost, in the model’s relative units, to stop all the plastic that can be stopped. They are not money.')),
          h('div.story-actions', {}, st.solve.see),
          st.solve.results,
          evidenceLine('optimised', 'hypothetical', 'proxy'),
        ];
      },
    },
    {
      key: 'action', short: 'From model to action', timeline: false,
      apply() {
        if (!st.choice) st.choice = 'balanced';
        store.set({ mode: 'plan', layers: L('density', 'sources', 'reefs'), source: -1, comparison: 'swipe', opacity: OP(store, 0.6) });
        setPlanOnMap(true);
        map.flyTo(domainCam());
        try { localStorage.setItem('pp-visited', '1'); } catch {}
      },
      render() {
        st.actionBox = h('div.action');
        drawAction();
        return [
          h('h2', {}, 'From model to action'),
          st.actionBox,
        ];
      },
    },
  ];

  // ------------------------------------------------------------------ stage 2 helpers
  function pickRiver(i) {
    st.source = st.source === i ? -1 : i;
    store.set({ source: st.source });
    app.restartTracks?.();
    if (st.source >= 0) map.flyTo({ proj: 'region', lon: S[i].release_lon, lat: S[i].release_lat, z: 1.25 });
    else map.flyTo(domainCam());
    sections[1].querySelectorAll('.river').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.i === st.source)));
    drawRiverCard();
  }
  function drawRiverCard() {
    if (!st.riverCard) return;
    const i = st.source ?? -1;
    if (i < 0) { st.riverCard.replaceChildren(); return; }
    const f = m.transport.fate_by_source[S[i].source_id];
    st.riverCard.replaceChildren(
      h('p', {}, h('b', {}, srcLabel(S[i])), `: about ${num(S[i].annual_t)} tonnes a year (${ordinal(tonnesRank.get(i))} largest of ${S.length}). In the model, ${pct(f[2])} of it washes ashore within six months and ${pct(f[1])} is still afloat.`),
      h('button.link-btn', { type: 'button', onclick: () => pickRiver(i) }, 'Show all rivers again'));
  }

  // ------------------------------------------------------------------ stage 3: the reef → river reveal
  function selectHabitat(id, { fly = true, keepTrace = false } = {}) {
    st.habitat = id;
    if (!keepTrace) st.traced = -1;
    const rec = recOf(id);
    const w = (rec.ccw?.windows || [])[0];
    const patch = { receptor: id, source: st.traced ?? -1 };
    if (w) patch.month = monthOfDay(w.start_day);
    store.set(patch);
    if (fly) app.selectReceptor(id, true);
    drawLife();
  }
  function trace(i) {
    st.traced = st.traced === i ? -1 : i;
    store.set({ source: st.traced });
    app.restartTracks?.();
    if (st.traced < 0) app.selectReceptor(st.habitat, true);
    else map.flyTo({ proj: 'region', lon: S[i].release_lon, lat: S[i].release_lat, z: 1.6 });
    drawLife();
  }
  function resetLife() {
    st.traced = -1;
    selectHabitat(habitats.find((r) => r.id === 'R_GREATERANT')?.id || habitats[0].id);
  }
  function drawLife() {
    if (!st.lifeBox) return;
    const rec = recOf(st.habitat); const sh = attr(rec.id).share; const order = ranked(rec.id);
    const isW = rec.group === 'wildlife';
    const name = recLabel(D, rec, true);
    const sel = h('select.select#story-habitat', { onchange: (e) => selectHabitat(e.target.value) },
      h('optgroup', { label: 'Sea turtles (satellite-tracked)' }, ...habitats.filter((r) => r.group === 'wildlife').map((r) => h('option', { value: r.id, selected: r.id === rec.id }, recLabel(D, r)))),
      h('optgroup', { label: 'Coral reefs (mapped)' }, ...habitats.filter((r) => r.group !== 'wildlife').map((r) => h('option', { value: r.id, selected: r.id === rec.id }, recLabel(D, r)))));
    const top = order.slice(0, 5);
    const rows = h('ol.contrib', {}, ...top.map((i, k) => h('li', {}, h('button.contrib-row', {
      type: 'button', 'aria-pressed': String(st.traced === i), onclick: () => trace(i),
      'aria-label': `${k + 1}. ${srcLabel(S[i])}: ${pct(sh[i])} of the plastic reaching ${name}. ${st.traced === i ? 'Tracing; press to show all paths.' : 'Press to trace its paths.'}`,
    }, h('span.cr-rank.num', { 'aria-hidden': 'true' }, k + 1), h('span.cr-name', {}, srcLabel(S[i]), h('small', {}, `${num(S[i].annual_t)} t a year · ${ordinal(tonnesRank.get(i))} by size`)),
      h('span.cr-val.num', {}, pct(sh[i])), h('span.cr-bar', { 'aria-hidden': 'true' }, h('i', { style: { width: `${(100 * sh[i] / sh[top[0]]).toFixed(1)}%` } }))))));
    const wins = rec.ccw?.windows || [];
    const winMonths = new Set(); wins.forEach((w) => { for (let mth = 0; mth < 12; mth++) { const lo = MONTH_START[mth], hi = (MONTH_START[mth + 1] ?? 366) - 1; const hit = w.end_day >= w.start_day ? w.start_day <= hi && w.end_day >= lo : w.start_day <= hi || w.end_day >= lo; if (hit) winMonths.add(mth); } });
    const em = wins[0]?.dominant_emission_months || [];
    const timing = wins.length ? h('div.timing', {},
      h('p', {}, h('b', {}, 'When it matters most. '), `The first critical window, when overlap is in this habitat’s top tenth of days, ${wins[0].start_day === wins[0].end_day ? `falls on ${dayLabel(wins[0].start_day)}` : `runs from ${dayLabel(wins[0].start_day)} to ${dayLabel(wins[0].end_day)}`}${wins.length > 1 ? `, with ${wins.length - 1} more window${wins.length > 2 ? 's' : ''} later` : ''}.${em.length ? ` That plastic mostly left the rivers in ${em.slice(0, 2).map((x) => MONTHS[x.month - 1]).join(' and ')}.` : ''}`),
      h('div.month-chips', { role: 'group', 'aria-label': 'Months with critical overlap windows' }, ...[...winMonths].sort((a, b) => a - b).map((mth) => h('button.chip', { type: 'button', 'aria-pressed': String(store.get().month === mth), onclick: () => { store.set({ month: mth, playing: false }); drawLife(); } }, MON[mth])))) : null;
    const traced = st.traced >= 0 ? st.traced : -1;
    st.lifeBox.replaceChildren(
      h('label.lab', { for: 'story-habitat' }, 'Choose a habitat, or click a reef on the map'), sel,
      h('h3.trace-q', {}, isW ? `Which rivers send plastic toward ${name}?` : `Which rivers send plastic toward the ${name}?`),
      ...(order.length ? [
        h('p.note.tight', {}, traced >= 0 ? `Showing every simulated path from ${srcLabel(S[traced])} over the year.` : 'The numbers match the labels on the map. Lines show simulated paths that actually reached this habitat.'),
        rows,
        h('div.story-actions.tight', {},
          traced < 0 ? h('button.btn', { type: 'button', onclick: () => trace(top[0]) }, 'Trace a source') : h('button.btn.btn-quiet', { type: 'button', onclick: () => trace(traced) }, 'Show all paths again'),
          h('button.link-btn', { type: 'button', onclick: resetLife }, 'Reset')),
        timing,
      ] : [h('p.callout', {}, 'None of the modelled rivers reaches this habitat under the 2012 currents.')]).filter(Boolean),
    );
  }

  // ------------------------------------------------------------------ stage 4: size is not influence
  function drawDiscovery() {
    if (!st.discBox) return;
    if (!discoveries.length) { st.discBox.replaceChildren(h('p', {}, 'In this model the largest rivers are also the largest contributors to every habitat.')); return; }
    const d = discoveries[st.example % discoveries.length];
    const big = S[d.largest], small = S[d.top];
    const name = recLabel(D, d.rec, true);
    const bar = (v, max, cls) => h(`span.pair-bar.${cls}`, { 'aria-hidden': 'true' }, h('i', { style: { width: `${(100 * v / max).toFixed(1)}%` } }));
    const max = Math.max(big.annual_t / totalT, small.annual_t / totalT, d.share, d.largestShare || 0);
    const row = (src, rank, share, who) => h('div.pair', {},
      h('div.pair-name', {}, h('b', {}, who), srcLabel(src)),
      h('div.pair-row', {}, h('span.pair-k', {}, 'Share of all river plastic'), bar(src.annual_t / totalT, max, 'rel'), h('span.pair-v.num', {}, pct(src.annual_t / totalT))),
      h('div.pair-row', {}, h('span.pair-k', {}, `Share reaching ${name}`), bar(share || 0, max, 'reach'), h('span.pair-v.num', {}, pct(share || 0))));
    st.discBox.replaceChildren(
      h('p', {}, `Take the ${name}. The river sending them the most plastic is ${srcLabel(small)}, only the ${ordinal(d.rank)} largest of ${S.length} outlets. The largest outlet, ${srcLabel(big)}, releases ${num(big.annual_t / small.annual_t)} times as much plastic but sends ${d.largestShare > 0.005 ? `just ${pct(d.largestShare)}` : 'almost none'} of what reaches these ${d.rec.group === 'wildlife' ? 'turtles' : 'reefs'}.`),
      h('div.pairs', { role: 'img', 'aria-label': `${srcLabel(small)}: ${pct(small.annual_t / totalT)} of all river plastic, ${pct(d.share)} of the plastic reaching ${name}. ${srcLabel(big)}: ${pct(big.annual_t / totalT)} of all river plastic, ${pct(d.largestShare || 0)} reaching ${name}.` },
        row(small, d.rank, d.share, 'Smaller river'), row(big, 1, d.largestShare, 'Largest river')),
      h('div.pair-key', { 'aria-hidden': 'true' }, h('span', {}, h('i.sw.rel'), 'released'), h('span', {}, h('i.sw.reach'), 'reaching the habitat')),
      discoveries.length > 1 ? h('button.link-btn', { type: 'button', onclick: () => { st.example = (st.example + 1) % discoveries.length; drawDiscovery(); stages[3].apply(); } }, `Show another example (${(st.example % discoveries.length) + 1} of ${discoveries.length})`) : null,
    );
  }

  // ------------------------------------------------------------------ stage 5: the visitor decides first
  function drawSolve() {
    const s = st.solve; if (!s) return;
    const b = budgets[st.budgetIdx];
    s.out.textContent = `${pct(b / o.max_budget)} of the full cleanup cost`;
    s.slider.setAttribute('aria-valuetext', s.out.textContent);
    s.see.disabled = !st.choice;
    s.see.hidden = st.revealed;
    if (!st.revealed || !st.choice) {
      s.results.replaceChildren(h('p.note.tight', {}, st.choice ? 'Make your choice, then see how it compares.' : 'Pick a priority first.'));
      return;
    }
    if (st.stage === 4) setPlanOnMap(true);
    const { conv, opt, optMode } = comparison();
    if (!conv || !opt) { s.results.replaceChildren(h('p.callout', {}, 'No precomputed plan exists for this budget.')); return; }
    const chosen = CHOICES.find((c) => c.id === st.choice); const optC = CHOICES.find((c) => c.id === optMode);
    const row = (label, e, cls = '') => h(`tr${cls}`, {}, h('th', { scope: 'row' }, label),
      h('td.num', {}, e ? num(e.prevented_tonnes) : '0'), h('td.num', {}, e ? pct(e.J_wildlife) : '0%'), h('td.num', {}, e ? pct(e.J_reef) : '0%'));
    const table = h('table.cmp.story-cmp', {},
      h('caption', {}, 'Same budget, three approaches. Overlap cut = reduction in modelled plastic overlap with habitat.'),
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { scope: 'col' }, 'Plastic stopped (t)'), h('th', { scope: 'col' }, 'Turtle overlap cut'), h('th', { scope: 'col' }, 'Reef overlap cut'))),
      h('tbody', {}, row('No intervention', null), row('Conventional: stop the most plastic', conv.ev, st.choice === 'mass' ? '.cur' : ''),
        row(`Optimised: ${optC.label.toLowerCase()}`, opt.ev, st.choice === 'mass' ? '' : '.cur')));
    const c = conv.ev, e = opt.ev;
    // Compare what the visitor reads: whole percentage points and whole tonnes.
    const pp = (x) => Math.round(x * 100);
    const dw = pp(e.J_wildlife) - pp(c.J_wildlife), dr = pp(e.J_reef) - pp(c.J_reef);
    const less = Math.round(e.prevented_tonnes) < Math.round(c.prevented_tonnes);
    let finding;
    if (dw === 0 && dr === 0) finding = `At this budget both approaches cut overlap by the same amount (turtles ${pct(e.J_wildlife)}, reefs ${pct(e.J_reef)}): with this much money, almost everything that can be stopped is stopped, so where you start matters less. Try a smaller budget.`;
    else if (dw >= 0 && dr >= 0 && less) finding = `By changing where and when we intercept plastic, the model achieves a greater reduction in wildlife exposure while collecting less plastic at the same budget: ${num(e.prevented_tonnes)} t instead of ${num(c.prevented_tonnes)} t, yet turtle overlap falls by ${pct(e.J_wildlife)} rather than ${pct(c.J_wildlife)} and reef overlap by ${pct(e.J_reef)} rather than ${pct(c.J_reef)}.`;
    else if (dw >= 0 && dr >= 0) finding = `Changing where and when plastic is intercepted cuts overlap more at the same budget: turtles ${pct(e.J_wildlife)} vs ${pct(c.J_wildlife)}, reefs ${pct(e.J_reef)} vs ${pct(c.J_reef)}.`;
    else if (dw <= 0 && dr <= 0) finding = `At this budget, simply stopping the most plastic does as well or better for wildlife (turtles ${pct(c.J_wildlife)}, reefs ${pct(c.J_reef)}).`;
    else {
      const up = dw > 0 ? ['turtles', e.J_wildlife, c.J_wildlife, 'reefs', e.J_reef, c.J_reef] : ['reefs', e.J_reef, c.J_reef, 'turtles', e.J_wildlife, c.J_wildlife];
      finding = `Prioritising ${up[0]} cuts their overlap by ${pct(up[1])} instead of ${pct(up[2])}, but ${up[3]} do worse than under the conventional plan (${pct(up[4])} vs ${pct(up[5])}). Every priority trades something; “Balance both” is the compromise.`;
    }
    s.results.replaceChildren(
      st.choice === 'mass' ? h('p.note.tight', {}, `You chose the conventional approach. For comparison, the optimised row shows “${optC.label}”.`) : h('p.note.tight', {}, `You chose: ${chosen.label}.`),
      table,
      h('p.finding', {}, finding),
      h('p.note.tight', {}, 'The map now compares the whole year without intervention (left) with your plan (right). Drag the divider. Green wedges show each river’s share stopped.'),
      h('div.story-actions.tight', {}, h('button.btn.btn-quiet', { type: 'button', onclick: () => go(5) }, 'Turn this into a plan')),
    );
  }

  // ------------------------------------------------------------------ stage 6: the plan, as a table and a map
  function planRows() {
    const r = store.get().planRes; if (!r?.y) return null;
    const tiers = o.config.tiers;
    const rows = S.map((src, i) => ({ i, t: 0, cost: 0, months: new Array(12).fill(false) }));
    for (let q = 0; q < D.Q; q++) {
      const y = r.y[q]; if (!(y > 1e-6)) continue;
      const row = rows[D.srcOf[q]]; row.t += y; row.months[D.monthOf[q]] = true;
      let left = y; for (const [share, cost] of tiers) { const take = Math.min(left, share * D.E[q]); row.cost += take * cost; left -= take; if (left <= 1e-9) break; }
    }
    const objectives = o.objective_receptors.filter((id, k) => o.B[k] > 0);
    return rows.filter((x) => x.t > 0.5).sort((a, b) => b.t - a.t).map((x) => ({
      ...x,
      habitats: objectives.map((id) => ({ id, share: attr(id).share[x.i] })).filter((z) => z.share >= 0.1).sort((a, b) => b.share - a.share).slice(0, 2).map((z) => recLabel(D, recOf(z.id), true)),
    }));
  }
  function drawAction() {
    if (!st.actionBox) return;
    const r = store.get().planRes; const rows = planRows();
    if (!r?.ev || !rows) { st.actionBox.replaceChildren(h('p.note', {}, 'Preparing the plan…')); return; }
    const choice = CHOICES.find((c) => c.id === (st.choice || 'balanced'));
    const ev = r.ev; const b = r.budget;
    const top = rows.slice(0, 6);
    const table = h('table.plan-table', {},
      h('caption', {}, `Priority river outlets for “${choice.label}” at ${pct(b / o.max_budget)} of the full cleanup cost. Numbers match the map labels.`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'River outlet'), h('th', { scope: 'col' }, 'When to intercept'), h('th', { scope: 'col' }, 'Plastic stopped'), h('th', { scope: 'col' }, 'Budget share'))),
      h('tbody', {}, ...top.map((x, k) => h('tr', {},
        h('th', { scope: 'row' }, h('span.pt-rank.num', {}, k + 1), h('span.pt-name', {}, srcLabel(S[x.i]), x.habitats.length ? h('small', {}, `Its plastic reaches: ${x.habitats.join(', ')}`) : null)),
        h('td', {}, monthRanges(x.months)), h('td.num', {}, `${num(x.t)} t`), h('td.num', {}, pct(x.cost / b))))));
    const more = rows.length > top.length ? h('p.note.tight', {}, `${rows.length - top.length} more outlets receive smaller shares. The full list is in the download.`) : null;
    const pops = m.populations.filter((p) => p.eligible);
    st.actionBox.replaceChildren(
      h('p.story-lede', {}, `If the priority is “${choice.label.toLowerCase()}”, the model would intercept ${num(ev.prevented_tonnes)} tonnes a year at these outlets, at these times, cutting modelled plastic overlap with turtle habitat by ${pct(ev.J_wildlife)} and with reefs by ${pct(ev.J_reef)}.`),
      table, more,
      h('div.story-actions.tight', {},
        h('button.btn.btn-quiet', { type: 'button', onclick: () => downloadCsv(rows, choice, b) }, 'Download plan (CSV)'),
        h('button.btn.btn-quiet', { type: 'button', onclick: () => downloadReport(rows, choice, b, ev) }, 'Download report (text)')),
      h('h3', {}, 'What it would take'),
      h('p', {}, `${pct(ev.cost / o.max_budget)} of the model’s full cleanup cost, spread over ${rows.length} outlets, with interception timed to the months shown. Costs are relative units, not money.`),
      h('h3', {}, 'What we are unsure about'),
      h('ul.story-list', {},
        h('li', {}, 'One year of currents (2012). Other years would move plastic differently.'),
        h('li', {}, `Only the ${S.length} largest outlets, ${pct(m.emissions_meta.coverage_of_domain)} of the region’s modelled river plastic. Coastal and at-sea sources are missing.`),
        h('li', {}, 'River amounts are published model estimates, spread evenly through the year.'),
        h('li', {}, `Turtle habitat comes from ${pops.map((p) => p.n_individuals).reduce((a, x) => a + x, 0)} animals tagged at one site.`),
        h('li', {}, 'Cleanup costs are placeholders for comparing plans.'),
        h('li', {}, 'Overlap is a potential exposure, not harm.')),
      h('h3', {}, 'Who could use this'),
      h('p', {}, 'Coastal and waste agencies choosing where to place river barriers or collection, NGOs and conservation groups protecting reefs and turtle habitat, and researchers testing the method with better data.'),
      h('p.story-caveat', {}, 'A research prototype. It shows how to compare options, not where to build. Real decisions need local data on rivers, costs and feasibility.'),
      evidenceLine('optimised', 'simulated', 'published', 'hypothetical'),
      h('p.story-end', {}, 'Where we stop plastic matters as much as how much we stop.'),
      h('div.story-actions', {},
        h('button.btn', { type: 'button', onclick: () => app.enterExplore('plan') }, 'Explore the full model'),
        h('button.btn.btn-quiet', { type: 'button', onclick: () => app.enterExplore('evidence') }, 'See how the science works')),
    );
  }
  const save = (name, text, type) => {
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
    document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  };
  const fileStem = (choice, b) => `plastic-pathways-plan-${choice.id}-${Math.round(100 * b / o.max_budget)}pct`;
  function downloadCsv(rows, choice, b) {
    const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const lines = [['priority', 'river_outlet', 'source_id', 'country', 'lat', 'lon', 'intercept_months', 'tonnes_stopped_per_year', 'share_of_outlet_load', 'cost_units', 'share_of_budget', 'habitats_reached'].join(',')];
    rows.forEach((x, k) => lines.push([k + 1, q(srcLabel(S[x.i])), S[x.i].source_id, q(S[x.i].country), S[x.i].lat.toFixed(3), S[x.i].lon.toFixed(3), q(monthRanges(x.months)), x.t.toFixed(1), (x.t / S[x.i].annual_t).toFixed(3), x.cost.toFixed(1), (x.cost / b).toFixed(3), q(x.habitats.join('; '))].join(',')));
    save(`${fileStem(choice, b)}.csv`, lines.join('\n'), 'text/csv');
  }
  function downloadReport(rows, choice, b, ev) {
    const t = [
      'PLASTIC PATHWAYS: INTERVENTION PLAN (research prototype, not a forecast)', '',
      `Priority: ${choice.label}`, `Budget: ${pct(b / o.max_budget)} of the full modelled cleanup cost (${num(b)} relative cost units, not money)`,
      `Plastic stopped: ${num(ev.prevented_tonnes)} t a year of ${num(totalT)} t released by the ${S.length} modelled outlets`,
      `Reduction in modelled plastic overlap with habitat: turtles ${pct(ev.J_wildlife)}, reefs ${pct(ev.J_reef)}`, '',
      'Priority outlets', ...rows.map((x, k) => `${String(k + 1).padStart(2)}. ${srcLabel(S[x.i])} | intercept ${monthRanges(x.months)} | ${num(x.t)} t | ${pct(x.cost / b)} of budget${x.habitats.length ? ` | reaches ${x.habitats.join(', ')}` : ''}`), '',
      'How this was made', `Floating plastic from ${S.length} river outlets (Meijer et al. 2021 estimates) was simulated with 2012 surface currents. Overlap with satellite-tracked turtle habitat and mapped reefs is an exposure proxy, not ingestion or harm. The plan is the optimiser's result for the stated priority and budget, taken from the precomputed set.`, '',
      'Uncertainties', '- One year of currents (2012).', `- Only the ${S.length} largest outlets (${pct(m.emissions_meta.coverage_of_domain)} of the region's modelled river plastic).`, '- Emissions spread evenly through the year.', '- Turtle data from one tagging site.', '- Costs are relative placeholders.', '',
      'Where we stop plastic matters as much as how much we stop.',
    ];
    save(`${fileStem(choice, b)}.txt`, t.join('\n'), 'text/plain');
  }

  // ------------------------------------------------------------------ frame: progress, sections, navigation
  const announce = h('div.sr-only', { 'aria-live': 'polite' });
  const steps = h('ol.story-steps', {}, ...stages.map((s, i) => h('li', {}, h('button', {
    type: 'button', 'aria-label': `Stage ${i + 1} of ${stages.length}: ${s.short}`, onclick: () => go(i),
  }, h('i', { 'aria-hidden': 'true' })))));
  const stepLabel = h('div.story-where', {});
  const skip = h('button.link-btn.story-skip', { type: 'button', onclick: () => app.enterExplore() }, 'Skip to model');
  const top = h('div.story-top', {}, h('div.story-progress', {}, stepLabel, skip), steps);
  const sections = stages.map((s, i) => h('section.story-stage', { 'data-i': i, 'aria-labelledby': `story-h-${i}` }));
  const back = h('button.btn.btn-quiet', { type: 'button', onclick: () => go(st.stage - 1) }, 'Back');
  const nextK = h('span.nx-k', {}, 'Next'); const nextT = h('span.nx-t', {});
  const next = h('button.btn.story-next', { type: 'button', onclick: () => go(st.stage + 1) }, nextK, nextT);
  const nav = h('div.story-nav', {}, back, next);
  const el = h('div.story', {}, top, h('div.story-body', {}, ...sections), nav, announce);

  function renderSection(i) {
    const content = stages[i].render().flat().filter(Boolean);
    sections[i].replaceChildren(...content);
    const h2 = sections[i].querySelector('h2'); if (h2) { h2.id = `story-h-${i}`; h2.tabIndex = -1; }
  }

  let applyT = null; let programmatic = 0; let active = false; let scroller = null;
  function setStage(i, { scroll = false, focus = false, immediate = false } = {}) {
    i = Math.max(0, Math.min(stages.length - 1, i));
    const changed = i !== st.stage || !st.applied;
    st.stage = i;
    steps.querySelectorAll('button').forEach((b, k) => { b.setAttribute('aria-current', k === i ? 'step' : 'false'); b.classList.toggle('is-done', k < i); });
    stepLabel.replaceChildren(h('b', {}, stages[i].short), h('span.sw-of', {}, `${i + 1} of ${stages.length}`));
    back.disabled = i === 0; next.hidden = i === stages.length - 1;
    // the forward button names where it goes
    if (i < stages.length - 1) { nextT.textContent = stages[i + 1].short; next.setAttribute('aria-label', `Next: ${stages[i + 1].short}`); }
    sections.forEach((sec, k) => sec.classList.toggle('is-active', k === i));
    if (scroll && scroller) {
      programmatic = performance.now();
      // land the stage just below the sticky progress bar (and the sheet handle on phones)
      const head = top.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top;
      const y = scroller.scrollTop + sections[i].getBoundingClientRect().top - scroller.getBoundingClientRect().top - head + 1;
      scroller.scrollTo({ top: i === 0 ? 0 : Math.max(0, y), behavior: app.reducedMotion || scroll === 'instant' ? 'auto' : 'smooth' });
    }
    if (focus) sections[i].querySelector('h2')?.focus({ preventScroll: true });
    if (!changed) return;
    history.replaceState(null, '', `#story/${i + 1}`);
    announce.textContent = `Stage ${i + 1} of ${stages.length}: ${stages[i].short}`;
    clearTimeout(applyT);
    const run = () => {
      st.applied = true;
      if (i !== 1) app.revealOrder = null;
      if (i !== 0) app.setBasemap?.('bathymetric');
      app.setTimelineVisible(stages[i].timeline);
      stages[i].apply();
      if (i === 5) drawAction();
    };
    if (immediate) run(); else applyT = setTimeout(run, 140);
  }
  function go(i) { setStage(i, { scroll: true, focus: true, immediate: true }); }

  // Scroll drives the story too: whichever stage crosses the upper third of the column is active.
  let io = null;
  function observe(root) {
    io?.disconnect();
    io = new IntersectionObserver((entries) => {
      if (!active || performance.now() - programmatic < 900) return;
      const hit = entries.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (hit) setStage(+hit.target.dataset.i);
    }, { root, rootMargin: '-30% 0px -60% 0px', threshold: 0 });
    sections.forEach((s) => io.observe(s));
  }

  const onKey = (e) => {
    if (!active || e.defaultPrevented || e.altKey || e.metaKey || e.ctrlKey) return;
    const t = e.target; if (t.closest?.('input, select, textarea, #stage, [contenteditable]')) return;
    const d = (e.key === 'ArrowRight' || e.key === 'PageDown') ? 1 : (e.key === 'ArrowLeft' || e.key === 'PageUp') ? -1 : 0;
    if (!d) return; e.preventDefault(); go(st.stage + d);
  };
  document.addEventListener('keydown', onKey);

  return {
    el, st,
    mount(container, scrollerEl, stage = st.stage) {
      active = true; st.applied = false;
      stages.forEach((_, i) => renderSection(i));
      container.replaceChildren(el);
      scroller = scrollerEl;
      observe(scroller);
      if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
      requestAnimationFrame(() => requestAnimationFrame(() => setStage(stage, { scroll: 'instant', immediate: true })));
    },
    unmount() { active = false; io?.disconnect(); clearTimeout(applyT); clearTimeout(st.spinT); app.revealOrder = null; },
    get active() { return active; },
    /** Keep panel content in step with changes made on the map (clicks on reefs or rivers, timeline). */
    update(s, ch) {
      if (!active) return;
      if (st.stage === 2 && (ch.has('receptor') && s.receptor !== st.habitat)) { st.habitat = s.receptor; st.traced = -1; drawLife(); }
      else if (st.stage === 2 && ch.has('source') && s.source !== (st.traced ?? -1)) { st.traced = s.source; drawLife(); }
      else if (st.stage === 2 && ch.has('month')) sections[2].querySelectorAll('.month-chips .chip').forEach((b) => b.setAttribute('aria-pressed', String(MON[s.month] === b.textContent)));
      if (st.stage === 1 && ch.has('source') && s.source !== (st.source ?? -1)) {
        st.source = s.source; drawRiverCard();
        sections[1].querySelectorAll('.river').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.i === st.source)));
      }
      if (st.stage === 5 && ch.has('planRes')) drawAction();
    },
  };
}
