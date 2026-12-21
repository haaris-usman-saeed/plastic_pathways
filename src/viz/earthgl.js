// EarthGL: draws the Earth and the gridded model fields with one fragment shader that inverts the
// map projection for every pixel. Each pixel is turned back into longitude and latitude and the
// textures are sampled there, so basemaps and model grids stay georeferenced in every projection
// (orthographic globe, Equal Earth, regional conic). The inverse formulas mirror d3-geo's own.
//
// Textures
//   relief  RGBA: R = Natural Earth ocean-bottom luminance, G = NE II shaded-relief luminance,
//                 B = land mask rasterised from Natural Earth 1:50m land. global + regional tile.
//   ne      RGB : Natural Earth II colour relief (land cover tints + shaded relief), global + regional.
//   planet  RGB : NASA Blue Marble NG (Dec 2004), global + regional tile; loaded on first use.
//   field   RGBA on the 0.5° model grid: R = plastic A, G = plastic B, B = avoided, A = overlap
//   hab     R    on the 0.5° model grid: turtle habitat use (sqrt-scaled), nearest-neighbour
//   cur     RGBA on the 1° currents grid: R = speed, G = gap-filled share
//   ramp    256 x 4: plastic, prevented, speed, depth

import { rampBytes, hexRgb } from './palette.js';

const VS = `#version 300 es
in vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }`;

