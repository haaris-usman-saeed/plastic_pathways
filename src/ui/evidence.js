// Kinds of evidence, named the same way everywhere. Each carries a line pattern as well as a
// colour (drawn by CSS), so the distinction never rests on colour alone.
import { h } from './dom.js';

export const EVIDENCE = {
  observed: { label: 'Observed', note: 'Measured in the field: satellite-tracked turtles, mapped reefs, satellite-derived currents.' },
  published: { label: 'Published estimate', note: 'River plastic from Meijer and colleagues (2021). A model estimate, not a measurement.' },
  simulated: { label: 'Simulated', note: 'Particles carried by 2012 surface currents in this model.' },
  schematic: { label: 'Schematic global', note: 'Generalised paths drawn for context. Not model results.' },
  proxy: { label: 'Exposure proxy', note: 'Plastic and habitat in the same place at the same time. Not ingestion, injury or death.' },
  optimised: { label: 'Optimisation result', note: 'Chosen by a linear-programming solver for the stated priority and budget.' },
  hypothetical: { label: 'Hypothetical', note: 'An assumption used to compare options, such as relative cleanup costs.' },
};

/** A quiet line listing the kinds of evidence a view rests on. */
export function evidenceLine(...kinds) {
  return h('p.evidence', {},
    h('span.ev-lead', {}, 'Based on'),
    ...kinds.map((k) => h(`span.ev.ev-${k}`, { 'data-tip': `<b>${EVIDENCE[k].label}</b><br>${EVIDENCE[k].note}`, tabindex: 0 },
      h('i', { 'aria-hidden': 'true' }), EVIDENCE[k].label)));
}

/** Plain-language orientation: what am I looking at, why it matters, what can I do. */
export function orient(look, why, can) {
  return h('dl.orient', {},
    h('div', {}, h('dt', {}, 'You are looking at'), h('dd', {}, look)),
    h('div', {}, h('dt', {}, 'Why it matters'), h('dd', {}, why)),
    h('div', {}, h('dt', {}, 'You can'), h('dd', {}, can)));
}
