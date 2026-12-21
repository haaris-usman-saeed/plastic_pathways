// On narrow screens the margin column becomes a bottom sheet over a full-height map.
// The handle is a real button (Enter/Space toggles), and dragging it tracks the finger 1:1,
// then settles on the snap point nearest to where the flick was heading.
import { h } from './dom.js';

const project = (v, d = 0.998) => (v / 1000) * d / (1 - d); // Apple's momentum projection, v in px/s
const rubber = (over, dim, c = 0.55) => (over * dim * c) / (dim + c * Math.abs(over));

export function installSheet(app, column, onChange) {
  const mq = window.matchMedia('(max-width: 860px)');
  const handle = h('button.sheet-handle', { type: 'button', 'aria-controls': 'column', 'aria-expanded': 'false', 'aria-label': 'Expand panel' }, h('i', { 'aria-hidden': 'true' }));
  column.prepend(handle);
  let state = 'peek'; let heightNow = 0; let dragged = false;
  const mast = () => document.querySelector('.masthead')?.offsetHeight || 50;
  const snaps = () => {
    const vh = window.innerHeight;
    return { min: 116, peek: Math.round(Math.max(260, vh * 0.42)), full: Math.round(vh - mast() - 10) };
  };
  function apply(px, settle = true) {
    heightNow = px;
    column.style.height = `${px}px`;
    if (settle) onChange?.({ state, visible: px, peek: snaps().peek });
  }
  function set(next) {
    state = next; const s = snaps();
    column.classList.remove('is-dragging');
    apply(s[next]);
    handle.setAttribute('aria-expanded', String(next === 'full'));
    handle.setAttribute('aria-label', next === 'full' ? 'Collapse panel' : 'Expand panel');
    document.querySelector('#app').dataset.sheet = next;
  }
  handle.addEventListener('click', () => {
    if (dragged) { dragged = false; return; }
    set(state === 'full' ? 'peek' : 'full');
  });
  // drag
  let startY = 0, startH = 0, hist = [];
  handle.addEventListener('pointerdown', (e) => {
    if (!mq.matches) return;
    handle.setPointerCapture(e.pointerId);
    startY = e.clientY; startH = heightNow; hist = [[e.clientY, e.timeStamp]]; dragged = false;
    column.classList.add('is-dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const dy = startY - e.clientY;
    if (!dragged && Math.abs(dy) < 6) return;
    dragged = true;
    const s = snaps(); let px = startH + dy;
    if (px > s.full) px = s.full + rubber(px - s.full, s.full);
    if (px < s.min) px = s.min - rubber(s.min - px, s.min);
    apply(px, false);
    hist.push([e.clientY, e.timeStamp]); if (hist.length > 6) hist.shift();
  });
  const end = (e) => {
    if (!handle.hasPointerCapture?.(e.pointerId) && !dragged) { column.classList.remove('is-dragging'); return; }
    column.classList.remove('is-dragging');
    if (!dragged) return;
    const [a, b] = [hist[0], hist[hist.length - 1]];
    const v = b && a && b[1] > a[1] ? (a[0] - b[0]) / ((b[1] - a[1]) / 1000) : 0; // upward px/s
    const target = heightNow + project(v);
    const s = snaps();
    const best = Object.entries(s).sort((x, y) => Math.abs(x[1] - target) - Math.abs(y[1] - target))[0][0];
    set(best);
  };
  handle.addEventListener('pointerup', end); handle.addEventListener('pointercancel', end);
  const sync = () => {
    if (mq.matches) set(state);
    else { column.style.height = ''; delete document.querySelector('#app').dataset.sheet; onChange?.(null); }
  };
  mq.addEventListener('change', sync);
  window.addEventListener('resize', () => { if (mq.matches) set(state); });
  sync();
  return { set, get state() { return state; }, get narrow() { return mq.matches; } };
}
