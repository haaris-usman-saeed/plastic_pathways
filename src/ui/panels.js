// Column content for the five modes. Every figure here is read from the bundle or computed
// from it; copy describes modelled overlap, never harm, mortality or protection.
import { h, glyph, num, pct, pctSmart, sig, MONTHS, MON, dayLabel } from './dom.js';
import { exposureTimeline, shareBars, monthHeatmap, lagChart, paretoChart, reductionBars } from './charts.js';
import { C } from '../viz/palette.js';
import { evidenceLine, orient } from './evidence.js';
import {
  MODES, receptorSeries, attribution, lagHist, evaluatePlan, largestEmitters, proportional, precomputedPlan, paretoRemote,
} from '../model/plan.js';

const SPECIES = { 'Caretta caretta': 'Loggerhead', 'Chelonia mydas': 'Green', 'Eretmochelys imbricata': 'Hawksbill' };

export function recLabel(D, rec, short = false) {
  if (rec.group === 'wildlife') {
    const p = D.model.populations.find((x) => x.id === rec.id);
    const sp = SPECIES[p.species] || p.species;
    return short ? `${sp} turtles` : `${sp} turtles tracked from Bonaire`;
  }
  const region = rec.name.replace('Coral reefs - ', '').replace(/^Waters within 20 km of reefs - /, '');
  return rec.kind === 'proximity' ? `Waters within 20 km of ${region} reefs` : `${region} reefs`;
}
const CTRY = { 'United States of America': 'USA', 'Trinidad and Tobago': 'Trinidad & Tobago', 'Dominican Republic': 'Dominican Rep.' };
const ll = (s) => `${Math.abs(s.lat).toFixed(1)}°${s.lat >= 0 ? 'N' : 'S'} ${Math.abs(s.lon).toFixed(1)}°W`;
/** Named rivers keep their name; unnamed outlets are told apart by position. */
const SHORT = { 'Dominican Republic': 'Dom. Rep.', 'Trinidad and Tobago': 'Trinidad', 'United States of America': 'USA', Venezuela: 'Venezuela', Guatemala: 'Guatemala' };
/** Compact label for chart rows: river name, or country and latitude. */
export const srcShort = (s) => (s.name ? s.name : `${SHORT[s.country] || s.country} ${Math.abs(s.lat).toFixed(1)}°N`);
export const srcLabel = (s) => (s.name ? `${s.name}, ${CTRY[s.country] || s.country}` : `${CTRY[s.country] || s.country} outlet, ${ll(s)}`);

const stat = (v, k, cls = '') => h(`div.stat${cls}`, {}, h('div.v', {}, v), h('div.k', {}, k));

function receptorPicker(app, { includeBuffers = true } = {}) {
  const { D, store } = app;
  const sel = h('select.select', { 'aria-label': 'Habitat being protected', onchange: (e) => app.selectReceptor(e.target.value) });
  const groups = [
    ['Sea turtles (satellite-tracked, OBIS)', (r) => r.group === 'wildlife'],
    ['Coral reefs (mapped, UNEP-WCMC)', (r) => r.kind === 'footprint'],
    ...(includeBuffers ? [['Waters within 20 km of reefs', (r) => r.kind === 'proximity']] : []),
  ];
  for (const [label, f] of groups) {
    const og = h('optgroup', { label });
    D.model.receptors.filter(f).forEach((r) => og.append(h('option', { value: r.id, selected: r.id === store.get().receptor }, recLabel(D, r) + (r.baseline_R > 0 ? '' : ' (no modelled overlap)'))));
    sel.append(og);
  }
  return sel;
}