const FS = `#version 300 es
precision highp float;
out vec4 o;
#define PI 3.141592653589793
uniform vec2 uRes; uniform float uDpr;
uniform int uProj; uniform float uK; uniform vec2 uT; uniform vec2 uRot; uniform vec3 uCon;
uniform int uBase; uniform float uRelief, uLight, uAtmos, uPlanetReady, uReliefReady, uNeReady;
uniform sampler2D tRelG, tRelR, tPlG, tPlR, tField, tHab, tCur, tRamp, tNeG, tNeR;
uniform vec4 uDom;          // lon0, lat0, lon span, lat span of the model grid
uniform vec4 uCurG;         // lon0, lat0, nx, ny of the currents node grid (1 degree)
uniform vec2 uObRange;      // ocean-bottom luminance range used for depth tone
uniform int uSel;           // which plastic channel: 0 A, 1 B, 2 avoided
uniform float uDens, uHab, uOv, uCov, uSpeed, uVeil;
uniform vec3 cSpace, cAbyss, cOcean, cLand, cSalt, cTurtle, cExposure, cAtmo, cHabEdge;

vec2 rotInv(vec2 lp) {
  float cp = cos(lp.y);
  vec3 v = vec3(cos(lp.x) * cp, sin(lp.x) * cp, sin(lp.y));
  float cP = cos(uRot.y), sP = sin(uRot.y);
  float lam = atan(v.y, v.x * cP + v.z * sP);
  float phi = asin(clamp(v.z * cP - v.x * sP, -1.0, 1.0));
  lam -= uRot.x;
  lam = mod(lam + PI, 2.0 * PI) - PI;
  return vec2(lam, phi);
}

// raw projection inverse; returns validity in .z, orthographic depth in .w
vec4 rawInv(vec2 r) {
  if (uProj == 0) {
    float q = dot(r, r);
    float nz = sqrt(max(0.0, 1.0 - q));
    return vec4(atan(r.x, nz), asin(clamp(r.y, -1.0, 1.0)), q <= 1.0 ? 1.0 : 0.0, nz);
  }
  if (uProj == 1) {
    const float A1 = 1.340264, A2 = -0.081106, A3 = 0.000893, A4 = 0.003796;
    float M = sqrt(3.0) / 2.0;
    float l = clamp(r.y, -1.4, 1.4);
    for (int i = 0; i < 10; i++) {
      float l2 = l * l, l6 = l2 * l2 * l2;
      float fy = l * (A1 + A2 * l2 + l6 * (A3 + A4 * l2)) - r.y;
      float fpy = A1 + 3.0 * A2 * l2 + l6 * (7.0 * A3 + 9.0 * A4 * l2);
      l -= fy / fpy;
    }
    float l2 = l * l, l6 = l2 * l2 * l2;
    float s = sin(l) / M;
    float lam = M * r.x * (A1 + 3.0 * A2 * l2 + l6 * (7.0 * A3 + 9.0 * A4 * l2)) / cos(l);
    float ok = (abs(s) <= 1.0 && abs(lam) <= PI && abs(l) < 1.05) ? 1.0 : 0.0;
    return vec4(lam, asin(clamp(s, -1.0, 1.0)), ok, 1.0);
  }
  float n = uCon.x, c = uCon.y, r0 = uCon.z;
  float r0y = r0 - r.y;
  float l = atan(r.x, abs(r0y)) * sign(r0y);
  if (r0y * n < 0.0) l -= PI * sign(r.x) * sign(r0y);
  float lam = l / n;
  float s = (c - (r.x * r.x + r0y * r0y) * n * n) / (2.0 * n);
  float ok = (abs(s) <= 1.0 && abs(lam) <= PI) ? 1.0 : 0.0;
  return vec4(lam, asin(clamp(s, -1.0, 1.0)), ok, 1.0);
}

// sample a plate carree texture with mip gradients that ignore the 180th-meridian seam
vec4 sampleWrap(sampler2D t, vec2 uv) {
  vec2 dx = dFdx(uv), dy = dFdy(uv);
  vec2 u2 = vec2(fract(uv.x + 0.5), uv.y);
  vec2 dx2 = dFdx(u2), dy2 = dFdy(u2);
  if (abs(dx2.x) < abs(dx.x)) dx.x = dx2.x;
  if (abs(dy2.x) < abs(dy.x)) dy.x = dy2.x;
  return textureGrad(t, uv, dx, dy);
}
vec3 ramp(float row, float v) { return texture(tRamp, vec2(clamp(v, 0.0, 1.0), (row + 0.5) / 4.0)).rgb; }
float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
// sun from the upper left, a little in front of the globe; sky tint for the atmosphere
const vec3 SUN = vec3(-0.46, 0.50, 0.73);
const vec3 SKY = vec3(0.42, 0.66, 0.96);
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec2 css = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  vec2 r = vec2((css.x - uT.x) / uK, (uT.y - css.y) / uK);
  vec4 inv = rawInv(r);
  vec2 g = rotInv(inv.xy) * (180.0 / PI);   // lon, lat in degrees
  float lon = g.x, lat = g.y;

  vec2 uvG = vec2((lon + 180.0) / 360.0, (90.0 - lat) / 180.0);
  vec2 uvR = vec2((lon + 110.0) / 100.0, (55.0 - lat) / 60.0);
  float eR = min(min(uvR.x, 1.0 - uvR.x), min(uvR.y, 1.0 - uvR.y));
  float wR = smoothstep(0.0, 0.03, eR);
  vec4 relG = sampleWrap(tRelG, uvG);
  vec4 relR = texture(tRelR, clamp(uvR, 0.0, 1.0));
  vec4 rel = mix(relG, relR, wR);
  vec4 relFlat = textureLod(tRelG, uvG, 5.0);
  float land = uReliefReady > 0.5 ? rel.b : 0.0;
  float ocean = 1.0 - smoothstep(0.35, 0.65, land);
  float depth = clamp((mix(relFlat.r, rel.r, uRelief) - uObRange.x) / (uObRange.y - uObRange.x), 0.0, 1.0);
  float hill = rel.g;

  vec2 uvF = vec2((lon - uDom.x) / uDom.z, (lat - uDom.y) / uDom.w);
  float inDom = step(0.0, uvF.x) * step(uvF.x, 1.0) * step(0.0, uvF.y) * step(uvF.y, 1.0);

  vec3 col;
  if (uBase == 1 && uPlanetReady > 0.5) {
    vec3 pl = mix(sampleWrap(tPlG, uvG).rgb, texture(tPlR, clamp(uvR, 0.0, 1.0)).rgb, wR);
    col = mix(pl, vec3(lum(pl)), 0.14) * 0.84;
  } else if (uBase == 2) {
    // sea: depth tone from the ocean-bottom raster, with its seabed relief (ridges, trenches,
    // shelf breaks) brought back as a high-pass over the tone
    float seabed = (rel.r - relFlat.r) * uRelief;
    vec3 sea = ramp(3.0, pow(depth, 1.1)) * (1.0 + 3.6 * seabed);
    // land: Natural Earth II's own tints and hill shading, quietened to sit under the data
    vec3 ne = mix(sampleWrap(tNeG, uvG).rgb, texture(tNeR, clamp(uvR, 0.0, 1.0)).rgb, wR);
    vec3 tint = mix(ne, vec3(lum(ne)), 0.30) * vec3(0.44, 0.46, 0.44);
    vec3 plain = cLand * 0.75 + vec3(0.36, 0.37, 0.35) * mix(0.55, hill, uRelief) * 0.55;
    vec3 ground = mix(plain, mix(vec3(lum(tint)) * 0.95, tint, uRelief * 0.4 + 0.6), uNeReady);
    col = mix(sea, ground, 1.0 - ocean);
  } else if (uBase == 3) {
    vec3 sea = mix(cAbyss, cOcean, 0.35 + 0.65 * depth * mix(0.35, 1.0, uRelief));
    vec3 ground = cLand + (hill - 0.62) * 0.10 * uRelief;
    col = mix(sea, ground, 1.0 - ocean);
  } else if (uBase == 4) {
    vec3 sea = mix(cAbyss * 0.85, cAbyss, depth * 0.6);
    col = mix(sea, cLand * 0.78, 1.0 - ocean);
  } else {
    vec3 sea = mix(cAbyss, cOcean, inDom);
    col = mix(sea, cLand, 1.0 - ocean);
  }

  vec3 nrm = vec3(r.x, r.y, inv.w);
  float ndl = dot(nrm, SUN);
  if (uProj == 0 && inv.z > 0.5) {
    // sun glint on open water, kept faint so it never reads as data
    vec3 hv = normalize(SUN + vec3(0.0, 0.0, 1.0));
    float spec = pow(max(dot(nrm, hv), 0.0), 70.0) * 0.20 + pow(max(dot(nrm, hv), 0.0), 8.0) * 0.035;
    col += vec3(0.80, 0.88, 1.0) * spec * ocean * uLight;
  }

  // currents grid (node-registered, 1 degree)
  vec2 uvC = vec2(((lon - uCurG.x) + 0.5) / uCurG.z, ((lat - uCurG.y) + 0.5) / uCurG.w);
  vec4 cur = texture(tCur, uvC);
  float spOn = (uBase == 4 ? max(uSpeed, 0.85) : uSpeed) * inDom * ocean;
  col = mix(col, ramp(2.0, cur.r), spOn * smoothstep(0.0, 0.08, cur.r) * 0.9);

  // the modelled region is the only place with model data: veil everything else slightly
  col = mix(col, cSpace, uVeil * (1.0 - inDom));

  // model fields, ocean only
  vec4 f = texture(tField, uvF);
  float v = uSel == 0 ? f.r : (uSel == 1 ? f.g : f.b);
  float dOn = uDens * inDom * ocean * step(0.004, v);
  col = mix(col, ramp(uSel == 2 ? 1.0 : 0.0, v), dOn * (0.42 + 0.53 * smoothstep(0.0, 0.3, v)));

  float h = texture(tHab, uvF).r;
  float hOn = uHab * inDom * ocean;
  col = mix(col, cTurtle, hOn * (h > 0.03 ? 0.10 + 0.36 * h : 0.0));
  float env = step(0.5, h);
  col = mix(col, cHabEdge, uHab * inDom * clamp(fwidth(env) * 1.5, 0.0, 1.0) * 0.95);

  float ov = f.a;
  col = mix(col, cExposure, uOv * inDom * ocean * smoothstep(0.03, 0.55, ov) * 0.92);
  col += cExposure * uOv * inDom * ocean * smoothstep(0.6, 1.0, ov) * 0.18;

  float hatch = step(fract((gl_FragCoord.x + gl_FragCoord.y) / (7.0 * uDpr)), 0.17);
  col = mix(col, cSalt, uCov * inDom * ocean * step(0.5, cur.g) * hatch * 0.28);
  col = mix(col, cSpace, uCov * 0.35 * (1.0 - inDom));

  // light: a soft terminator (the night side dims but stays readable) and limb darkening
  if (uProj == 0) {
    float day = smoothstep(-0.35, 0.85, ndl);
    col *= mix(1.0, 0.58 + 0.52 * day, uLight);
    col *= mix(1.0, 0.62 + 0.38 * smoothstep(0.0, 0.3, inv.w), uLight);
  }

  if (inv.z < 0.5) {
    vec3 bg = cSpace;
    if (uProj == 0) {
      // a thin sunlit shell of air just outside the limb, brighter on the sun side
      float px = (length(r) - 1.0) * uK;
      float sunSide = 0.35 + 0.65 * smoothstep(-0.7, 0.9, dot(normalize(r), normalize(SUN.xy)));
      float halo = exp(-px / max(4.0, 0.022 * uK)) * 0.60 + exp(-px / max(14.0, 0.08 * uK)) * 0.10;
      bg = mix(cSpace, SKY, clamp(halo * sunSide * uAtmos, 0.0, 1.0));
      // sparse, faint stars, held still on the screen
      vec2 sp = css / 3.0; vec2 cell = floor(sp); float hs = hash(cell);
      float star = step(0.9975, hs) * smoothstep(0.42, 0.0, length(fract(sp) - 0.5)) * (0.25 + 0.6 * fract(hs * 97.0));
      bg += vec3(0.85, 0.9, 1.0) * star * 0.55 * (1.0 - clamp(halo * 3.0, 0.0, 1.0)) * uAtmos;
    }
    o = vec4(bg, 1.0);
    return;
  }
  if (uProj == 0) {
    // the same air seen inside the limb: blue scattering that thickens toward the edge
    float fres = pow(1.0 - clamp(inv.w, 0.0, 1.0), 2.6);
    float lit = 0.3 + 0.7 * smoothstep(-0.3, 0.8, ndl);
    col = mix(col, SKY * 0.9, clamp(fres * 0.62 * lit * uAtmos, 0.0, 1.0));
  }
  o = vec4(col, 1.0);
}`;

