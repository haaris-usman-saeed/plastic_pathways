// One colour system for maps, legends and charts. C and F are live objects: applyTheme() swaps
// their values in place, so every module that imported them draws with the active theme on its
// next render. Roles never change between modes: amber = plastic mass, desaturated cyan =
// circulation, the habitat hue = turtles, the reef hue = reefs, vermilion = calculated overlap,
// the prevented hue = plastic a plan stops.

export const THEMES = {
  atlas: {
    label: 'Original atlas',
    abyss: '#06141F', abyss2: '#0A1D2B', ocean: '#0B2536', ocean2: '#123247', oceanEdge: '#16405A', space: '#040D14',
    land: '#1F2E35', coast: 'rgba(214, 222, 214, 0.42)', graticule: 'rgba(141, 182, 206, 0.075)',
    salt: '#ECE5D5', salt2: '#A7B6BD', salt3: '#6E8591', rule: 'rgba(236, 229, 213, 0.13)', ruleStrong: 'rgba(236, 229, 213, 0.28)',
    panel: 'rgba(6, 20, 31, 0.86)',
    paper: '#E8E3D8', paper2: '#DED8CB', paper3: '#F1EDE5', ink: '#14202A', ink2: '#46525A', ink3: '#565E5C', signalInk: '#8A5300',
    current: '#8DB6CE', plastic: '#D38E11', plasticHead: '#F6D58C', exposure: '#D73C27',
    turtle: '#6F7D1A', turtle2: '#A9B83F', coral: '#D871A1', prevented: '#2EB69C', whale: '#2EB69C',
    plasticRamp: ['#3B2A12', '#8A5A0C', '#D38E11', '#F1C76A', '#FBF0CF'],
    preventedRamp: ['#0C2E2A', '#145A50', '#2EB69C', '#A6E8D8'],
    speedRamp: ['#0B2536', '#1D4A63', '#3F7894', '#8DB6CE'],
    depth: ['#050F17', '#0A1E2C', '#123247', '#1E4B62', '#3D7387'],
  },
  ocean: {
    label: 'Oceanographic',
    abyss: '#08151C', abyss2: '#0B1B23', ocean: '#0E2531', ocean2: '#12252E', oceanEdge: '#1F3B49', space: '#050D12',
    land: '#17242A', coast: 'rgba(200, 216, 214, 0.40)', graticule: 'rgba(149, 171, 181, 0.10)',
    salt: '#E8EFEC', salt2: '#95ABB5', salt3: '#6B828C', rule: 'rgba(48, 66, 75, 0.95)', ruleStrong: '#40565F',
    panel: 'rgba(8, 21, 28, 0.88)',
    paper: '#E3E5E0', paper2: '#D7DAD4', paper3: '#EEF0EC', ink: '#10202A', ink2: '#425159', ink3: '#525E63', signalInk: '#7E5410',
    current: '#8FB8C6', plastic: '#DCA451', plasticHead: '#F4D9A6', exposure: '#E26D59',
    turtle: '#2F7F76', turtle2: '#58B9AD', coral: '#C99DCF', prevented: '#B3CF6E', whale: '#B3CF6E',
    plasticRamp: ['#2B2416', '#6E5226', '#DCA451', '#EDCB8D', '#F8EEDB'],
    preventedRamp: ['#1E2A14', '#3F5A23', '#8AAE4A', '#D3E7A6'],
    speedRamp: ['#0E2531', '#21485A', '#4B7C8E', '#9CC4D0'],
    depth: ['#040C11', '#0A1A22', '#112B37', '#1B4250', '#3A6A76'],
  },
};

export const TYPE = {
  atlas: {
    label: 'Spectral and Public Sans',
    display: "'Spectral', 'Iowan Old Style', Georgia, serif",
    sans: "'Public Sans', 'Helvetica Neue', system-ui, sans-serif",
    mono: "'Public Sans', 'Helvetica Neue', system-ui, sans-serif",
    num: "'Spectral', Georgia, serif",
    mapLabel: "italic 400 {s}px 'Spectral', Georgia, serif", labelCase: (s) => s, labelSpacing: '0.12em',
  },
  ocean: {
    label: 'Public Sans only',
    display: "'Public Sans', 'Helvetica Neue', system-ui, sans-serif",
    sans: "'Public Sans', 'Helvetica Neue', system-ui, sans-serif",
    mono: "'Public Sans', 'Helvetica Neue', system-ui, sans-serif",
    num: "'Public Sans', 'Helvetica Neue', system-ui, sans-serif",
    mapLabel: "500 {s}px 'Public Sans', 'Helvetica Neue', sans-serif", labelCase: (s) => s, labelSpacing: '0.14em',
  },
};

export const C = { ...THEMES.atlas };
export const F = { ...TYPE.atlas };
export const mapFont = (size) => F.mapLabel.replace('{s}', Math.round(size));

const listeners = new Set();
export const onTheme = (fn) => listeners.add(fn);

export function applyTheme(themeId, typeId) {
  Object.assign(C, THEMES[themeId] || THEMES.atlas);
  Object.assign(F, TYPE[typeId] || TYPE.atlas);
  const root = document.documentElement; const st = root.style;
  const vars = {
    '--abyss': C.abyss, '--abyss-2': C.abyss2, '--ocean': C.ocean, '--ocean-2': C.ocean2, '--panel': C.panel,
    '--salt': C.salt, '--salt-2': C.salt2, '--salt-3': C.salt3, '--rule': C.rule, '--rule-strong': C.ruleStrong,
    '--current': C.current, '--plastic': C.plastic, '--exposure': C.exposure, '--whale': C.prevented,
    '--prevented': C.prevented, '--turtle': C.turtle2, '--coral': C.coral,
    '--plastic-ramp': `linear-gradient(90deg, ${C.plasticRamp.join(', ')})`,
    '--prevented-ramp': `linear-gradient(90deg, ${C.preventedRamp.join(', ')})`,
    '--speed-ramp': `linear-gradient(90deg, ${C.speedRamp.join(', ')})`,
    '--paper': C.paper, '--paper-2': C.paper2, '--paper-3': C.paper3,
    '--ink': C.ink, '--ink-2': C.ink2, '--ink-3': C.ink3, '--signal-ink': C.signalInk,
    '--serif': F.display, '--sans': F.sans, '--mono': F.mono, '--numfont': F.num,
  };
  for (const [k, v] of Object.entries(vars)) st.setProperty(k, v);
  root.dataset.theme = themeId; root.dataset.type = typeId;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', C.paper);
  listeners.forEach((fn) => fn());
}

export function rgba(hex, a) {
  if (hex.startsWith('rgb')) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

export function hexRgb(hex) { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

/** 256 RGBA entries interpolated through the stops (for WebGL ramp textures). */
export function rampBytes(stops) {
  const out = new Uint8Array(256 * 4); const cols = stops.map(hexRgb);
  for (let i = 0; i < 256; i++) {
    const t = (i / 255) * (cols.length - 1); const k = Math.min(cols.length - 2, Math.floor(t)); const f = t - k;
    for (let j = 0; j < 3; j++) out[i * 4 + j] = Math.round(cols[k][j] * (1 - f) + cols[k + 1][j] * f);
    out[i * 4 + 3] = 255;
  }
  return out;
}