// ====================================================================== Pathways
function pathwaysPanel(app) {
  const { D, store } = app; const m = D.model; const s0 = store.get();
  const fate = m.transport.stats.final_fate;
  const tot = m.emissions_meta.selected_total_tonnes;
  const layers = [
    ['density', 'density', 'Plastic afloat', 'monthly mean'],
    ['currents', 'currents', 'Surface currents', 'OSCAR, monthly'],
    ['tracks', 'tracks', 'Modelled drift tracks', 'sample of particles'],
    ['sources', 'sources', 'River outlets', `${m.sources.length} sources`],
    ['reefs', 'reefs', 'Coral reefs', 'UNEP-WCMC'],
    ['turtles', 'turtles', 'Turtle habitat use', 'tracked, coarse'],
  ];
  const rows = layers.map(([key, g, name, meta]) => {
    const input = h('input', { type: 'checkbox', checked: s0.layers[key], onchange: (e) => store.set({ layers: { ...store.get().layers, [key]: e.target.checked } }) });
    return h('label.layer-row', {}, input, glyph(g), h('span.name', {}, name), h('span.meta', {}, meta));
  });
  const popSel = h('select.select', { 'aria-label': 'Turtle population shown', onchange: (e) => store.set({ pop: e.target.value }) },
    ...m.populations.filter((p) => p.eligible).map((p) => h('option', { value: p.id, selected: p.id === s0.pop }, `${SPECIES[p.species]} (${p.n_individuals} tracked)`)));
  const popNote = h('p.note.tight');
  const follow = h('div.follow');
  const srcList = h('div.src-list', {}, ...m.sources.map((s, i) => i).sort((a, b) => m.sources[b].annual_t - m.sources[a].annual_t).slice(0, 12).map((i) => {
    const s = m.sources[i];
    return h('button.src-chip', { type: 'button', 'data-i': i, 'aria-pressed': String(s0.source === i), onclick: () => app.selectSource(i), 'data-tip': `${srcLabel(s)}<br>${num(s.annual_t)} t a year` }, srcLabel(s), h('small', {}, `${num(s.annual_t)} t`));
  }));
  const el = h('div.panel', {},
    h('h2', {}, 'Where river plastic drifts'),
    orient('Where floating plastic from the region’s largest river outlets drifts, month by month, in a simulation driven by 2012 currents.',
      'Plastic that stays afloat can reach coasts, reefs and turtle habitat far from the river it left.',
      'Pick a river to follow, click any circle on the map, or press play under the map to run through the year.'),
    h('p.lede', {}, `${num(tot)} tonnes a year of floating plastic leave the ${m.sources.length} largest river outlets draining to the Atlantic side of this region, by Meijer and colleagues’ 2021 estimate. Carried by 2012 surface currents, `, h('b', {}, pct(fate.beached)), ' of it reaches a coastline within six months in the model.'),
    h('div.stats', {}, stat(num(tot), 'tonnes a year released (modelled estimate)'), stat(pct(fate.beached), 'beached within 180 days'), stat(`${Math.round(m.validation.dt_convergence.floating_days_a)} d`, 'mean time afloat per tonne')),
    h('h3', {}, 'On the map'),
    h('div.layer-group', {}, ...rows),
    h('label.lab', { for: 'popsel' }, 'Turtle population shown'), popSel, popNote,
    h('h3', {}, 'Follow a source'),
    h('p.note.tight', {}, 'Pick one of the twelve largest outlets, or click any circle on the map. Tracks show where its particles went.'),
    srcList, follow,
    h('p.note', {}, h('strong', {}, 'What the map shows. '), 'Mean tonnes afloat per 1,000 km² of sea in the chosen month, from 17,280 modelled particles. Tracks are a sample of those released that month. Turtle habitat is smoothed over 50 km on a half-degree grid so no individual position is shown.'),
    evidenceLine('published', 'simulated', 'observed'),
  );
  popSel.id = 'popsel';
  const update = (s) => {
    const p = m.populations.find((x) => x.id === s.pop);
    popNote.textContent = p.months[s.month] > 0
      ? `${p.months[s.month]} of ${p.n_individuals} tracked turtles have positions in ${MONTHS[s.month]}.`
      : `No tracking data for ${MONTHS[s.month]}: habitat use is unknown this month, not zero.`;
    srcList.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.i === s.source)));
    if (s.source >= 0) {
      const src = m.sources[s.source]; const f = m.transport.fate_by_source[src.source_id];
      follow.replaceChildren(h('div.follow-card', {},
        h('div.fc-title', {}, srcLabel(src)),
        h('div.fc-sub', {}, `${num(src.annual_t)} t a year; ${pct(f[2])} beached, ${pct(f[1])} still afloat after 180 days`),
        src.flags.length ? h('div.fc-sub', {}, src.flags.map((x) => x.replace(/_/g, ' ')).join('; ')) : null,
        h('button.link-btn', { type: 'button', onclick: () => app.selectSource(s.source) }, 'Show all sources')));
    } else follow.replaceChildren();
  };
  update(s0);
  return { el, update: (s, ch) => { if (ch.has('month') || ch.has('source')) update(s); } };
}