const CON = (() => { // d3.geoConicEqualArea().parallels([12, 38]) raw constants
  const y0 = 12 * Math.PI / 180, y1 = 38 * Math.PI / 180;
  const sy0 = Math.sin(y0), n = (sy0 + Math.sin(y1)) / 2, c = 1 + sy0 * (2 * n - sy0);
  return [n, c, Math.sqrt(c) / n];
})();

const rgb01 = (hex) => hexRgb(hex).map((x) => x / 255);

export class EarthGL {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, preserveDrawingBuffer: false });
    this.ok = !!gl; if (!gl) return;
    this.gl = gl;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const p = gl.createProgram();
    try { gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); } catch (e) { console.error(e); this.ok = false; return; }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.error(gl.getProgramInfoLog(p)); this.ok = false; return; }
    this.prog = p; gl.useProgram(p);
    const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); this.u[info.name] = gl.getUniformLocation(p, info.name); }
    this.units = { tRelG: 0, tRelR: 1, tPlG: 2, tPlR: 3, tField: 4, tHab: 5, tCur: 6, tRamp: 7, tNeG: 8, tNeR: 9 };
    for (const [k, unit] of Object.entries(this.units)) gl.uniform1i(this.u[k], unit);
    this.tex = {};
    const one = new Uint8Array([128, 128, 0, 255]);
    for (const k of Object.keys(this.units)) this.tex[k] = this._tex(k, 1, 1, one, { linear: true });
    this.reliefReady = false; this.neReady = false; this.planetReady = false; this.obRange = [0.3, 0.7];
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  }

  _tex(name, w, h, data, { linear = true, mip = false, format = 'RGBA', src = null } = {}) {
    const gl = this.gl;
    const t = this.tex[name] || gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + this.units[name]); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    const fmt = format === 'R' ? gl.RED : gl.RGBA; const ifmt = format === 'R' ? gl.R8 : gl.RGBA8;
    if (src) gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, fmt, gl.UNSIGNED_BYTE, src);
    else gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, fmt, gl.UNSIGNED_BYTE, data);
    if (mip) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mip ? gl.LINEAR_MIPMAP_LINEAR : (linear ? gl.LINEAR : gl.NEAREST));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear ? gl.LINEAR : gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, name.endsWith('G') ? gl.REPEAT : gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    if (mip) { const ext = gl.getExtension('EXT_texture_filter_anisotropic'); if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, 4); }
    this.tex[name] = t;
    return t;
  }

  setRamps(C) {
    const rows = [C.plasticRamp, C.preventedRamp, C.speedRamp, C.depth].map(rampBytes);
    const all = new Uint8Array(256 * 4 * 4); rows.forEach((r, i) => all.set(r, i * 256 * 4));
    this._tex('tRamp', 256, 4, all, { linear: true });
    this.colors = {
      cSpace: rgb01(C.space), cAbyss: rgb01(C.abyss2), cOcean: rgb01(C.ocean), cLand: rgb01(C.land), cSalt: rgb01(C.salt),
      cTurtle: rgb01(C.turtle2), cExposure: rgb01(C.exposure), cAtmo: rgb01(C.current),
    };
  }
  setField(rgba, nx, ny) { this._tex('tField', nx, ny, rgba, { linear: true }); }
  setHabitat(r8, nx, ny) { this._tex('tHab', nx, ny, r8, { linear: false, format: 'R' }); }
  setCurrents(rgba, nx, ny) { this._tex('tCur', nx, ny, rgba, { linear: true }); }

  /** Builds the packed relief textures (ocean-bottom, shaded relief, land mask) in the browser. */
  async loadRelief(land) {
    const [obG, neG, obR, neR] = await Promise.all(['ob-global', 'ne2-global', 'ob-region', 'ne2-region'].map((n) => loadImage(`assets/basemaps/${n}.jpg`)));
    const gw = Math.min(4096, this.maxTex);
    const g = packRelief(obG, neG, land, gw, gw / 2, [-180, -90, 180, 90]);
    const r = packRelief(obR, neR, land, obR.naturalWidth, obR.naturalHeight, [-110, -5, -10, 55]);
    this.obRange = g.range;
    this._tex('tRelG', gw, gw / 2, g.data, { mip: true });
    this._tex('tRelR', r.w, r.h, r.data, { mip: true });
    // the colour relief itself, for land tints
    this._tex('tNeG', 0, 0, null, { mip: true, src: neG });
    this._tex('tNeR', 0, 0, null, { mip: true, src: neR });
    this.reliefReady = true; this.neReady = true;
  }

  async loadPlanet() {
    if (this.planetReady || this._planetLoading) return this._planetLoading;
    this._planetLoading = (async () => {
      const [g, r] = await Promise.all([loadImage('assets/basemaps/bluemarble-global.jpg'), loadImage('assets/basemaps/bluemarble-region.jpg')]);
      this._tex('tPlG', 0, 0, null, { mip: true, src: g });
      this._tex('tPlR', 0, 0, null, { mip: true, src: r });
      this.planetReady = true;
    })();
    return this._planetLoading;
  }

  resize(w, h) { if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; } }

  /** panes: [{ proj, k, t:[x,y], rot:[λ0, φ0] (degrees), clip:{x,y,w,h}, sel, opacity:{...} }] in CSS px */
  render(panes, st, dpr, dom, curG) {
    const gl = this.gl; const u = this.u;
    const W = this.canvas.width, H = this.canvas.height;
    gl.viewport(0, 0, W, H);
    gl.uniform2f(u.uRes, W, H); gl.uniform1f(u.uDpr, dpr);
    gl.uniform3f(u.uCon, ...CON);
    gl.uniform4f(u.uDom, dom.lon0, dom.lat0, dom.lonSpan, dom.latSpan);
    gl.uniform4f(u.uCurG, curG.lon0, curG.lat0, curG.nx, curG.ny);
    gl.uniform2f(u.uObRange, this.obRange[0], this.obRange[1]);
    gl.uniform1i(u.uBase, { original: 0, planetary: 1, bathymetric: 2, scientific: 3, circulation: 4 }[st.basemap] ?? 0);
    gl.uniform1f(u.uRelief, st.relief ? 1 : 0); gl.uniform1f(u.uLight, st.lighting ? 1 : 0); gl.uniform1f(u.uAtmos, st.atmosphere ? 1 : 0);
    gl.uniform1f(u.uPlanetReady, this.planetReady ? 1 : 0); gl.uniform1f(u.uReliefReady, this.reliefReady ? 1 : 0); gl.uniform1f(u.uNeReady, this.neReady ? 1 : 0);
    for (const [k, v] of Object.entries(this.colors)) gl.uniform3f(u[k], ...v);
    gl.enable(gl.SCISSOR_TEST);
    for (const p of panes) {
      const c = p.clip;
      const x0 = Math.max(0, Math.floor(c.x * dpr)), y0 = Math.max(0, Math.floor((st.h - c.y - c.h) * dpr));
      gl.scissor(x0, y0, Math.max(0, Math.ceil(c.w * dpr)), Math.max(0, Math.ceil(c.h * dpr)));
      gl.uniform1i(u.uProj, { globe: 0, world: 1, region: 2 }[p.proj]);
      gl.uniform1f(u.uK, p.k); gl.uniform2f(u.uT, p.t[0], p.t[1]);
      gl.uniform2f(u.uRot, p.rot[0] * Math.PI / 180, p.rot[1] * Math.PI / 180);
      gl.uniform1i(u.uSel, p.sel || 0);
      const o = p.opacity;
      gl.uniform1f(u.uDens, o.density); gl.uniform1f(u.uHab, o.habitat); gl.uniform1f(u.uOv, o.overlap);
      gl.uniform1f(u.uCov, o.coverage); gl.uniform1f(u.uSpeed, o.speed); gl.uniform1f(u.uVeil, o.veil);
      gl.uniform3f(u.cHabEdge, ...(p.habEdge ? rgb01(p.habEdge) : this.colors.cTurtle));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.SCISSOR_TEST);
  }
}

