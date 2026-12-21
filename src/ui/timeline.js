// Month strip: the recurring model year. Bars show total modelled plastic afloat in the domain.
import { h, MONTHS, MON, num } from './dom.js';
import { activeWindows } from './atlas.js';
import { C } from '../viz/palette.js';

export function timeline(app) {
  const { store } = app;
  const tot = app.floatingByMonth; const mx = Math.max(...tot);
  const play = h('button.tl-play', { type: 'button', 'aria-label': 'Play the months' });
  const date = h('div.tl-date');
  const btns = MONTHS.map((m, i) => h('button.tl-m', {
    type: 'button', role: 'radio', 'aria-label': m, 'data-tip': `<b>${m}</b><br>${num(tot[i])} t afloat in the modelled region (monthly mean)`,
    onclick: () => store.set({ month: i, playing: false }),
  }, h('i', { style: { height: `${8 + 30 * tot[i] / mx}px` } }), h('span', {}, MON[i])));
  const strip = h('div.tl-months', { role: 'radiogroup', 'aria-label': 'Month of the model year' }, ...btns);
  strip.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    e.preventDefault(); const m = (store.get().month + 12 + d) % 12; store.set({ month: m, playing: false }); btns[m].focus();
  });
  const note = h('div.tl-note');
  const speed=h('select.tl-speed',{'aria-label':'Playback speed',onchange:e=>store.set({playback:Number(e.target.value)})},
    ...[0.5,1,2].map(v=>h('option',{value:v},v+'×')));
  speed.value='1';
  const el = h('div.tl', {}, h('div.tl-ctrl', {}, play, date, speed), h('div.tl-track', {}, strip, note));
  play.addEventListener('click', () => store.set({ playing: !store.get().playing }));
  let timer = null;
  return {
    el,
    update(s, ch) {
      if (ch.has('month') || ch.has('mode') || ch.has('receptor')) {
        const rec=app.D.model.receptors[app.D.recIndex[s.receptor]];
        btns.forEach((b,i)=>{
          const n=['exposure','sources'].includes(s.mode)?activeWindows(rec,i).length:0;
          b.classList.toggle('is-critical',!!n);
          b.setAttribute('aria-label',MONTHS[i]+(n?', critical overlap window':''));
        });
        btns.forEach((b, i) => { b.setAttribute('aria-checked', String(i === s.month)); b.tabIndex = i === s.month ? 0 : -1; });
        date.innerHTML = s.mode === 'plan' ? 'Whole year<small>annual mean</small>' : `${MONTHS[s.month]}<small>2012 currents</small>`;
        note.textContent = s.mode === 'plan' ? 'The plan comparison maps the annual mean; months are not used here.' : ['exposure','sources'].includes(s.mode) ? 'Underlined months contain critical overlap windows. The map card separates encounter dates from emission months.' : '';
        el.classList.toggle('is-annual', s.mode === 'plan');
      }
      if (ch.has('playing') || ch.has('mode') || ch.has('playback')) {
        const on = s.playing && s.mode !== 'plan';
        play.innerHTML = on
          ? `<svg width="14" height="14" viewBox="0 0 14 14"><rect x="3" y="2" width="3" height="10" fill="${C.salt}"/><rect x="8" y="2" width="3" height="10" fill="${C.salt}"/></svg>`
          : `<svg width="14" height="14" viewBox="0 0 14 14"><path d="M4 2 L12 7 L4 12 Z" fill="${C.salt}"/></svg>`;
        play.setAttribute('aria-label', on ? 'Pause' : 'Play the months');
        clearInterval(timer);
        if (on) timer = setInterval(() => store.set({ month: (store.get().month + 1) % 12 }), (app.reducedMotion ? 2600 : 1600) / s.playback);
      }
    },
  };
}
