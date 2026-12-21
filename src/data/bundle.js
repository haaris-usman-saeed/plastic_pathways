// Loads the computed model bundle written by backend/pathways/pipeline.py (data/bundle/).
// Nothing here invents values: every number on screen is read from, or computed from, these files.

const topojson = window.topojson;

async function fetchOk(url, kind = 'json') {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${url} returned HTTP ${r.status}`);
  return kind === 'json' ? r.json() : r.arrayBuffer();
}

export async function loadBundle(progress = () => {}) {
  progress('Reading the model bundle');
  const [model, topo50, topo110] = await Promise.all([
    fetchOk('data/bundle/model.json'),
    fetchOk('vendor/geo/land-50m.json'),
    fetchOk('vendor/geo/land-110m.json'),
  ]);
  progress('Loading transport and exposure matrices');
  const arrays = {};
  await Promise.all(Object.entries(model.files).map(async ([k, f]) => {
    arrays[k] = new Float32Array(await fetchOk(`data/bundle/${f.file}`, 'buf'));
    const n = f.shape.reduce((a, b) => a * b, 1);
    if (arrays[k].length !== n) throw new Error(`${f.file}: expected ${n} values, found ${arrays[k].length}`);
  }));
  progress('Preparing the atlas');
  return derive(model, arrays, topojson.feature(topo50, topo50.objects.land), topojson.feature(topo110, topo110.objects.land));
}

/** d3-geo wants clockwise exterior rings; a ring wound the other way covers the rest of the globe. */
export function fixWinding(ring) {
  return window.d3.geoArea({ type: 'Polygon', coordinates: [ring] }) > 2 * Math.PI ? ring.slice().reverse() : ring;
}

function derive(model, A, land50, land110) {
  for (const r of model.receptors) if (r.outline) r.outline = r.outline.filter((ring) => ring.length >= 4).map(fixWinding);
  const g = model.grid;
  const nCells = g.nx * g.ny;
  const Q = model.cohorts.E.length;
  const R = model.receptors.length;
  const S = model.sources.length;
  const nb = model.calendar.n_bins;
  const E = Float64Array.from(model.cohorts.E);
  const srcOf = Int32Array.from(model.cohorts.source_index);
  const monthOf = Int32Array.from(model.cohorts.month.map((m) => m - 1)); // 0-based

  const cellLon = (c) => g.lon0 + ((c % g.nx) + 0.5) * g.res;
  const cellLat = (c) => g.lat0 + (Math.floor(c / g.nx) + 0.5) * g.res;
  const cellOf = (lon, lat) => {
    const i = Math.floor((lon - g.lon0) / g.res), j = Math.floor((lat - g.lat0) / g.res);
    return i < 0 || j < 0 || i >= g.nx || j >= g.ny ? -1 : j * g.nx + i;
  };

  // geographic attribution triplets (month, cell, source, mean floating tonnes over that month)
  const geo = { m: A.geo_m, c: A.geo_c, s: A.geo_s, v: A.geo_v };

  // annual-mean occupancy per cohort (sparse): residual maps under any plan are computed from these
  const occ = { q: A.occ_q, c: A.occ_c, v: A.occ_v };

  const L = A.L; // (Q, R) days km^-2 per tonne
  const recIndex = Object.fromEntries(model.receptors.map((r, i) => [r.id, i]));
  const objIdx = model.optimization.objective_receptors.map((id) => recIndex[id]);

  const tracks = A.tracks; // (n_tracks, H+1, 2) lon/lat, NaN when not floating
  const nTracks = model.transport.track_meta.length;
  const H1 = model.files.tracks.shape[1];

  // populations' habitat use H (P, 12, cells) with NaN = unknown month
  const popIds = model.populations.filter((p) => p.eligible).map((p) => p.id);

  const plans = {};
  model.optimization.plan_keys.forEach((k, i) => { plans[k] = A.plans.subarray(i * Q, (i + 1) * Q); });

  return {
    model, A, land50, land110, g, nCells, Q, R, S, nb, E, srcOf, monthOf, cellLon, cellLat, cellOf,
    geo, occ, L, recIndex, objIdx, tracks, nTracks, H1, popIds, plans,
    wet: A.wet, oceanArea: A.ocean_area, H: A.H, X5: A.X5, lagQ: A.lag_q,
    cur: { u: A.cur_u, v: A.cur_v, filled: A.cur_filled, ...model.currents_display },
  };
}