// ====================================================================== Exposure
function exposurePanel(app) {
  const { D, store } = app; const m = D.model; const s0 = store.get();
  const ri = D.recIndex[s0.receptor]; const rec = m.receptors[ri];
  const known = m.ccw_series_known[ri];
  const base = receptorSeries(D, ri);
  const ccw = rec.ccw || {};
  const lag = rec.lag || {};
  const isW = rec.group === 'wildlife';
  const pop = isW ? m.populations.find((p) => p.id === rec.id) : null;
  const units = isW ? 'tonne-days per km², habitat-weighted' : 'tonne-days per km²';
  const zero = !(rec.baseline_R > 0);
  const winText = (ccw.windows || []).slice(0, 4).map((w) => `${dayLabel(w.start_day)} – ${dayLabel(w.end_day)}`).join('; ');
  const el = h('div.panel', {},
    orient('How much modelled plastic shares the water with one habitat, through the year.',
      'Overlap marks when and where animals or reefs could meet plastic: a potential exposure, not harm.',
      'Choose a habitat. Underlined months below the map contain its critical windows.'),
    h('label.lab', { for: 'recsel' }, 'Habitat being protected'), Object.assign(receptorPicker(app), { id: 'recsel' }),
    h('h2.rec-title', {}, recLabel(D, rec)),
    h('p.lede', {}, isW
      ? `Exposure here is the overlap between modelled floating plastic and where ${pop.n_individuals} satellite-tracked turtles spent their time, month by month. It measures how much they share the same water, not ingestion or harm.`
      : rec.kind === 'proximity'
        ? 'Plastic floating over the open water within 20 km of these reefs, per km² of that water, summed over days. A separate measure from the reef footprint itself.'
        : `Plastic floating over the mapped reef area (${num(rec.area_km2)} km² from UNEP-WCMC), per km² of reef, summed over days. An index of overlap, not of reef condition.`),
    zero ? h('p.callout', {}, 'No modelled plastic from the selected rivers reaches this habitat under the reference currents. That is a result of this model’s sources and year, not evidence that the area is free of plastic.') : null,
    h('div.stats', {},
      stat(sig(rec.baseline_R, 2), `${units}, whole year`),
      stat(rec.coverage != null ? pct(known.filter(Boolean).length / 366) : '—', isW ? 'of the year with tracking data' : 'of the year covered'),
      stat(lag.median != null ? `${Math.round(lag.median)} d` : '—', 'median time from river to overlap')),
    h('h3', {}, 'Through the year'),
    exposureTimeline({ base, known, windows: ccw.windows || [], units, label: `Modelled exposure through the year for ${recLabel(D, rec)}` }),
    h('div.chart-key', {}, h('span', {}, h('i.sw', { style: { background: C.exposure } }), 'Exposure, 5-day totals'), h('span', {}, h('i.sw.cw', {}), 'Critical window (top tenth of days)'), isW ? h('span', {}, h('i.sw.unk', {}), 'No tracking data') : null),
    h('p.ccw', {}, ccw.status === 'ok' && (ccw.windows || []).length
      ? [h('b', {}, `${ccw.windows.length} critical window${ccw.windows.length > 1 ? 's' : ''}`), `, when exposure is in the top tenth of known days: ${winText}${ccw.windows.length > 4 ? '…' : ''}.`]
      : `Critical windows not identified: ${ccw.status || 'no exposure'}.`),
    pop ? h('p.note.tight', {}, `Uncertainty from which turtles happened to be tagged (bootstrap over ${rec.bootstrap?.n ?? 0} resamples of individuals): ${sig(rec.bootstrap?.p05)} to ${sig(rec.bootstrap?.p95)} ${units}.`) : null,
    lag.hist ? [h('h3', {}, 'How long after release it arrives'), lagChart(lag.hist, lag.bin_days, 'Share of exposure by days since the plastic left the river'),
      h('p.note.tight', {}, `Half of this exposure comes from plastic that left a river ${Math.round(lag.median)} days earlier or less; a tenth from plastic older than ${Math.round(lag.p90)} days.`)] : null,
    h('div.actions', {}, h('button.btn.btn-quiet', { type: 'button', onclick: () => app.setMode('sources') }, 'Find where this plastic came from')),
    pop ? h('p.note', {}, h('strong', {}, 'Data. '), `${pop.n_individuals} ${SPECIES[pop.species].toLowerCase()} turtles tagged at Bonaire, ${pop.years[0]}–${pop.years[pop.years.length - 1]} (OBIS, Sea Turtle Conservation Bonaire, CC BY-NC 4.0). ${pop.flags.map((f) => f.replace(/_/g, ' ')).join('; ')}. Months without data are left unknown rather than assumed empty.`) : null,
    evidenceLine('observed', 'simulated', 'proxy'),
  );
  return { el };
}