function loadImage(url) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error(`${url} failed to load`)); im.src = url; });
}

function packRelief(ob, ne, land, w, h, [lon0, lat0, lon1, lat1]) {
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(ob, 0, 0, w, h); const A = ctx.getImageData(0, 0, w, h).data;
  ctx.drawImage(ne, 0, 0, w, h); const B = ctx.getImageData(0, 0, w, h).data;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h);
  const d3 = window.d3; const rad = Math.PI / 180;
  const k = w / ((lon1 - lon0) * rad);
  const proj = d3.geoEquirectangular().scale(k).translate([-lon0 * rad * k, lat1 * rad * k]).precision(0.1);
  ctx.beginPath(); d3.geoPath(proj, ctx)(land); ctx.fillStyle = '#fff'; ctx.fill();
  const M = ctx.getImageData(0, 0, w, h).data;
  const out = new Uint8Array(w * h * 4);
  const hist = new Uint32Array(256);
  for (let i = 0, n = w * h; i < n; i++) {
    const j = i * 4;
    const a = (A[j] * 77 + A[j + 1] * 150 + A[j + 2] * 29) >> 8;
    out[j] = a; out[j + 1] = (B[j] * 77 + B[j + 1] * 150 + B[j + 2] * 29) >> 8; out[j + 2] = M[j]; out[j + 3] = 255;
    if (M[j] < 20) hist[a]++;
  }
  const tot = hist.reduce((s, x) => s + x, 0); let c = 0, lo = 0, hi = 255;
  for (let i = 0; i < 256; i++) { c += hist[i]; if (c < tot * 0.01) lo = i; if (c < tot * 0.995) hi = i; }
  return { data: out, w, h, range: [lo / 255, Math.max(lo + 8, hi) / 255] };
}