// ====================================================================== Sources
function sourcesPanel(app) {
  const { D, store } = app; const m = D.model; const s0 = store.get();
  const ri = D.recIndex[s0.receptor]; const rec = m.receptors[ri];
  const at = attribution(D, ri);
  const order = at.share.map((v, i) => [v, i]).filter(([v]) => v > 0).sort((a, b) => b[0] - a[0]);
  const top = order.slice(0, 10);
  const byCountry = {};
  order.forEach(([v, i]) => { const c = m.sources[i].country; byCountry[c] = (byCountry[c] || 0) + v; });
  const countries = Object.entries(byCountry).sort((a, b) => b[1] - a[1]);
  const bars = h('div');
  const drawBars = (sel) => bars.replaceChildren(shareBars(top.map(([v, i]) => ({
    label: `${top.findIndex(([, j]) => j === i) + 1}. ${srcLabel(m.sources[i])}`, share: v, selected: sel === i, onClick: () => app.selectSource(i),
    tip: `<b>${srcLabel(m.sources[i])}</b><br>${pct(v, 1)} of this habitat’s modelled overlap<br>${num(m.sources[i].annual_t)} t a year released<br><span class="t-sub">Click to see its tracks</span>`,
  }))));
  const followNote = h('p.note.tight');
  const drawFollow = (sel) => {
    if (sel < 0) { followNote.textContent = `Numbers match the labels on the map, where circles are sized by these shares. ${order.length} of ${m.sources.length} rivers contribute. Click one to trace only its plastic.`; return; }
    const src = m.sources[sel]; const f = m.transport.fate_by_source[src.source_id];
    followNote.replaceChildren(`Tracing ${srcLabel(src)}: ${pct(f[2])} of its plastic washes ashore within 180 days in the model. `, h('button.link-btn', { type: 'button', onclick: () => app.selectSource(sel) }, 'Show all rivers again'));
  };
  drawBars(s0.source);
  drawFollow(s0.source);
  const tot = m.sources.reduce((a, s) => a + s.annual_t, 0);
  const massRank = m.sources.map((s, i) => [s.annual_t, i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i);
  const topMass = top.length ? massRank.indexOf(top[0][1]) + 1 : null;
  const el = h('div.panel', {},
    orient('Which rivers the plastic reaching one habitat came from, and the simulated paths that got it there.',
      'The biggest polluter is not always the one that matters for a given reef or turtle population.',
      'Choose a habitat or click a reef on the map. Click a river to trace its paths.'),
    h('label.lab', { for: 'recsel2' }, 'Habitat being protected'), Object.assign(receptorPicker(app), { id: 'recsel2' }),
    h('h2.rec-title', {}, `Which rivers reach ${recLabel(D, rec, true)}`),
    order.length === 0 ? h('p.callout', {}, 'None of the modelled rivers reaches this habitat under the 2012 currents.') : [
      h('p.lede', {}, top.length ? `${srcLabel(m.sources[top[0][1]])} accounts for ${pct(top[0][0])} of this habitat’s modelled overlap, though it ranks ${ordinal(topMass)} of ${m.sources.length} by tonnes released. Distance, timing and currents decide the order, not size alone.` : ''),
      h('h3', {}, 'Where the plastic came from'),
      bars,
      followNote,
      h('div.actions.tight', {}, h('button.btn.btn-quiet', { type: 'button', onclick: () => { store.set({ source: -1 }); app.restartTracks?.(); app.selectReceptor(store.get().receptor, true); } }, 'Reset the map')),
      h('h3', {}, 'By month the plastic was released'),
      monthHeatmap({
        rows: top.map(([, i]) => srcShort(m.sources[i])),
        values: top.map(([, i]) => Array.from(at.srcMonth[i], (v) => v / at.tot)),
        color: C.exposure, label: 'Share of exposure by source and month the plastic left the river',
        tip: (r, k, v) => `<b>${srcLabel(m.sources[top[r][1]])}</b>, released in ${MONTHS[k]}<br>${pctSmart(v)} of this habitat’s overlap`,
      }),
      h('p.note.tight', {}, 'Emissions are spread evenly through the year (no river-discharge data were acquired), so the pattern across months comes from currents and, for turtles, from when they are present.'),
      h('h3', {}, 'By country of the river mouth'),
      shareBars(countries.map(([c, v]) => ({ label: c, share: v, color: C.exposure }))),
    ],
    h('p.note', {}, h('strong', {}, 'Reading this. '), `Shares are this model’s estimate under 2012 currents for the ${m.sources.length} largest outlets (${pct(m.emissions_meta.coverage_of_domain)} of the region’s modelled riverine emissions, ${num(tot)} t a year). Other rivers, coastal and at-sea sources are not included, so shares are of modelled overlap only.`),
    evidenceLine('published', 'simulated', 'proxy'),
  );
  return { el, update: (s, ch) => { if (ch.has('source')) { drawBars(s.source); drawFollow(s.source); } } };
}
const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) ? 0 : (n % 10 < 4 ? n % 10 : 0)]}`;

// ====================================================================== Plan
const PLAIN = {
  mass: ['Stop the most plastic', 'Remove as many tonnes as the budget allows, wherever they end up.'],
  wildlife: ['Protect turtles', 'Cut plastic overlap with the three tracked turtle populations as much as possible.'],
  reef: ['Protect coral reefs', 'Cut plastic overlap with the mapped reef regions as much as possible.'],
  balanced: ['Balance both', 'A weighted mix of turtles and reefs. The weight is under Advanced settings.'],
  maxmin: ['Help the worse-off', 'Raise whichever group, turtles or reefs, is doing worse.'],
};
function planPanel(app) {
  const { D, store } = app; const m = D.model; const o = m.optimization;
  const s0 = store.get();
  const modeSeg = h('div.seg.seg-wrap', { role: 'group', 'aria-label': 'What do you want to prioritise?' }, ...MODES.map((md) => h('button', { type: 'button', 'data-m': md.id, 'aria-pressed': String(s0.plan.mode === md.id), onclick: () => app.setPlan({ mode: md.id }) }, PLAIN[md.id]?.[0] || md.label)));
  const modeNote = h('p.note.tight');
  const lamOut = h('output');
  const lam = h('input', { type: 'range', min: 0, max: 1, step: 0.1, value: s0.plan.lam, 'aria-label': 'Weight on turtles versus reefs', oninput: (e) => app.setPlan({ lam: +e.target.value }) });
  const lamField = h('div.field', {}, h('label.lab', {}, 'Weight on turtles ', lamOut), lam, h('div.range-ends', {}, h('span', {}, 'Reefs only'), h('span', {}, 'Turtles only')));
  const budOut = h('output');
  const bud = h('input', { type: 'range', min: 0, max: o.max_budget, step: 10, value: s0.plan.budget, 'aria-label': 'Budget, as a share of the full cleanup cost', oninput: (e) => app.setPlan({ budget: +e.target.value }) });
  const budNote = h('p.note.tight');
  const capSel = h('select.select', { 'aria-label': 'Cap per source', onchange: (e) => app.setPlan({ annualCap: +e.target.value }) },
    h('option', { value: 0 }, 'No cap per source'), h('option', { value: 0.3 }, 'At most 30% of any source’s yearly load'), h('option', { value: 0.45 }, 'At most 45% of any source’s yearly load'));
  const monSel = h('select.select', { 'aria-label': 'Monthly capacity', onchange: (e) => app.setPlan({ monthlyCap: +e.target.value }) },
    h('option', { value: 0 }, 'No monthly capacity limit'), h('option', { value: 0.01 }, 'At most 1% of yearly total in any month'), h('option', { value: 0.02 }, 'At most 2% of yearly total in any month'));
  const constraints = h('div.field', {}, h('span.lab', {}, 'Practical limits'), capSel, monSel);
  const apiLine = h('p.api-line');
  const results = h('div.results', { 'aria-live': 'polite' });
  const el = h('div.panel', {},
    h('h2', {}, 'Where a fixed budget does most'),
    orient('What a fixed cleanup budget achieves under different priorities, compared with doing nothing.',
      'Where and when plastic is intercepted changes how much habitat overlap it prevents, not just how many tonnes.',
      'Choose a priority and a budget, then drag the divider on the map to compare.'),
    h('fieldset.field', {}, h('legend', {}, 'What do you want to prioritise?'), modeSeg, modeNote),
    h('div.field', {}, h('label.lab', {}, 'Where to spend your budget ', budOut), bud, budNote),
    h('details.advanced', {}, h('summary', {}, 'Advanced settings'), lamField, constraints, apiLine),
    results,
    evidenceLine('optimised', 'simulated', 'hypothetical', 'proxy'),
  );
  let paretoCache = { budget: null, pts: null };
  function update(s, ch) {
    const p = s.plan;
    modeSeg.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.m === p.mode)));
    const md = MODES.find((x) => x.id === p.mode);
    modeNote.textContent = PLAIN[md.id]?.[1] || md.note;
    lamField.hidden = p.mode !== 'balanced';
    lamOut.textContent = `${Math.round(p.lam * 100)}%`;
    budOut.textContent = `${pct(p.budget / o.max_budget)} of the full cleanup cost`;
    budNote.textContent = `${num(p.budget)} relative cost units. In the model, stopping the first 30% of a river’s monthly plastic costs 1 unit a tonne and the next 30% costs 2.5. These compare plans; they are not money.`;
    const api = s.api;
    capSel.disabled = !api; monSel.disabled = !api;
    constraints.classList.toggle('is-off', !api);
    apiLine.textContent = api === null ? 'Checking whether live solving is available…'
      : api ? `Solved live with the HiGHS linear-programming solver${s.planRes?.elapsed ? ` in ${Math.round(s.planRes.elapsed)} ms` : ''}.`
        : `Plans here come from a set computed in advance: ${o.budgets.length - 1} budgets and ${MODES.length} priorities. The practical limits above need live solving, which this copy of the site does not run, so they are switched off.`;
    if (ch.has('planRes') || ch.has('planBusy') || ch.has('planError') || ch.has('api')) drawResults(s);
  }
  function drawResults(s) {
    const r = s.planRes;
    results.classList.toggle('is-busy', s.planBusy);
    if (s.planError) { results.replaceChildren(h('p.callout', {}, `The optimiser returned an error: ${s.planError}`)); return; }
    if (!r) { results.replaceChildren(h('p.note', {}, 'Solving…')); return; }
    if (!r.y) {
      results.replaceChildren(h('p.callout', {}, r.status === 'infeasible' ? 'No plan satisfies these constraints at this budget. Loosen a constraint or raise the budget.' : `No plan available (${r.status}).`));
      return;
    }
    const ev = r.ev; const b = r.budget; const lam = r.lam;
    // comparisons, all evaluated identically on the reference model
    const massY = r.api ? Float64Array.from(r.api.mass_first.y) : precomputedPlan(D, 'mass', b, 0.5).y;
    const mass = massY ? evaluatePlan(D, massY, 0.5) : null;
    const big = evaluatePlan(D, largestEmitters(D, b), 0.5);
    const prop = evaluatePlan(D, proportional(D, b), 0.5);
    const best = r.api?.mass_first_best ?? (Math.abs(b - o.default_budget) < 1 ? o.benchmarks.mass_first_best_ecology : null);
    const worst = r.api?.mass_first_worst ?? (Math.abs(b - o.default_budget) < 1 ? o.benchmarks.mass_first_worst_ecology : null);
    const bal = (e) => 0.5 * e.J_wildlife + 0.5 * e.J_reef;
    const rows = [
      ['This plan', ev, true],
      ['Stop the most plastic (exact)', mass],
      ['Largest rivers first', big],
      ['Same share everywhere', prop],
    ].filter(([, e]) => e);
    const table = h('table.cmp', {},
      h('caption', {}, 'Reduction in modelled plastic overlap with habitat'),
      h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', { scope: 'col' }, 'Turtles'), h('th', { scope: 'col' }, 'Reefs'), h('th', { scope: 'col' }, 'Tonnes stopped'))),
      h('tbody', {}, ...rows.map(([name, e, cur]) => h(`tr${cur ? '.cur' : ''}`, {}, h('th', {}, name), h('td.num', {}, pct(e.J_wildlife)), h('td.num', {}, pct(e.J_reef)), h('td.num', {}, num(e.prevented_tonnes))))));
    const rangeNote = best && worst
      ? `Many plans stop the same maximum tonnage. Among them, the mean reduction ranges from ${pct(0.5 * worst.J_wildlife + 0.5 * worst.J_reef)} to ${pct(0.5 * best.J_wildlife + 0.5 * best.J_reef)} depending on which tonnes are chosen.`
      : 'The best-to-worst range among tonnage-maximising plans was computed in advance only at the default budget.';
    // calendar of the plan: share of each cohort prevented
    const order = m.sources.map((x, i) => [x.annual_t, i]).sort((a, b2) => b2[0] - a[0]).map(([, i]) => i);
    const used = order.filter((i) => { for (let q = 0; q < D.Q; q++) if (D.srcOf[q] === i && r.y[q] > 1e-6) return true; return false; });
    const calRows = used.slice(0, 14);
    const cal = calRows.length ? monthHeatmap({
      rows: calRows.map((i) => srcShort(m.sources[i])),
      values: calRows.map((i) => { const v = new Array(12).fill(0); for (let q = 0; q < D.Q; q++) if (D.srcOf[q] === i) v[D.monthOf[q]] = r.y[q] / D.E[q]; return v; }),
      color: C.prevented, label: 'Share of each river’s plastic stopped, by month',
      tip: (ri2, k, v) => `<b>${srcLabel(m.sources[calRows[ri2]])}</b>, ${MONTHS[k]}<br>${pct(v)} of that month’s load stopped`,
    }) : h('p.note', {}, 'The plan stops nothing at this budget.');
    // receptor reductions
    const redRows = o.objective_receptors.map((id, k) => { const rec = m.receptors[D.recIndex[id]]; return { label: recLabel(D, rec, true).replace(/ reefs$/, ''), full: recLabel(D, rec), value: ev.red[k], group: o.objective_groups[k] }; });
    // pareto
    const paretoBox = h('div');
    const drawPareto = (pts) => {
      const front = pts.map((x) => ({ x: x.J_wildlife, y: x.J_reef, t: x.prevented_tonnes, method: x.method === 'weighted' ? 'weighted sum' : 'ε-constraint', lam: x.lam }));
      paretoBox.replaceChildren(paretoChart({
        front, label: 'Trade-off between turtle and reef reductions',
        marks: [
          { x: mass?.J_wildlife, y: mass?.J_reef, label: 'Stop the most plastic', tag: 'most plastic', t: mass?.prevented_tonnes },
          { x: big.J_wildlife, y: big.J_reef, label: 'Largest rivers first', tag: 'largest first', t: big.prevented_tonnes },
          { x: ev.J_wildlife, y: ev.J_reef, label: 'This plan', kind: 'current', t: ev.prevented_tonnes },
        ],
      }));
    };
    if (Math.abs(b - o.default_budget) < 1) drawPareto(o.pareto);
    else if (s.api) {
      if (paretoCache.budget === b) drawPareto(paretoCache.pts);
      else { paretoBox.replaceChildren(h('p.note', {}, 'Tracing the trade-off curve…')); paretoRemote(b).then((pts) => { paretoCache = { budget: b, pts }; if (store.get().planRes === r) drawPareto(pts); }).catch((e) => paretoBox.replaceChildren(h('p.note', {}, `Trade-off curve unavailable: ${e.message}`))); }
    } else paretoBox.replaceChildren(h('p.note', {}, `The trade-off curve was computed in advance at the default budget (${pct(o.default_budget / o.max_budget)} of the full cleanup cost). Move the budget there to see it.`));
    // robustness
    let robust = null;
    if (r.api?.plan_under_scenarios) {
      const rs = r.api.plan_under_scenarios;
      robust = h('table.cmp', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Held fixed, re-run under'), h('th', {}, 'Turtles'), h('th', {}, 'Reefs'))),
        h('tbody', {}, ...rs.map((x) => h('tr', {}, h('th', {}, SCEN[x.scenario] || x.scenario), h('td.num', {}, pct(x.J_wildlife)), h('td.num', {}, pct(x.J_reef))))));
    }
    const pr = r.origin === 'precomputed' && Math.abs(r.budget - s.plan.budget) > 1 ? h('p.note.tight', {}, `Showing the precomputed plan at ${num(r.budget)} units, the nearest available budget.`) : null;
    results.replaceChildren(...[
      pr,
      h('div.headline', {},
        h('div', {}, h('div.v', { style: { borderTopColor: C.turtle2 } }, pct(ev.J_wildlife)), h('div.k', {}, 'less modelled plastic overlap with turtle habitat (mean of 3 populations)')),
        h('div', {}, h('div.v', { style: { borderTopColor: C.coral } }, pct(ev.J_reef)), h('div.k', {}, `less modelled plastic overlap with reefs (mean of ${o.objective_receptors.filter((id, k) => o.objective_groups[k] === 'reef' && o.B[k] > 0).length})`))),
      h('p.contrast', {}, `Stops ${num(ev.prevented_tonnes)} of ${num(D.E.reduce((a, x) => a + x, 0))} t (${pct(ev.prevented_tonnes / D.E.reduce((a, x) => a + x, 0))}), using ${num(ev.cost)} of ${num(b)} units.${r.binding?.length ? ` Limited by ${bindingText(r.binding)}.` : ''}`),
      h('h3', {}, 'Compared with conventional rules, same budget'),
      table,
      h('p.note.tight', {}, rangeNote),
      h('h3', {}, 'Where and when to intercept'),
      cal,
      h('p.note.tight', {}, 'Green wedges on the map show each river’s share stopped; numbers rank them by tonnes. Drag the divider to compare the year without intervention and with the plan.'),
      h('h3', {}, 'By habitat'),
      reductionBars(redRows, 'Reduction in modelled plastic overlap, by habitat'),
      ev.excluded.length ? h('p.note.tight', {}, `${ev.excluded.map((id) => recLabel(D, m.receptors[D.recIndex[id]])).join(', ')}: no modelled overlap, so left out of the goal rather than counted as zero.`) : null,
      h('h3', {}, 'The trade-off'),
      paretoBox,
      robust ? [h('h3', {}, 'If the assumptions change'), robust, h('p.note.tight', {}, 'The plan is optimised once, then held fixed while the model is re-run with other mixing, currents, random seeds and turtle timing.')] : null,
      h('p.note', {}, h('strong', {}, 'What these numbers are. '), 'Percentage reductions in modelled plastic overlap with habitat, compared with no intervention, for the 30 modelled sources under 2012 currents. They are not counts of animals or measures of reef health, and they are not forecasts.'),
    ].flat().filter(Boolean));
  }
  update(s0, new Set(['planRes']));
  return { el, update };
}
function bindingText(b) {
  const n = (p) => b.filter((x) => x.startsWith(p)).length;
  const parts = [];
  if (b.includes('budget')) parts.push('the budget');
  if (n('annual_cap')) parts.push(`the per-source cap at ${n('annual_cap')} sources`);
  if (n('monthly_cap')) parts.push(`monthly capacity in ${n('monthly_cap')} months`);
  if (n('country')) parts.push(`${n('country')} country budgets`);
  return parts.join(', ') || b.join(', ');
}
const SCEN = { reference: 'Reference', K_low_1: 'Weak mixing (K = 1 m²/s)', K_high_100: 'Strong mixing (K = 100 m²/s)', time_mean_currents: 'Annual-mean currents', seed_2: 'Different random seed', migration_minus14d: 'Turtles 14 days earlier', migration_plus14d: 'Turtles 14 days later' };

// ====================================================================== Evidence
function evidencePanel(app) {
  const { D } = app; const m = D.model; const v = m.validation; const t = m.transport;
  const lvl = (k) => h(`span.lvl.lvl-${k}`, {}, { real: 'Real input', hybrid: 'Real input, modelled', hyp: 'Hypothetical', synth: 'Synthetic (tests only)', none: 'Not evaluated' }[k]);
  const rows = [
    ['River emissions', 'hybrid', `Meijer et al. 2021 modelled mid-point estimates (doi:10.1126/sciadv.aaz5803), ${m.sources.length} largest Atlantic-draining outlets in the region, ${pct(m.emissions_meta.coverage_of_domain)} of the region’s total. Modelled, not measured.`],
    ['Timing of emissions', 'hyp', `Constant daily rate. ${m.emissions_meta.discharge_status}. A hypothetical September-peaked profile is used only as a sensitivity test.`],
    ['Surface currents', 'real', `${t.current_provenance}`],
    ['Particle transport', 'hybrid', `${t.stats.particles.toLocaleString('en-GB')} particles, RK2 advection with random-walk mixing (K = ${t.config.diffusivity_m2s} m²/s), dt ${t.config.dt_hours} h, beaching on Natural Earth 10 m coastline. No windage or Stokes drift.`],
    ['Turtle habitat use', 'real', `OBIS satellite telemetry from Bonaire, 2003–2011: ${m.populations.map((p) => `${SPECIES[p.species].toLowerCase()} ${p.n_individuals}`).join(', ')} individuals. ${m.wildlife_log.mansfield_status || ''}`],
    ['Coral reefs', 'real', `UNEP-WCMC Global Distribution of Coral Reefs v4.1: ${m.reef_log.n_polygons} polygons in ${m.reef_log.n_regions} MEOW ecoregions, ${num(m.reef_log.dataset_area_km2)} km².`],
    ['Costs and preventable share', 'hyp', 'Two-tier relative costs (1 and 2.5 units a tonne) and a 60% ceiling on what can be stopped from each river in each month are placeholders for comparing plans, not estimates.'],
  ];
  const fates = t.scenario_final_fates;
  const sb = v.scenario_benchmark;
  const stab = v.decision_stability;
  const always = stab.selection_frequency.filter((f) => f >= 0.999).length;
  const ever = stab.selection_frequency.filter((f) => f > 0).length;
  const el = h('div.panel', {},
    h('h2', {}, 'What this rests on'),
    orient('The data, assumptions and checks behind every number in this atlas.',
      'A model is only as useful as what it is built on and what was tested.',
      'Read what was checked, what was not, and where each dataset comes from.'),
    h('p.lede', {}, `${m.evidence_level[0].toUpperCase()}${m.evidence_level.slice(1)}. Real datasets drive the model; the assumptions that join them are listed here with the checks that were run, and the ones that were not.`),
    h('table.ev', {}, h('tbody', {}, ...rows.map(([k, l, d]) => h('tr', {}, h('th', {}, k, h('br'), lvl(l)), h('td', {}, d))))),
    h('h3', {}, 'Checks that were run'),
    h('ul.checks', {},
      h('li', {}, h('b', {}, 'Mass balance. '), `Released = afloat + beached + left domain, to ${sig(t.mass_report.max_fraction_error, 1)} (fraction). ${t.mass_report.passes ? 'Passes.' : 'Fails.'}`),
      h('li', {}, h('b', {}, 'Time step. '), `Halving dt to 1 h changes the daily distribution of plastic by a median total variation of ${sig(v.dt_convergence.median_total_variation)}; beached share ${pct(v.dt_convergence.beached_a, 1)} vs ${pct(v.dt_convergence.beached_b, 1)}.`),
      h('li', {}, h('b', {}, 'Random seed. '), `A second seed gives median total variation ${sig(v.seed_variation.median_total_variation)}, so seed noise is the same size as the time-step effect.`),
      h('li', {}, h('b', {}, 'Gaps in currents. '), `OSCAR has spatial gaps; ${pct(t.filled_velocity_time_share)} of particle time was spent in in-filled velocity (Laplace in-painting).`),
      h('li', {}, h('b', {}, 'Unit tests. '), '54 automated tests of the eight modules’ invariants (conservation, analytic cases, linearity, LP optimality).'),
    ),
    h('h3', {}, 'Where the plastic ends up, by scenario'),
    h('table.cmp', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Beached'), h('th', {}, 'Afloat at 180 d'))),
      h('tbody', {}, ...Object.entries(fates).map(([k, f]) => h('tr', {}, h('th', {}, SCEN[k] || k), h('td.num', {}, pct(f.beached, 1)), h('td.num', {}, pct(f.floating, 1)))))),
    h('h3', {}, 'Does targeting by ecology hold up?'),
    h('p.note.tight', {}, `${sb.note} Mean of turtle and reef reductions at ${num(m.optimization.default_budget)} units.`),
    h('table.cmp', {}, h('thead', {}, h('tr', {}, h('th', {}, ''), h('th', {}, 'Mass first'), h('th', {}, 'Balanced'))),
      h('tbody', {}, ...sb.rows.map((r) => h('tr', {}, h('th', {}, SCEN[r.scenario] || r.scenario), h('td.num', {}, pct(r.mass_first)), h('td.num', {}, pct(r.ecology_aware)))))),
    h('p.note.tight', {}, `The balanced plan stays ahead in ${sb.n_better} of ${sb.n} scenarios (by ${Math.round(sb.worst_pp)} to ${Math.round(Math.max(...sb.rows.map((r) => r.improvement_pp)))} percentage points). ${always} river-months (plastic released by one river in one month) are chosen in every scenario; ${ever} in at least one. ${stab.note}`),
    h('h3', {}, 'What each ingredient adds'),
    h('table.cmp', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Model variant'), h('th', {}, 'Mean reduction'))),
      h('tbody', {}, ...v.ablation.map((a) => h('tr', {}, h('th', {}, a.note), h('td.num', {}, a.J_balanced != null ? pct(a.J_balanced) : 'n/a'))))),
    h('p.note.tight', {}, 'Each variant plans with less information, then is scored on the full model. Removing seasonal habitat use costs little here; replacing 5-day currents with their annual mean costs the most.'),
    h('h3', {}, 'Not evaluated'),
    h('ul.checks.not', {},
      h('li', {}, h('b', {}, 'Drifter comparison. '), v.drifter_validation.replace('not evaluated: ', '')),
      h('li', {}, h('b', {}, 'Plastic observations. '), v.plastic_observation_validation.replace('not evaluated: ', '')),
      h('li', {}, h('b', {}, 'Held-out turtles. '), v.wildlife_holdout.replace('not evaluated: ', '')),
    ),
    h('h3', {}, 'Limits'),
    h('ul.checks', {},
      h('li', {}, 'One current year (2012) recycled; inter-annual variability is not represented.'),
      h('li', {}, 'Beaching is permanent; no resuspension, sinking, fragmentation or windage.'),
      h('li', {}, `Only ${m.sources.length} rivers; ${pct(1 - m.emissions_meta.coverage_of_domain)} of the region’s modelled riverine plastic and all coastal and at-sea sources are missing.`),
      h('li', {}, 'Turtle data come from one tagging site and few animals; the three populations are not representative of their species in the region.'),
      h('li', {}, 'Exposure is co-occurrence of plastic and habitat. It says nothing about ingestion, entanglement or harm.'),
    ),
    h('p.note', {}, 'Full technical details are in the model card, data manifest and build status documents in the project repository.'),
  );
  return { el };
}

export function renderPanel(app) {
  const mode = app.store.get().mode;
  return { pathways: pathwaysPanel, exposure: exposurePanel, sources: sourcesPanel, plan: planPanel, evidence: evidencePanel }[mode](app);
}
