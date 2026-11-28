// Corner Studio generator: anamorphic corner stickers, in the browser.
//
// A 3D scene is built in the room-corner frame and projected from the eye
// point onto the ceiling and the two walls; each surface becomes one SVG
// sticker. A port of engine.py plus ten design families x ten variants.
//
// Local frame (mm): the room near the corner is the positive octant.
//   axis 0 (x): out from the RIGHT wall   axis 1 (y): out from the LEFT wall
//   axis 2 (d): down from the CEILING
// "Left"/"right" as seen by someone facing the corner from the eye point.

export const S = 300;
export const EYE = [900, 900, 900];
export const SURFACES = ['right-wall', 'left-wall', 'ceiling'];   // index = plane axis

// ------------------------------------------------------------------ math ---
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const centroid = (pts) => {
  let x = 0, y = 0, z = 0;
  for (const p of pts) { x += p[0]; y += p[1]; z += p[2]; }
  return [x / pts.length, y / pts.length, z / pts.length];
};
const AXV = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const others = (ax) => (ax === 0 ? [1, 2] : ax === 1 ? [0, 2] : [0, 1]);
function P(ax, a, u, b, w, c) { const p = [0, 0, 0]; p[ax] = a; p[u] = b; p[w] = c; return p; }
function newell(pts) {
  let nx = 0, ny = 0, nz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    nx += (a[1] - b[1]) * (a[2] + b[2]);
    ny += (a[2] - b[2]) * (a[0] + b[0]);
    nz += (a[0] - b[0]) * (a[1] + b[1]);
  }
  return norm([nx, ny, nz]);
}
function basis(axis) {
  const a = norm(axis);
  const h = Math.abs(a[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const u = norm(cross(a, h));
  return [a, u, cross(a, u)];
}
export function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// CPython's random.Random(seed).choice, bit for bit (MT19937 + _randbelow),
// so the original maze from maze-cube/generate.py comes out identical.
export function pyRandom(seed) {
  const mt = new Uint32Array(624);
  let mti = 625;
  const initGenrand = (s0) => {
    mt[0] = s0 >>> 0;
    for (mti = 1; mti < 624; mti++) { const pr = mt[mti - 1] ^ (mt[mti - 1] >>> 30); mt[mti] = (Math.imul(1812433253, pr) + mti) >>> 0; }
  };
  const initByArray = (key) => {
    initGenrand(19650218);
    let i = 1, j = 0;
    for (let k = Math.max(624, key.length); k; k--) {
      const pr = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = ((mt[i] ^ Math.imul(pr, 1664525)) + key[j] + j) >>> 0;
      i++; j++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
      if (j >= key.length) j = 0;
    }
    for (let k = 623; k; k--) {
      const pr = mt[i - 1] ^ (mt[i - 1] >>> 30);
      mt[i] = ((mt[i] ^ Math.imul(pr, 1566083941)) - i) >>> 0;
      i++;
      if (i >= 624) { mt[0] = mt[623]; i = 1; }
    }
    mt[0] = 0x80000000;
  };
  const next = () => {
    if (mti >= 624) {
      for (let kk = 0; kk < 624; kk++) {
        const y = (mt[kk] & 0x80000000) | (mt[(kk + 1) % 624] & 0x7fffffff);
        mt[kk] = mt[(kk + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      mti = 0;
    }
    let y = mt[mti++];
    y ^= y >>> 11; y ^= (y << 7) & 0x9d2c5680; y ^= (y << 15) & 0xefc60000; y ^= y >>> 18;
    return y >>> 0;
  };
  initByArray([seed >>> 0]);
  const below = (n) => { const k = 32 - Math.clz32(n); let r = next() >>> (32 - k); while (r >= n) r = next() >>> (32 - k); return r; };
  return (arr) => arr[below(arr.length)];
}

// ---------------------------------------------------------------- colour ---
const hex = (s) => { s = s.replace('#', ''); return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16)); };
const col = (c) => (typeof c === 'string' ? hex(c) : c);
const mix = (a, b, t) => { a = col(a); b = col(b); return [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t); };
const clampRgb = (c) => c.map((v) => Math.max(0, Math.min(255, Math.round(v))));
const toHex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const scale = (c, k) => clampRgb(col(c).map((v) => v * k));
function ramp(stops, t) {
  t = Math.max(0, Math.min(1, t));
  const n = stops.length - 1;
  const x = t * n, i = Math.min(n - 1, Math.floor(x));
  return mix(stops[i], stops[i + 1], x - i);
}

class Mat {
  constructor(rgb, o = {}) {
    this.rgb = col(rgb);
    this.amb = o.amb ?? 0.58; this.dif = o.dif ?? 0.48;
    this.spec = o.spec ?? 0; this.shin = o.shin ?? 24;
    this.specRgb = o.specRgb ? col(o.specRgb) : [255, 248, 235];
  }
  shade(n, p, sc, gain = 1) {
    const d = Math.max(0, dot(n, sc.light));
    const k = (this.amb + this.dif * d) * gain;
    let c = this.rgb.map((v) => v * k);
    if (this.spec) {
      const h = norm(addv(sc.light, norm(sub(sc.eye, p))));
      const s = this.spec * Math.pow(Math.max(0, dot(n, h)), this.shin) * 255;
      c = c.map((v, i) => v + (s * this.specRgb[i]) / 255);
    }
    return clampRgb(c);
  }
  tint(rgb) { return Object.assign(Object.create(Mat.prototype), this, { rgb: col(rgb) }); }
}
const matte = (rgb, o = {}) => new Mat(rgb, { amb: 0.6, dif: 0.45, ...o });
const metal = (rgb, o = {}) => new Mat(rgb, { amb: 0.42, dif: 0.6, spec: 0.95, shin: 14, specRgb: [255, 242, 210], ...o });

// ------------------------------------------------------------------ clip ---
function clipPlane(pts, n, w) {
  const out = [];
  let prev = pts[pts.length - 1], dp = dot(n, prev) - w;
  for (const cur of pts) {
    const dc = dot(n, cur) - w;
    if ((dc >= 0) !== (dp >= 0)) out.push(lerp(prev, cur, dp / (dp - dc)));
    if (dc >= 0) out.push(cur);
    prev = cur; dp = dc;
  }
  return out;
}
function clipOctant(pts) {
  for (let a = 0; a < 3; a++) {
    if (pts.every((p) => p[a] >= 0)) continue;
    pts = clipPlane(pts, AXV[a], 0);
    if (pts.length < 3) return pts;
  }
  return pts;
}
function clip2(poly, nx, ny, c) {   // keep nx*x + ny*y >= c
  if (poly.length < 3) return [];
  const out = [];
  let prev = poly[poly.length - 1], dp = nx * prev[0] + ny * prev[1] - c;
  for (const cur of poly) {
    const dc = nx * cur[0] + ny * cur[1] - c;
    if ((dc >= 0) !== (dp >= 0)) { const t = dp / (dp - dc); out.push([prev[0] + (cur[0] - prev[0]) * t, prev[1] + (cur[1] - prev[1]) * t]); }
    if (dc >= 0) out.push(cur);
    prev = cur; dp = dc;
  }
  return out;
}
const clipBox2 = (poly, u0, w0, u1, w1) => clip2(clip2(clip2(clip2(poly, 1, 0, u0), 0, 1, w0), -1, 0, -u1), 0, -1, -w1);

// ------------------------------------------------------------------- BSP ---
const EPS = 1e-4;
function classify(poly, n, w) {
  let f = false, b = false;
  for (const p of poly.pts) {
    const s = dot(n, p) - w;
    if (s > EPS) f = true; else if (s < -EPS) b = true;
  }
  return f && b ? 3 : f ? 1 : b ? 2 : 0;
}
function split(poly, n, w) {
  const F = [], B = [], pts = poly.pts, k = pts.length;
  const ds = pts.map((p) => dot(n, p) - w);
  for (let i = 0; i < k; i++) {
    const a = pts[i], c = pts[(i + 1) % k], da = ds[i], dc = ds[(i + 1) % k];
    if (da >= -EPS) F.push(a);
    if (da <= EPS) B.push(a);
    if ((da > EPS && dc < -EPS) || (da < -EPS && dc > EPS)) { const m = lerp(a, c, da / (da - dc)); F.push(m); B.push(m); }
  }
  const mk = (pp) => (pp.length >= 3 ? { ...poly, pts: pp } : null);
  return [mk(F), mk(B)];
}
function bspOrder(items, eye) {
  const out = [];
  const walk = (items) => {
    if (!items.length) return;
    if (items.length === 1) { out.push(items[0]); return; }
    const k = items.length;
    const step = Math.max(1, Math.floor(k / 6)), sstep = Math.max(1, Math.floor(k / 120));
    let best = null, bestCost = Infinity;
    for (let i = 0, c = 0; i < k && c < 6; i += step, c++) {
      const cand = items[i];
      let splits = 0;
      for (let j = 0; j < k; j += sstep) if (classify(items[j], cand.n, cand.w) === 3) splits++;
      if (splits < bestCost) { best = cand; bestCost = splits; if (!splits) break; }
    }
    const { n, w } = best;
    const front = [], back = [], cop = [];
    for (const p of items) {
      const cl = classify(p, n, w);
      if (cl === 0) cop.push(p);
      else if (cl === 1) front.push(p);
      else if (cl === 2) back.push(p);
      else { const [f, b] = split(p, n, w); if (f) front.push(f); if (b) back.push(b); }
    }
    cop.sort((a, b) => a.layer - b.layer);
    if (dot(n, eye) - w >= 0) { walk(back); out.push(...cop); walk(front); }
    else { walk(front); out.push(...cop); walk(back); }
  };
  walk(items);
  return out;
}

// ----------------------------------------------------------------- scene ---
let VIEW_EYE = EYE;          // the eye in canonical units for the scene being built
class Scene {
  constructor({ light = [0.85, 0.25, 0.55], ordered = false } = {}) {
    this.size = S; this.eye = VIEW_EYE; this.light = norm(light); this.ordered = ordered;
    this.items = []; this.bg = [[], [], []]; this.raw = [[], [], []]; this.defs = '';
    this.casters = []; this.shadows = []; this.shadowRgb = [24, 10, 14];
  }
  add(pts, mat, o = {}) {
    const n = o.n || newell(pts);
    if (o.cast !== false && this.shadows.length) this.casters.push([pts, n]);
    pts = clipOctant(pts);
    if (pts.length < 3) return;
    const c = centroid(pts);
    if (dot(n, sub(this.eye, c)) <= 1e-9) return;
    const rgb = o.rgb ? clampRgb(col(o.rgb)) : mat.shade(n, c, this, o.gain ?? 1);
    for (let ax = 0; ax < 3; ax++) {
      if (n[ax] > 0.999 && pts.every((p) => Math.abs(p[ax]) < 1e-6)) { this.bg[ax].push([pts, rgb]); return; }
    }
    this.items.push({ pts, rgb, layer: o.layer || 0, n, w: dot(n, pts[0]) });
  }
  solid(faces, mat, o = {}) {
    const inside = o.inside || centroid(faces.flat());
    faces.forEach((f, i) => {
      let n = newell(f);
      if (dot(n, sub(centroid(f), inside)) < 0) n = mul(n, -1);
      this.add(f, o.mats ? o.mats[i] : mat, { ...o, n });
    });
  }
  box(lo, hi, mat, o = {}) { this.solid(boxFaces(lo, hi), mat, { ...o, inside: lerp(lo, hi, 0.5) }); }
  wall(ax, rgb, size = S) {
    const [u, w] = others(ax);
    this.add([P(ax, 0, u, 0, w, 0), P(ax, 0, u, size, w, 0), P(ax, 0, u, size, w, size), P(ax, 0, u, 0, w, size)], null,
      { n: AXV[ax], cast: false, rgb });
  }
  caster(pts, n) { if (this.shadows.length) this.casters.push([pts, n]); }

  stickers() {
    const polys = this.ordered ? this.items : bspOrder(this.items, this.eye);
    const res = [0, 1, 2].map((ax) => ({ bg: this.bg[ax], shadow: this.shadows.map(() => []), art: [], raw: this.raw[ax] }));
    let ext = this.size;
    this.shadows.forEach(([ldir], li) => {
      const L = norm(ldir);
      for (const [pts, n] of this.casters) {
        if (dot(n, L) <= 0) continue;
        for (let ax = 0; ax < 3; ax++) {
          if (L[ax] <= 1e-6) continue;
          let pr = pts.map((p) => sub(p, mul(L, p[ax] / L[ax])));
          for (const o of others(ax)) { pr = clipPlane(pr, AXV[o], 0); if (pr.length < 3) break; }
          if (pr.length >= 3) res[ax].shadow[li].push([pr, this.shadowRgb]);
        }
      }
    });
    const E = this.eye;
    for (const poly of polys) {
      for (let ax = 0; ax < 3; ax++) {
        let pr = poly.pts.map((p) => { const t = E[ax] / (E[ax] - p[ax]); return [E[0] + t * (p[0] - E[0]), E[1] + t * (p[1] - E[1]), E[2] + t * (p[2] - E[2])]; });
        const [o1, o2] = others(ax);
        if (pr.every((p) => p[o1] < 0) || pr.every((p) => p[o2] < 0)) continue;
        pr = clipPlane(pr, AXV[o1], 0);
        if (pr.length >= 3) pr = clipPlane(pr, AXV[o2], 0);
        if (pr.length < 3) continue;
        res[ax].art.push([pr, poly.rgb]);
        for (const p of pr) ext = Math.max(ext, p[o1], p[o2]);
      }
    }
    const W = Math.ceil(ext / 10 - 1e-6) * 10;
    for (let ax = 0; ax < 3; ax++) {
      const conv = (list) => list.map(([pts, rgb]) => [pts.map((p) => toXY(p, ax, W)), rgb]).filter(([q]) => Math.abs(area2(q)) > 1e-3);
      res[ax].bg = conv(res[ax].bg);
      res[ax].art = conv(res[ax].art);
      res[ax].shadow = res[ax].shadow.map(conv);
    }
    return { res, W };
  }
}

// Sticker frames (ceiling corner), SVG x right / y down, un-mirrored seen from the room:
//   right wall (x=0): X = y, Y = d          room corner at the top-left
//   left wall  (y=0): X = W - x, Y = d      room corner at the top-right
//   ceiling    (d=0): X = W - x, Y = W - y  room corner at the bottom-right
function toXY(p, ax, W) {
  if (ax === 0) return [p[1], p[2]];
  if (ax === 1) return [W - p[0], p[2]];
  return [W - p[0], W - p[1]];
}
function area2(q) {
  let a = 0;
  for (let i = 0; i < q.length; i++) { const p = q[i], r = q[(i + 1) % q.length]; a += p[0] * r[1] - r[0] * p[1]; }
  return a / 2;
}

// ---------------------------------------------------------------- solids ---
function boxFaces(lo, hi) {
  const [x0, y0, z0] = lo, [x1, y1, z1] = hi;
  return [
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]],
  ];
}
function sphereFaces(c, r, lat = 10, lon = 16) {
  const f = [];
  const at = (t, p) => [c[0] + r * Math.sin(t) * Math.cos(p), c[1] + r * Math.sin(t) * Math.sin(p), c[2] + r * Math.cos(t)];
  for (let i = 0; i < lat; i++) {
    const t0 = (Math.PI * i) / lat, t1 = (Math.PI * (i + 1)) / lat;
    for (let j = 0; j < lon; j++) {
      const p0 = (2 * Math.PI * j) / lon, p1 = (2 * Math.PI * (j + 1)) / lon;
      const q = [at(t0, p0), at(t1, p0), at(t1, p1), at(t0, p1)];
      f.push(i === 0 ? [q[0], q[1], q[2]] : i === lat - 1 ? [q[0], q[1], q[3]] : q);
    }
  }
  return f;
}
function prismFaces(p0, p1, r, sides = 8, rot = 0) {
  const [, u, v] = basis(sub(p1, p0));
  const r0 = [], r1 = [];
  for (let k = 0; k < sides; k++) {
    const a = rot + (2 * Math.PI * k) / sides;
    const off = addv(mul(u, r * Math.cos(a)), mul(v, r * Math.sin(a)));
    r0.push(addv(p0, off)); r1.push(addv(p1, off));
  }
  const f = [];
  for (let k = 0; k < sides; k++) f.push([r0[k], r0[(k + 1) % sides], r1[(k + 1) % sides], r1[k]]);
  f.push(r0.slice().reverse(), r1);
  return f;
}
function chamferedBox(lo, hi, e) {
  const LH = [lo, hi], out = [];
  for (let a = 0; a < 3; a++) {
    const [u, w] = others(a);
    for (const s of [0, 1]) {
      const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([cu, cw]) => {
        const p = [0, 0, 0]; p[a] = LH[s][a];
        p[u] = cu ? hi[u] - e : lo[u] + e; p[w] = cw ? hi[w] - e : lo[w] + e; return p;
      });
      out.push({ kind: 'face', a, s, pts });
    }
  }
  for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) {
    const c = 3 - a - b;
    for (const sa of [0, 1]) for (const sb of [0, 1]) {
      const A = LH[sa][a], B = LH[sb][b], da = sa ? -e : e, db = sb ? -e : e;
      const mk = (pa, pb, pc) => { const p = [0, 0, 0]; p[a] = pa; p[b] = pb; p[c] = pc; return p; };
      out.push({ kind: 'edge', a, b, pts: [mk(A, B + db, lo[c] + e), mk(A + da, B, lo[c] + e), mk(A + da, B, hi[c] - e), mk(A, B + db, hi[c] - e)] });
    }
  }
  for (const sx of [0, 1]) for (const sy of [0, 1]) for (const sz of [0, 1]) {
    const X = LH[sx][0], Y = LH[sy][1], Z = LH[sz][2];
    const dx = sx ? -e : e, dy = sy ? -e : e, dz = sz ? -e : e;
    out.push({ kind: 'corner', pts: [[X, Y + dy, Z + dz], [X + dx, Y, Z + dz], [X + dx, Y + dy, Z]] });
  }
  return out;
}

// 2D shape helpers (face coordinates u, w)
const rect = (u0, w0, u1, w1) => [[u0, w0], [u1, w0], [u1, w1], [u0, w1]];
const circle = (cu, cw, r, n = 28, rot = 0) => Array.from({ length: n }, (_, k) => [cu + r * Math.cos(rot + (2 * Math.PI * k) / n), cw + r * Math.sin(rot + (2 * Math.PI * k) / n)]);
const diamond = (cu, cw, ru, rw = ru) => [[cu + ru, cw], [cu, cw + rw], [cu - ru, cw], [cu, cw - rw]];
const scale2 = (poly, cu, cw, f) => poly.map(([a, b]) => [cu + (a - cu) * f, cw + (b - cw) * f]);
function starPieces(cu, cw, s) {      // 8-point star of tip width s, as convex pieces
  const a = 0.35355 * s, q = 0.14645 * s, R = 0.5 * s;
  const pcs = [[[a, q], [q, a], [-q, a], [-a, q], [-a, -q], [-q, -a], [q, -a], [a, -q]]];
  for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) pcs.push([[sx * a, sy * q], [sx * a, sy * a], [sx * q, sy * a]]);
  pcs.push([[a, q], [R, 0], [a, -q]], [[q, a], [0, R], [-q, a]], [[-a, q], [-R, 0], [-a, -q]], [[q, -a], [0, -R], [-q, -a]]);
  return pcs.map((pc) => pc.map(([x, y]) => [cu + x, cw + y]));
}

// ------------------------------------------------------------------- SVG ---
const f1 = (v) => { const r = Math.round(v * 10) / 10; return Object.is(r, -0) ? '0' : String(r); };
function pathD(pts) {
  if (area2(pts) < 0) pts = pts.slice().reverse();      // one winding, so merged sub-paths never cancel
  let s = 'M' + f1(pts[0][0]) + ' ' + f1(pts[0][1]);
  for (let i = 1; i < pts.length; i++) s += 'L' + f1(pts[i][0]) + ' ' + f1(pts[i][1]);
  return s + 'Z';
}
function paths(list, stroke = true) {
  let out = '', cur = null, d = '';
  const flush = () => { if (cur) out += stroke ? `<path fill="${cur}" stroke="${cur}" d="${d}"/>\n` : `<path d="${d}"/>\n`; };
  for (const [pts, rgb] of list) {
    const c = toHex(rgb);
    if (c !== cur) { flush(); cur = c; d = ''; }
    d += pathD(pts);
  }
  flush();
  return out;
}
function stickerInner(layer, shadowOps) {
  let s = '<g stroke-width="0.25" stroke-linejoin="round">\n' + paths(layer.bg) + '</g>\n';
  s += layer.raw.join('\n');
  layer.shadow.forEach((list, i) => {
    if (!list.length) return;
    const c = toHex(list[0][1]);
    s += `<g opacity="${shadowOps[i]}" fill="${c}" stroke="${c}" stroke-width="0.4" stroke-linejoin="round">\n` + paths(list, false) + '</g>\n';
  });
  s += '<g stroke-width="0.25" stroke-linejoin="round">\n' + paths(layer.art) + '</g>\n';
  return s;
}
const mm = (v) => String(Math.round(v * 100) / 100);
export function wrapSvg(inner, W, Wmm, title, defs = '') {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${mm(Wmm)}mm" height="${mm(Wmm)}mm" viewBox="0 0 ${W} ${W}">\n<title>${esc(title)}</title>\n`
    + (defs ? `<defs>${defs}</defs>\n` : '') + inner + '</svg>\n';
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function layoutSvg(inners, W, Wmm, defs, title, eyeMm) {
  // unfolded net in real millimetres: ceiling above the left wall, right wall beside it
  const m = Math.max(20, Wmm * 0.1), Wd = 2 * Wmm + 2 * m, Hd = 2 * Wmm + 2 * m + m * 0.5;
  const pos = { 2: [0, 0], 1: [0, Wmm], 0: [Wmm, Wmm] };
  const fs = Math.max(4, Wmm / 22);
  const font = 'font-family="Helvetica, Arial, sans-serif"';
  let s = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${mm(Wd)}mm" height="${mm(Hd)}mm" viewBox="0 0 ${mm(Wd)} ${mm(Hd)}">\n<title>${esc(title)}: print layout</title>\n`;
  if (defs) s += `<defs>${defs}</defs>\n`;
  for (const ax of [2, 1, 0]) {
    const [x, y] = pos[ax];
    s += `<svg x="${mm(x + m)}" y="${mm(y + m)}" width="${mm(Wmm)}" height="${mm(Wmm)}" viewBox="0 0 ${W} ${W}">\n${inners[ax]}</svg>\n`;
    s += `<rect x="${mm(x + m)}" y="${mm(y + m)}" width="${mm(Wmm)}" height="${mm(Wmm)}" fill="none" stroke="#e0007a" stroke-width="0.4" stroke-dasharray="3 2"/>\n`;
    s += `<text x="${mm(x + m + Wmm / 2)}" y="${mm(y + m - fs * 0.5)}" ${font} font-size="${mm(fs * 0.8)}" font-weight="700" fill="#e0007a" text-anchor="middle">${SURFACES[ax].replace('-', ' ').toUpperCase()} · ${mm(Wmm / 10)} × ${mm(Wmm / 10)} cm</text>\n`;
  }
  s += `<circle cx="${mm(Wmm + m)}" cy="${mm(Wmm + m)}" r="${mm(fs * 0.35)}" fill="#e0007a"/>\n`;
  s += `<text x="${mm(Wmm + m + fs * 0.8)}" y="${mm(Wmm + m - fs * 0.8)}" ${font} font-size="${mm(fs * 0.7)}" fill="#e0007a">room corner</text>\n`;
  s += `<text x="${mm(m)}" y="${mm(Hd - m * 0.35)}" ${font} font-size="${mm(fs * 0.5)}" fill="#555">Print at 100%. Cut on the dashed lines; the dot goes into the ceiling corner. Sweet spot: eye ${mm(eyeMm[1] / 10)} cm from the left wall, ${mm(eyeMm[0] / 10)} cm from the right wall, ${mm(eyeMm[2] / 10)} cm below the ceiling.</text>\n`;
  return s + '</svg>\n';
}

// Render a scene: returns { W, inners[ax], defs, polyCount }
function renderScene(sc) {
  const { res, W } = sc.stickers();
  const ops = sc.shadows.map(([, op]) => op);
  return { W, defs: sc.defs, inners: res.map((layer) => stickerInner(layer, ops)), count: res.reduce((n, l) => n + l.art.length, 0) };
}

// ============================================================ families ====

// ---- 1. graphic cubes: a plain cube flush in the corner, painted faces
function cubeShell(sc, tones, o = {}) {
  for (let ax = 0; ax < 3; ax++) {
    const [u, w] = others(ax);
    sc.add([P(ax, S, u, 0, w, 0), P(ax, S, u, S, w, 0), P(ax, S, u, S, w, S), P(ax, S, u, 0, w, S)], new Mat(tones[ax], o), { n: AXV[ax], cast: false });
  }
}
function faceDecal(sc, ax, poly2d, mat, plane = S) {
  const [u, w] = others(ax);
  sc.add(poly2d.map(([a, b]) => P(ax, plane, u, a, w, b)), mat, { n: AXV[ax], cast: false });
}
const GRAPHIC = {
  plain() {},
  bands(d) { for (let k = 1; k < 9; k += 2) d(rect(0, (k * S) / 9, S, ((k + 1) * S) / 9), 0); },
  checker(d) { const n = 4, t = S / n; for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) if ((i + j) % 2) d(rect(i * t, j * t, (i + 1) * t, (j + 1) * t), 0); },
  frames(d) { for (let k = 1; k <= 5; k++) { const g = (k * S) / 12; d(rect(g, g, S - g, S - g), k % 2 ? 0 : 'base'); } },
  pips(d, ax) {
    const g = [0.24, 0.5, 0.76].map((v) => v * S);
    const lay = { 0: [[0, 0], [2, 0], [0, 2], [2, 2]], 1: [[0, 0], [2, 0], [1, 1], [0, 2], [2, 2]], 2: [[0, 0], [0, 1], [0, 2], [2, 0], [2, 1], [2, 2]] }[ax];
    d(rect(S * 0.05, S * 0.05, S * 0.95, S * 0.95), 1);
    for (const [i, j] of lay) d(circle(g[i], g[j], S * 0.085, 32), ax === 1 && i === 1 ? 2 : 0);
  },
  tiles(d, ax, r) {
    d(rect(0, 0, S, S), 'grout');
    const n = 3, t = S / n, gap = S * 0.022;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d(rect(i * t + gap, j * t + gap, (i + 1) * t - gap, (j + 1) * t - gap), Math.floor(r() * 5));
  },
  diagonal(d) {
    const b = S / 7;
    for (let k = -8; k < 16; k += 2) { const q = clip2(clip2(rect(0, 0, S, S), 1, 1, k * b), -1, -1, -(k + 1) * b); if (q.length >= 3) d(q, 0); }
  },
  bauhaus(d, ax) {
    if (ax === 0) { d(rect(S * 0.08, S * 0.1, S * 0.92, S * 0.2), 3); d(circle(S * 0.55, S * 0.58, S * 0.3, 48), 0); d(rect(S * 0.12, S * 0.7, S * 0.32, S * 0.9), 2); }
    if (ax === 1) { d([[S * 0.12, S * 0.18], [S * 0.88, S * 0.18], [S * 0.5, S * 0.86]], 1); d(circle(S * 0.78, S * 0.78, S * 0.1, 36), 2); d(rect(S * 0.1, S * 0.9, S * 0.9, S * 0.95), 3); }
    if (ax === 2) { d(rect(S * 0.18, S * 0.18, S * 0.66, S * 0.66), 2); d(rect(S * 0.74, S * 0.08, S * 0.84, S * 0.92), 0); d(circle(S * 0.42, S * 0.42, S * 0.09, 32), 1); }
  },
  rings(d) { for (let k = 0; k < 10; k++) d(circle(S / 2, S / 2, S * 0.48 * (1 - k / 10), 64), k % 2 ? 'base' : 0); },
  harlequin(d) {
    const n = 4, t = S / n;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) d(diamond((i + 0.5) * t, (j + 0.5) * t, t / 2), (i + j) % 2 ? 0 : 1);
    for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) d(clipBox2(circle(i * t, j * t, S * 0.022, 20), 0, 0, S, S), 2);
  },
};
function graphicCube(v, r) {
  const sc = new Scene({ light: [0.85, 0.3, 0.55], ordered: true });
  const mo = { amb: 0.62, dif: 0.42, spec: v.gloss || 0, shin: 30 };
  cubeShell(sc, v.tones, mo);
  for (let ax = 0; ax < 3; ax++) {
    const base = new Mat(v.tones[ax], mo);
    const d = (poly, ci) => {
      if (poly.length < 3) return;
      const c = ci === 'base' ? v.tones[ax] : ci === 'grout' ? v.grout : v.colors[ci % v.colors.length];
      faceDecal(sc, ax, poly, base.tint(c));
    };
    GRAPHIC[v.pattern](d, ax, r);
  }
  return sc;
}

// ---- 2. mazes: one maze carved through the three faces, wrapping the edges
function carveMaze(n, choice) {
  const top = 2 * n, M = 2 * n + 1;
  const key = (p) => (p[0] * M + p[1]) * M + p[2];
  const cells = [];
  for (let ax = 0; ax < 3; ax++) {
    const [u, w] = others(ax);
    for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) cells.push(P(ax, top, u, 2 * a + 1, w, 2 * b + 1));
  }
  const nb = new Map(cells.map((c) => [key(c), []]));
  const link = (c1, c2, wall) => { nb.get(key(c1)).push([c2, wall]); nb.get(key(c2)).push([c1, wall]); };
  for (const c of cells) {
    const ax = c.indexOf(top);
    for (const w of others(ax)) {
      const c2 = c.slice(); c2[w] += 2;
      if (c2[w] < top) { const wall = c.slice(); wall[w] += 1; link(c, c2, wall); }
    }
  }
  for (let a1 = 0; a1 < 3; a1++) for (let a2 = a1 + 1; a2 < 3; a2++) {
    const a3 = 3 - a1 - a2;
    for (let m = 0; m < n; m++) {
      const c1 = [0, 0, 0], c2 = [0, 0, 0], e = [0, 0, 0];
      c1[a1] = top; c1[a2] = top - 1; c1[a3] = 2 * m + 1;
      c2[a2] = top; c2[a1] = top - 1; c2[a3] = 2 * m + 1;
      e[a1] = top; e[a2] = top; e[a3] = 2 * m + 1;
      link(c1, c2, e);
    }
  }
  const carved = new Set(cells.map(key));
  const start = choice(cells);
  const seen = new Set([key(start)]), stack = [start];
  while (stack.length) {
    const c = stack[stack.length - 1];
    const opts = nb.get(key(c)).filter(([c2]) => !seen.has(key(c2)));
    if (!opts.length) { stack.pop(); continue; }
    const [c2, wall] = choice(opts);
    seen.add(key(c2)); carved.add(key(wall)); stack.push(c2);
  }
  return { carved, key, M };
}
// Visit voxels back to front (ascending i+j+k is exact for an eye beyond the grid).
function* voxelOrder(M) {
  for (let s = 0; s <= 3 * (M - 1); s++)
    for (let i = Math.max(0, s - 2 * (M - 1)); i <= Math.min(M - 1, s); i++)
      for (let j = Math.max(0, s - i - (M - 1)); j <= Math.min(M - 1, s - i); j++) yield [i, j, s - i - j];
}
function voxelFaces(sc, M, solid, colourOf) {
  const c = S / M;
  for (const v of voxelOrder(M)) {
    if (!solid(v[0], v[1], v[2])) continue;
    for (let ax = 0; ax < 3; ax++) {
      const air = v.slice(); air[ax] += 1;
      if (solid(air[0], air[1], air[2])) continue;
      const [u, w] = others(ax), plane = v[ax] + 1;
      let blockers = 0;
      for (const a of [u, w]) for (const s of [-1, 1]) { const q = air.slice(); q[a] += s; blockers += solid(q[0], q[1], q[2]) ? 1 : 0; }
      const rgb = colourOf(v, ax, plane, blockers, air);
      if (!rgb) continue;
      sc.add([P(ax, plane * c, u, v[u] * c, w, v[w] * c), P(ax, plane * c, u, (v[u] + 1) * c, w, v[w] * c),
        P(ax, plane * c, u, (v[u] + 1) * c, w, (v[w] + 1) * c), P(ax, plane * c, u, v[u] * c, w, (v[w] + 1) * c)], null, { n: AXV[ax], rgb, cast: false });
    }
  }
}
function mazeCube(v, r) {
  const choice = v.py ? pyRandom(v.py) : (arr) => arr[Math.floor(r() * arr.length)];
  const { carved, key, M } = carveMaze(v.n, choice);
  const sc = new Scene({ ordered: true });
  const solid = (i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < M && j < M && k < M && !carved.has(key([i, j, k]));
  const diag = M * Math.SQRT2;
  voxelFaces(sc, M, solid, (vx, ax, plane, blockers) => {
    const [u, w] = others(ax);
    const outer = plane === M, side = vx[u] === M - 1 || vx[w] === M - 1;
    let base = col(v.tones[ax]), k = 1;
    if (outer && v.cap) base = mix(v.cap, v.tones[ax], 0.25).map((x, i) => x * [1.06, 0.8, 0.94][ax]);
    else if (!outer && !side) { if (v.floor) base = mix(v.floor, '#000000', [0, 0.25, 0.12][ax]); else k = 0.72; }
    const cen = [vx[0] + 0.5, vx[1] + 0.5, vx[2] + 0.5]; cen[ax] = plane;
    const dist = Math.hypot(cen[0] - M, cen[1] - M, cen[2] - M) / diag;
    k *= (1 - 0.05 * blockers) * (1 - 0.1 * dist);
    return clampRgb(base.map((x) => x * k));
  });
  return sc;
}

// ---- 3. stepped pyramids of bevelled toy blocks
function stepsPyramid(v, r) {
  const N = v.n, c = S / N, e = v.bevel * c;
  const sc = new Scene({ light: [0.85, 0.3, 0.55], ordered: true });
  const tones = v.tones.map(col), edge = col(v.edge);
  const filled = new Set();
  const blocks = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) if (i + j + k < N) { blocks.push([i, j, k]); filled.add(i + ',' + j + ',' + k); }
  blocks.sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  for (const [i, j, k] of blocks) {
    const lo = [i * c, j * c, k * c], hi = [(i + 1) * c, (j + 1) * c, (k + 1) * c], mid = lerp(lo, hi, 0.5);
    const gain = 1 + (r() - 0.5) * 0.08;
    const layerShift = v.layers ? (i + j + k) / Math.max(1, N - 1) : 0;
    const tone = (a) => (v.layers ? mix(tones[a], v.layers, layerShift * 0.55) : tones[a]);
    const decals = [];
    for (const f of chamferedBox(lo, hi, e)) {
      let rgb, n;
      if (f.kind === 'face') {
        if (f.s === 1) { const q = [i, j, k]; q[f.a] += 1; if (filled.has(q.join(','))) continue; decals.push(f); }
        rgb = tone(f.a); n = AXV[f.a].map((x) => (f.s ? x : -x));
      } else {
        rgb = f.kind === 'edge' ? mix(mix(tone(f.a), tone(f.b), 0.5), edge, 0.35) : edge;
        n = newell(f.pts); if (dot(n, sub(centroid(f.pts), mid)) < 0) n = mul(n, -1);
      }
      sc.add(f.pts, matte(rgb, { spec: 0.12, shin: 30 }), { n, gain, cast: false });
    }
    for (const f of decals) {
      const cen = centroid(f.pts), [u, w] = others(f.a), a = f.a;
      const put = (poly, rgb, spec = 0) => sc.add(poly.map(([x, y]) => P(a, cen[a], u, x, w, y)), matte(rgb, { spec, shin: 12 }), { n: AXV[a], gain, cast: false });
      const cu = cen[u], cw = cen[w], inl = v.inlay[a];
      if (v.motif === 'dot') put(circle(cu, cw, 0.16 * c, 24), inl);
      else if (v.motif === 'cross') { put(rect(cu - 0.24 * c, cw - 0.06 * c, cu + 0.24 * c, cw + 0.06 * c), inl); put(rect(cu - 0.06 * c, cw - 0.24 * c, cu + 0.06 * c, cw + 0.24 * c), inl); }
      else if (v.motif === 'star') { for (const pc of starPieces(cu, cw, 0.52 * c)) put(pc, inl); put(circle(cu, cw, 0.07 * c, 16), edge, 0.5); }
      else if (v.motif === 'diamond') { put(diamond(cu, cw, 0.2 * c), inl); put(diamond(cu, cw, 0.07 * c), edge, 0.5); }
    }
  }
  return sc;
}

// ---- 4. voxel blooms: organic growth out of the corner
function voxelBloom(v, r) {
  const G = v.g, want = Math.round(v.fill * G * G * G);
  const key = (i, j, k) => (i * G + j) * G + k;
  const set = new Set([key(0, 0, 0)]), list = [[0, 0, 0]];
  const dirs = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
  let guard = 0;
  while (list.length < want && guard++ < want * 400) {
    const base = list[Math.min(list.length - 1, Math.floor((1 - Math.pow(r(), v.youth)) * list.length))];
    const d = dirs[r() < 0.75 ? Math.floor(r() * 3) : 3 + Math.floor(r() * 3)];
    const q = [base[0] + d[0], base[1] + d[1], base[2] + d[2]];
    if (q.some((x) => x < 0 || x >= G) || set.has(key(...q))) continue;
    const s = (q[0] + q[1] + q[2]) / (3 * (G - 1));
    if (r() > Math.exp(-v.bias * s)) continue;
    set.add(key(...q)); list.push(q);
  }
  const solid = (i, j, k) => i >= 0 && j >= 0 && k >= 0 && i < G && j < G && k < G && set.has(key(i, j, k));
  const sc = new Scene({ ordered: true });
  voxelFaces(sc, G, solid, (vx, ax, plane, blockers) => {
    const t = Math.hypot(vx[0], vx[1], vx[2]) / (G * 1.2);
    const base = ramp(v.ramp, t);
    return scale(base, [1, 0.66, 0.84][ax] * (1 - 0.06 * blockers));
  });
  return sc;
}

// ---- 5. fractal sponges on a 3^L grid
const MASKS = {
  menger: (a, b, c) => (a === 1) + (b === 1) + (c === 1) <= 1,
  mosely: (a, b, c) => !((a !== 1 && b !== 1 && c !== 1) || (a === 1 && b === 1 && c === 1)),
  vicsek: (a, b, c) => (a === 1) + (b === 1) + (c === 1) >= 2,
  checker: (a, b, c) => (a + b + c) % 2 === 0,
  frame: (a, b, c) => (a === 1) + (b === 1) + (c === 1) === 1 || (a !== 1 && b !== 1 && c !== 1),
};
function fractal(v) {
  const M = 3 ** v.level, keep = MASKS[v.mask];
  const solid = (i, j, k) => {
    if (i < 0 || j < 0 || k < 0 || i >= M || j >= M || k >= M) return false;
    for (let l = 0; l < v.level; l++) { if (!keep(i % 3, j % 3, k % 3)) return false; i = (i / 3) | 0; j = (j / 3) | 0; k = (k / 3) | 0; }
    return true;
  };
  const sc = new Scene({ ordered: true });
  if (v.backing) for (let ax = 0; ax < 3; ax++) sc.wall(ax, v.backing);
  voxelFaces(sc, M, solid, (vx, ax, plane, blockers) => {
    const cen = [vx[0] + 0.5, vx[1] + 0.5, vx[2] + 0.5]; cen[ax] = plane;
    const t = v.radial ? Math.hypot(...cen) / (M * 1.6) : Math.min(M - cen[0], M - cen[1], M - cen[2]) / (M * 0.3);
    return scale(ramp(v.ramp, t), [1, 0.7, 0.85][ax] * (1 - 0.055 * blockers));
  });
  return sc;
}

// ---- 6. tiled cubes: zellige, azulejo and friends
const TILE = {
  star(put, u0, w0, t, i, j, pal) {
    const cu = u0 + t / 2, cw = w0 + t / 2;
    for (const pc of starPieces(cu, cw, t * 0.9)) put(pc, pal.joint);
    for (const pc of starPieces(cu, cw, t * 0.84)) put(pc, (i + j) % 2 ? pal.c2 : pal.c1);
    for (const pc of starPieces(cu, cw, t * 0.46)) put(pc, (i + j) % 2 ? pal.c4 : pal.c3);
    put(circle(cu, cw, 0.07 * t, 8, Math.PI / 8), pal.c5);
  },
  lattice(put, u0, w0, t, i, j, pal) {
    const cu = u0 + t / 2, cw = w0 + t / 2;
    put(diamond(cu, cw, t * 0.47), pal.joint);
    put(diamond(cu, cw, t * 0.43), (i + j) % 2 ? pal.c2 : pal.c1);
    put(rect(cu - t * 0.13, cw - t * 0.13, cu + t * 0.13, cw + t * 0.13), pal.c3);
    put(diamond(cu, cw, t * 0.08), pal.c5);
  },
  pinwheel(put, u0, w0, t, i, j, pal) {
    const c = [u0 + t / 2, w0 + t / 2], q = [[u0, w0], [u0 + t, w0], [u0 + t, w0 + t], [u0, w0 + t]];
    for (let k = 0; k < 4; k++) {
      const m = [(q[k][0] + q[(k + 1) % 4][0]) / 2, (q[k][1] + q[(k + 1) % 4][1]) / 2];
      put(scale2([q[k], m, c], c[0], c[1], 0.96), k % 2 ? pal.c1 : pal.c2);
      put(scale2([m, q[(k + 1) % 4], c], c[0], c[1], 0.96), k % 2 ? pal.c3 : pal.c1);
    }
  },
  rosette(put, u0, w0, t, i, j, pal) {
    const cu = u0 + t / 2, cw = w0 + t / 2;
    put(circle(cu, cw, t * 0.46, 8, Math.PI / 8), pal.joint);
    put(circle(cu, cw, t * 0.43, 8, Math.PI / 8), (i + j) % 2 ? pal.c2 : pal.c1);
    put(circle(cu, cw, t * 0.3, 8, 0), pal.c3);
    for (let k = 0; k < 8; k++) { const a = (k * Math.PI) / 4; put(diamond(cu + Math.cos(a) * t * 0.2, cw + Math.sin(a) * t * 0.2, t * 0.05), pal.c4); }
    put(circle(cu, cw, t * 0.09, 8, Math.PI / 8), pal.c5);
    for (const [du, dw] of [[0, 0], [t, 0], [0, t], [t, t]]) put(clipBox2(diamond(u0 + du, w0 + dw, t * 0.12), u0, w0, u0 + t, w0 + t), pal.c4);
  },
  chevron(put, u0, w0, t, i, j, pal) {
    for (let k = 0; k < 3; k++) {
      const y = w0 + (k * t) / 3, h = t / 3;
      put([[u0, y + h * 0.15], [u0 + t / 2, y + h * 0.55], [u0 + t / 2, y + h * 0.95], [u0, y + h * 0.55]], (k + i) % 2 ? pal.c1 : pal.c2);
      put([[u0 + t / 2, y + h * 0.55], [u0 + t, y + h * 0.15], [u0 + t, y + h * 0.55], [u0 + t / 2, y + h * 0.95]], (k + j) % 2 ? pal.c3 : pal.c1);
    }
  },
};
function tiledCube(v) {
  const pal = v.pal, ch = v.chamfer, wf = v.frame, h = v.coffer, a = S - ch;
  const sc = new Scene({ ordered: true });
  const glaze = (c) => new Mat(c, { amb: 0.6, dif: 0.45, spec: 0.28, shin: 40 });
  const gold = metal(pal.metal || '#c99a3c', { spec: 0.8, shin: 16 });
  const frameM = matte(pal.frame, { spec: 0.08 });
  const p0 = wf + h, p1 = a - wf - h, t = (p1 - p0) / v.tiles;
  const F = (ax, u_, w_, dep = 0) => { const [u, w] = others(ax); return P(ax, S - dep, u, u_, w, w_); };
  for (let ax = 0; ax < 3; ax++) {           // coffer floors and mosaic
    const put = (poly, c) => { if (poly.length >= 3) sc.add(poly.map(([x, y]) => F(ax, x, y, h)), glaze(c), { n: AXV[ax], cast: false }); };
    put(rect(p0, p0, p1, p1), pal.joint);
    for (let i = 0; i < v.tiles; i++) for (let j = 0; j < v.tiles; j++) {
      const g = 0.012 * t;
      put(rect(p0 + i * t + g, p0 + j * t + g, p0 + (i + 1) * t - g, p0 + (j + 1) * t - g), pal.ground);
    }
    for (let i = 0; i < v.tiles; i++) for (let j = 0; j < v.tiles; j++) TILE[v.pattern](put, p0 + i * t, p0 + j * t, t, i, j, pal);
    if (v.pattern === 'star' || v.pattern === 'lattice') for (let i = 0; i <= v.tiles; i++) for (let j = 0; j <= v.tiles; j++)
      put(clipBox2(diamond(p0 + i * t, p0 + j * t, 0.085 * t), p0, p0, p1, p1), pal.c4);
  }
  if (h > 0) for (let ax = 0; ax < 3; ax++) {   // coffer walls
    const [u, w] = others(ax), o0 = wf, o1 = a - wf;
    const sides = [
      [[F(ax, o0, o0), F(ax, o0, o1), F(ax, p0, p1, h), F(ax, p0, p0, h)], u, 1], [[F(ax, o1, o0), F(ax, p1, p0, h), F(ax, p1, p1, h), F(ax, o1, o1)], u, -1],
      [[F(ax, o0, o0), F(ax, p0, p0, h), F(ax, p1, p0, h), F(ax, o1, o0)], w, 1], [[F(ax, o0, o1), F(ax, o1, o1), F(ax, p1, p1, h), F(ax, p0, p1, h)], w, -1]];
    for (const [pts, axis, sg] of sides) { const n = [0, 0, 0]; n[ax] = 1; n[axis] = sg; sc.add(pts, gold, { n: norm(n), cast: false }); }
  }
  for (let ax = 0; ax < 3; ax++) {           // shell: frames, inlay, chamfers, corner
    const n = AXV[ax];
    const q = (u0, w0, u1, w1, m) => sc.add([F(ax, u0, w0), F(ax, u1, w0), F(ax, u1, w1), F(ax, u0, w1)], m, { n, cast: false });
    if (wf > 0) {
      q(0, 0, a, wf, frameM); q(0, a - wf, a, a, frameM); q(0, wf, wf, a - wf, frameM); q(a - wf, wf, a, a - wf, frameM);
      if (v.inlay) {
        const g0 = wf * 0.5 - 1.6, g1 = wf * 0.5 + 1.6;
        q(g0, g0, a - g0, g1, gold); q(g0, a - g1, a - g0, a - g0, gold); q(g0, g1, g1, a - g1, gold); q(a - g1, g1, a - g0, a - g1, gold);
        for (const [cu, cw] of [[wf / 2, wf / 2], [a - wf / 2, wf / 2], [wf / 2, a - wf / 2], [a - wf / 2, a - wf / 2]])
          sc.add(diamond(cu, cw, 5).map(([x, y]) => F(ax, x, y)), glaze(pal.c1), { n, cast: false });
      }
    }
  }
  if (ch > 0) {
    for (let a1 = 0; a1 < 3; a1++) for (let a2 = a1 + 1; a2 < 3; a2++) {
      const a3 = 3 - a1 - a2, mk = (x1, x2, x3) => { const p = [0, 0, 0]; p[a1] = x1; p[a2] = x2; p[a3] = x3; return p; };
      const n = [0, 0, 0]; n[a1] = n[a2] = 1;
      sc.add([mk(S, a, 0), mk(a, S, 0), mk(a, S, a), mk(S, a, a)], gold, { n: norm(n), cast: false });
      if (v.studs) {
        const across = [0, 0, 0]; across[a1] = 1; across[a2] = -1;
        const ac = norm(across), along = AXV[a3];
        for (let k = 0; k < v.studs; k++) {
          const m = mk(S - ch / 2, S - ch / 2, (a * (k + 0.5)) / v.studs);
          sc.add([addv(m, mul(along, 8)), addv(m, mul(ac, ch * 0.42)), addv(m, mul(along, -8)), addv(m, mul(ac, -ch * 0.42))], glaze(pal.c1), { n: norm(n), cast: false });
        }
      }
    }
    const tri = [[S, a, a], [a, S, a], [a, a, S]], n = norm([1, 1, 1]), cen = centroid(tri);
    sc.add(tri, gold, { n, cast: false });
    sc.add(tri.map((p) => lerp(cen, p, 0.62)), glaze(pal.c1), { n, cast: false });
    sc.add(tri.map((p) => lerp(cen, p, 0.3)), gold, { n, cast: false });
  }
  return sc;
}

// ---- 7. nested frames: cube outlines shrinking into the corner
function nestedFrames(v, r) {
  const sc = new Scene({ light: [0.9, 0.35, 0.6] });
  if (v.backing) for (let ax = 0; ax < 3; ax++) sc.wall(ax, v.backing);
  for (let k = 1; k <= v.n; k++) {
    const s = (S * k) / v.n, t = Math.max(3, v.thick * (0.55 + (0.45 * k) / v.n));
    const c = ramp(v.ramp, (k - 1) / Math.max(1, v.n - 1));
    const m = v.metallic ? metal(c, { amb: 0.5, dif: 0.55, spec: 0.7, shin: 18 }) : matte(c, { spec: 0.15, shin: 20 });
    for (let a = 0; a < 3; a++) {
      const [b, d] = others(a);
      for (const [vb, vd] of [[s, 0], [0, s], [s, s]]) {
        const lo = [0, 0, 0], hi = [0, 0, 0];
        lo[a] = 0; hi[a] = s;
        lo[b] = vb ? s - t : 0; hi[b] = vb ? s : t;
        lo[d] = vd ? s - t : 0; hi[d] = vd ? s : t;
        sc.box(lo, hi, m, { cast: false });
      }
    }
    if (v.balls) sc.solid(sphereFaces([s - t / 2, s - t / 2, s - t / 2], t * 1.25, 8, 12), metal(v.balls, { spec: 0.9 }), { inside: [s - t / 2, s - t / 2, s - t / 2], cast: false });
  }
  return sc;
}

// ---- 8. crystal clusters growing out of the walls
function crystals(v, r) {
  const L0 = [0.9, 0.5, 0.75];
  const sc = new Scene({ light: L0 });
  sc.shadows = [[0, 0, 0], [0.08, -0.05, 0.04], [-0.06, 0.07, -0.03]].map((j) => [addv(norm(L0), j), 0.085]);
  if (v.matrix) {
    const rr = rng(v.seed + 7);
    for (let k = 0; k < v.matrix; k++) {
      const p = [rr() * 90, rr() * 90, rr() * 90].map((x, i) => (i === k % 3 ? 0 : x));
      const sz = 18 + rr() * 26;
      sc.box(p, p.map((x) => x + sz), matte(mix(v.rock, '#000000', rr() * 0.3), { amb: 0.55, dif: 0.5 }));
    }
  }
  let made = 0, tries = 0;
  while (made < v.count && tries++ < v.count * 60) {
    const ax = Math.floor(r() * 3), [u, w] = others(ax);
    const base = P(ax, -10, u, 15 + r() * 150, w, 15 + r() * 150);
    const dir = norm(addv(addv(mul(AXV[ax], 1.0), mul(AXV[u], (r() - 0.35) * 0.9)), addv(mul(AXV[w], (r() - 0.35) * 0.9), [0.25, 0.25, 0.25])));
    const Ln = v.size * (0.45 + r() * 0.55), rad = Ln * (0.13 + r() * 0.07);
    const tip = addv(base, mul(dir, Ln + rad * 1.3));
    if (tip.some((x) => x > S - 12) || tip.some((x) => x < 8)) continue;
    made++;
    const [, e1, e2] = basis(dir), rot = r() * Math.PI;
    const ring = (p, rr) => Array.from({ length: 6 }, (_, k) => addv(p, addv(mul(e1, rr * Math.cos(rot + (k * Math.PI) / 3)), mul(e2, rr * Math.sin(rot + (k * Math.PI) / 3)))));
    const top = addv(base, mul(dir, Ln));
    const r0 = ring(base, rad * 0.85), r1 = ring(top, rad);
    const hue = v.multi ? v.multi[made % v.multi.length] : null;
    const cBase = hue ? mix(hue, '#000000', 0.15) : col(v.base), cTip = hue ? mix(hue, '#ffffff', 0.55) : col(v.tip);
    const faces = [];
    for (let k = 0; k < 6; k++) faces.push([[r0[k], r0[(k + 1) % 6], r1[(k + 1) % 6], r1[k]], 0.45]);
    for (let k = 0; k < 6; k++) faces.push([[r1[k], r1[(k + 1) % 6], tip], 0.9]);
    const centre = lerp(base, top, 0.5);
    for (const [f, tpos] of faces) {
      let n = newell(f); if (dot(n, sub(centroid(f), centre)) < 0) n = mul(n, -1);
      const sp = r();
      const baseC = mix(cBase, cTip, tpos * (0.6 + 0.4 * sp));
      const m = new Mat(baseC, { amb: 0.5, dif: 0.55, spec: 0.85, shin: 22, specRgb: [255, 255, 255] });
      sc.add(f, m, { n, gain: 0.8 + sp * 0.45 });
    }
  }
  return sc;
}

// ---- 9. orb piles: spheres stacked into the corner
function orbs(v, r) {
  const N = v.n, rad = S / (2 * N);
  const L0 = [0.85, 0.45, 0.7];
  const sc = new Scene({ light: L0, ordered: true });
  sc.shadows = [[0, 0, 0], [0.09, -0.06, 0.05], [-0.07, 0.08, -0.04]].map((j) => [addv(norm(L0), j), 0.09]);
  const balls = [];
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) for (let k = 0; k < N; k++) if (i + j + k < N) balls.push([i, j, k]);
  balls.sort((a, b) => len(sub(sc.eye, a.map((x) => (2 * x + 1) * rad))) > len(sub(sc.eye, b.map((x) => (2 * x + 1) * rad))) ? -1 : 1);
  const up = [0, 0, -1], seed0 = Math.floor(r() * 1e9);
  for (const b of balls) {
    const c = b.map((x) => (2 * x + 1) * rad), rr = rad * 0.97;
    const t = (b[0] + b[1] + b[2]) / Math.max(1, N - 1);
    const rb = rng(seed0 + b[0] * 7919 + b[1] * 104729 + b[2] * 1299709);   // per ball: draw order can't reshuffle colours
    const base = v.colors ? col(v.colors[Math.floor(rb() * v.colors.length)]) : ramp(v.ramp, t);
    for (const sl of [0, 1, 2]) {            // shadow silhouettes, one per light
      const L = norm(sc.shadows[sl][0]); const [, e1, e2] = basis(L);
      const disc = Array.from({ length: 20 }, (_, k) => addv(c, addv(mul(e1, rr * Math.cos((k * Math.PI) / 10)), mul(e2, rr * Math.sin((k * Math.PI) / 10)))));
      sc.casters.push([disc, L]);
    }
    const lat = Math.max(7, Math.min(12, Math.round(rad / 6))), lon = lat + 4;
    for (const f of sphereFaces(c, rr, lat, lon)) {
      let n = norm(sub(centroid(f), c));
      let rgb;
      if (v.finish === 'chrome' || v.finish === 'disco') {
        const V = norm(sub(sc.eye, centroid(f)));
        const R = sub(mul(n, 2 * dot(n, V)), V);
        const sky = dot(R, up);
        let k = sky > 0.08 ? 0.75 + 0.5 * sky : sky > -0.08 ? 0.25 : 0.42 - 0.3 * sky;
        if (v.finish === 'disco') k *= 0.55 + rb() * 0.9;
        rgb = clampRgb(base.map((x) => x * k + (sky > 0.08 ? 60 * sky : 0)));
        const h = norm(addv(sc.light, V));
        const s = Math.pow(Math.max(0, dot(n, h)), 40) * 255;
        rgb = clampRgb(rgb.map((x) => x + s));
        sc.add(f, null, { n, rgb, cast: false });
      } else {
        const m = new Mat(base, { amb: 0.5, dif: 0.55, spec: v.finish === 'gloss' ? 0.75 : 0.35, shin: v.finish === 'gloss' ? 40 : 18, specRgb: v.sheen || [255, 255, 255] });
        sc.add(f, m, { n, cast: false });
      }
    }
  }
  return sc;
}

// ---- 10. reliquaries: open metal cages, velvet lining, a cut gem
function damask(p) {
  return `<pattern id="damask" width="60" height="75" patternUnits="userSpaceOnUse">
<rect width="60" height="75" fill="${p.velvet}"/>
<path d="M30 4C40 14 52 22 52 37.5C52 53 40 61 30 71C20 61 8 53 8 37.5C8 22 20 14 30 4Z" fill="none" stroke="${p.motif}" stroke-width="1.6"/>
<path d="M30 17C37 26 37 40 30 54C23 40 23 26 30 17Z" fill="${p.motif}"/>
<path d="M30 44C37 38 45 40 47 47C40 50 35 49 30 44ZM30 44C23 38 15 40 13 47C20 50 25 49 30 44Z" fill="${p.motif}"/>
<path d="M30 26C33 22 38 22 40 25C36 27 33 27 30 26ZM30 26C27 22 22 22 20 25C24 27 27 27 30 26Z" fill="${p.motif2}"/>
<circle cx="30" cy="4" r="1.7" fill="${p.dots}"/><circle cx="30" cy="71" r="1.7" fill="${p.dots}"/><circle cx="30" cy="58" r="1.2" fill="${p.dots}"/>
<circle cx="0" cy="37.5" r="2.4" fill="${p.dots}"/><circle cx="60" cy="37.5" r="2.4" fill="${p.dots}"/>
</pattern>`;
}
function brilliant(c, axis, R) {
  const [a, u, v] = basis(axis);
  const pt = (rad, ang, h) => addv(c, addv(mul(a, h), addv(mul(u, rad * Math.cos(ang)), mul(v, rad * Math.sin(ang)))));
  const T = Array.from({ length: 8 }, (_, k) => pt(0.56 * R, (k * Math.PI) / 4, 0.17 * R));
  const G = Array.from({ length: 16 }, (_, m) => pt(R, (m * Math.PI) / 8, 0));
  const culet = addv(c, mul(a, -0.45 * R));
  const f = [T.slice()];
  for (let k = 0; k < 8; k++) {
    const k1 = (k + 1) % 8;
    f.push([T[k], G[2 * k], G[2 * k + 1]], [T[k], G[2 * k + 1], T[k1]], [T[k1], G[2 * k + 1], G[(2 * k + 2) % 16]]);
  }
  for (let m = 0; m < 16; m++) f.push([G[m], culet, G[(m + 1) % 16]]);
  return f;
}
function reliquary(v, r) {
  const L0 = [1, 0.42, 0.62];
  const sc = new Scene({ light: L0 });
  sc.shadows = [[0, 0, 0], [0.07, -0.05, 0.03], [-0.05, 0.06, -0.04], [0.03, 0.05, 0.07]].map((j) => [addv(norm(L0), j), 0.11]);
  sc.shadowRgb = col(v.lining.shadow);
  sc.defs = damask(v.lining);
  for (let ax = 0; ax < 3; ax++) { sc.wall(ax, v.lining.velvet); sc.raw[ax].push(`<rect width="${S}" height="${S}" fill="url(#damask)"/>`); }
  const gold = metal(v.metal), dark = metal(mix(v.metal, '#000000', 0.32), { spec: 0.4 });
  const pearl = new Mat(v.pearl || '#f1e8de', { amb: 0.55, dif: 0.5, spec: 0.7, shin: 28, specRgb: [255, 255, 255] });
  const b = v.beam, nb = v.node, rr = v.rod;
  const corners = [[S, 0, 0], [0, S, 0], [0, 0, S], [0, S, S], [S, 0, S], [S, S, 0], [0, 0, 0]];
  const span = (x, sz) => (x === 0 ? [0, sz] : [S - sz, S]);
  for (const cp of corners) {
    const lo = cp.map((x) => span(x, nb)[0]), hi = cp.map((x) => span(x, nb)[1]);
    sc.box(lo, hi, gold);
    const mid = lerp(lo, hi, 0.5);
    for (let ax = 0; ax < 3; ax++) {
      const [u, w] = others(ax);
      const dia = diamond(mid[u], mid[w], nb * 0.3).map(([x, y]) => P(ax, hi[ax], u, x, w, y));
      sc.add(dia, dark, { n: AXV[ax], layer: 1, cast: false });
      sc.add(dia.map((p) => lerp(P(ax, hi[ax], u, mid[u], w, mid[w]), p, 0.45)), gold, { n: AXV[ax], layer: 2, cast: false });
    }
  }
  const cset = new Set(corners.map((p) => p.join(',')));
  for (const p of corners) for (let ax = 0; ax < 3; ax++) {
    if (p[ax] !== 0) continue;
    const q = p.slice(); q[ax] = S;
    if (!cset.has(q.join(','))) continue;
    const lo = [0, 0, 0], hi = [0, 0, 0];
    for (let t = 0; t < 3; t++) { if (t === ax) { lo[t] = nb; hi[t] = S - nb; } else { [lo[t], hi[t]] = span(p[t], b); } }
    sc.box(lo, hi, gold);
    for (let t = 0; t < 3; t++) {
      if (t === ax) continue;
      const o = 3 - ax - t, mo = (lo[o] + hi[o]) / 2, g = 2.2;
      const mk = (va, vo) => { const pp = [0, 0, 0]; pp[t] = hi[t]; pp[ax] = va; pp[o] = vo; return pp; };
      sc.add([mk(lo[ax] + 6, mo - g), mk(hi[ax] - 6, mo - g), mk(hi[ax] - 6, mo + g), mk(lo[ax] + 6, mo + g)], dark, { n: AXV[t], layer: 1, cast: false });
      if (v.wallPearls && hi[t] < S - 1) for (let f = 0.2; f < 0.85; f += 0.16) {
        const pc = lerp(lo, hi, 0.5); pc[ax] = lo[ax] + (hi[ax] - lo[ax]) * f; pc[t] = hi[t] + 4;
        sc.solid(sphereFaces(pc, 5.5, 6, 10), pearl, { inside: pc });
      }
    }
  }
  const front = [S - rr, S - rr, S - rr];
  for (let ax = 0; ax < 3; ax++) {
    const start = front.slice(); start[ax] = nb;
    sc.solid(prismFaces(start, front, rr, 8, Math.PI / 8), gold);
    const fr = v.pearls === 4 ? [0.38, 0.52, 0.66, 0.8] : v.pearls === 3 ? [0.42, 0.58, 0.74] : v.pearls === 2 ? [0.5, 0.7] : v.pearls === 1 ? [0.6] : [];
    for (const f of fr) { const pc = lerp(front, start, f); sc.solid(sphereFaces(pc, 9.5, 8, 12), pearl, { inside: pc }); }
    if (v.beads) for (const f of [0.34, 0.5, 0.66, 0.82, 0.92]) { const pc = lerp(front, start, f); sc.solid(sphereFaces(pc, 7.8, 6, 10), gold, { inside: pc }); }
  }
  sc.solid(sphereFaces(front, v.finial, 10, 16), gold, { inside: front });
  const gc = [S / 2, S / 2, S / 2];
  if (v.inner) {                             // a second, finer cage around the gem
    const s0 = S / 2 - v.gemR * 1.25, s1 = S / 2 + v.gemR * 1.25, t = 5;
    const inner = metal(v.inner);
    for (let a = 0; a < 3; a++) {
      const [b2, d2] = others(a);
      for (const vb of [s0, s1]) for (const vd of [s0, s1]) {
        const lo = [0, 0, 0], hi = [0, 0, 0];
        lo[a] = s0; hi[a] = s1; lo[b2] = vb - t / 2; hi[b2] = vb + t / 2; lo[d2] = vd - t / 2; hi[d2] = vd + t / 2;
        sc.box(lo, hi, inner);
      }
    }
  }
  const axis = norm(sub(sc.eye, gc));
  const gem = col(v.gem);
  brilliant(gc, axis, v.gemR).forEach((f, idx) => {
    let n = norm(cross(sub(f[1], f[0]), sub(f[2], f[0]))); if (dot(n, sub(centroid(f), gc)) < 0) n = mul(n, -1);
    let sp = r(); if (idx === 0) sp = 0.55;
    let rgb = gem.map((x) => x * (0.32 + 0.95 * Math.pow(sp, 1.6)));
    if (sp > 0.86) rgb = mix(rgb, v.glint || [255, 240, 245], (sp - 0.86) * 4.5);
    const hv = norm(addv(sc.light, norm(sub(sc.eye, centroid(f)))));
    const s = Math.pow(Math.max(0, dot(n, hv)), 40) * 255;
    sc.add(f, null, { n, rgb: clampRgb(rgb.map((x) => x + s)) });
  });
  return sc;
}

// ============================================================= catalog ====
const VELVETS = {
  crimson: { velvet: '#4d0d1c', motif: '#6e1629', motif2: '#7d1d31', dots: '#b68d3a', shadow: '#12020a' },
  sapphire: { velvet: '#0f1d4a', motif: '#1c2f6b', motif2: '#27408a', dots: '#b9c3d6', shadow: '#03061a' },
  emerald: { velvet: '#0d3a2a', motif: '#14513b', motif2: '#1d6449', dots: '#c9a043', shadow: '#02140d' },
  plum: { velvet: '#3a1240', motif: '#521a5a', motif2: '#63236c', dots: '#c8b6d8', shadow: '#12041a' },
  midnight: { velvet: '#121218', motif: '#22222e', motif2: '#2c2c3a', dots: '#9a8a5a', shadow: '#000000' },
  rose: { velvet: '#5a2236', motif: '#77314a', motif2: '#8a3c58', dots: '#e8c4a8', shadow: '#1c0810' },
  teal: { velvet: '#0c3640', motif: '#134a57', motif2: '#1b5b6a', dots: '#d4b06a', shadow: '#021216' },
  ochre: { velvet: '#4a2c0a', motif: '#66400f', motif2: '#7a4e14', dots: '#e6cf8f', shadow: '#160c02' },
};
const RAMPS = {
  sandstone: ['#eee3cb', '#e2b77c', '#c76a35', '#7d2223', '#3a0c14'],
  bone: ['#f2eee6', '#d8cfbf', '#a99a83', '#5c5146'],
  mint: ['#e7f6ee', '#9fdcc0', '#3fa88a', '#1b5e57'],
  ice: ['#f4fbff', '#c4e3f2', '#7fb6d6', '#2f5f8a'],
  gold: ['#fff1c2', '#e8bd5a', '#a8741f', '#3d2608'],
  lilac: ['#f6efff', '#d6c2f0', '#9a7fcf', '#4a2f7a'],
  obsidian: ['#3a3a40', '#22222a', '#5a1a10', '#ff7a1a', '#ffe08a'],
  copper: ['#f6d3b0', '#d98c5a', '#8a4a2a', '#2f5b55', '#1a3a38'],
  moss: ['#e9f0c8', '#a9c46a', '#5b8a3a', '#2a4a22'],
  reef: ['#fff1e0', '#ffb18a', '#ff6f7a', '#a83a7a', '#3a2a6a'],
  autumn: ['#fff0c0', '#f2b13a', '#d9622a', '#8a2a1a', '#3a1210'],
  lava: ['#fff2a0', '#ffb01a', '#e8401a', '#6a0f1a', '#1a0a0a'],
  glacier: ['#ffffff', '#d4f0fa', '#8acbe6', '#3a8ab8', '#1a3a6a'],
  candy: ['#fff0f6', '#ffb3d1', '#c78bff', '#6ac7ff', '#5ae0b0'],
  toxic: ['#f6ffc0', '#c8ff3a', '#3adf7a', '#1a8a6a', '#0a2a3a'],
  sunset: ['#ffe9a8', '#ffb067', '#ff6f6f', '#b24a8a', '#3a2a6a'],
  aurora: ['#e0fff4', '#7ef0c8', '#3ab8d8', '#6a5ad8', '#2a1a5a'],
  prism: ['#ff5a5a', '#ffb43a', '#f6e64a', '#4ad87a', '#3aa8ff', '#8a5aff'],
  rainbow: ['#e8413a', '#f29a2e', '#f2d23a', '#4cb85c', '#3a8ae8', '#7a4ad8'],
  neon: ['#ff3ab8', '#b43aff', '#3a6aff', '#3affd8'],
  brass: ['#5a3a12', '#a8741f', '#e8bd5a', '#fff1c2'],
  charcoal: ['#2a2a30', '#5a5a64', '#9a9aa4'],
  verdigris: ['#8a4a2a', '#c87a4a', '#5aa898', '#2f6b65'],
  pastel: ['#ffd6e0', '#ffe9b8', '#d4f5c8', '#c8e6ff', '#e0d0ff'],
  jaw: ['#ff4a6a', '#ffb43a', '#ffe94a', '#5ae07a', '#4ab0ff', '#b46aff'],
};
const TILEPALS = {
  fez: { joint: '#3a3631', ground: '#efe6d3', c1: '#1f4fa3', c2: '#17775a', c3: '#efe6d3', c4: '#e2a730', c5: '#b8492c', frame: '#b4532e', metal: '#c99a3c' },
  delft: { joint: '#2a3550', ground: '#f4f4f0', c1: '#2a4a9a', c2: '#f4f4f0', c3: '#6a8ad0', c4: '#2a4a9a', c5: '#c8d4f0', frame: '#2a4a9a', metal: '#c8ccd4' },
  azulejo: { joint: '#2a3550', ground: '#f6f1e2', c1: '#2457b8', c2: '#f2c230', c3: '#f6f1e2', c4: '#2457b8', c5: '#f2c230', frame: '#f6f1e2', metal: '#c99a3c' },
  sevilla: { joint: '#1a1a18', ground: '#f4ead2', c1: '#f0b828', c2: '#2a7a4a', c3: '#1a1a18', c4: '#f0b828', c5: '#c43a2a', frame: '#2a7a4a', metal: '#c99a3c' },
  celadon: { joint: '#4a5a52', ground: '#eef2ea', c1: '#8ab8a0', c2: '#c8dccc', c3: '#eef2ea', c4: '#5a8a74', c5: '#d8b46a', frame: '#7aa08c', metal: '#c8b47a' },
  iznik: { joint: '#2a3a4a', ground: '#f8f4ea', c1: '#1aa0b4', c2: '#2a4aa8', c3: '#f8f4ea', c4: '#d8402a', c5: '#2a4aa8', frame: '#1a7a8a', metal: '#c99a3c' },
  majorelle: { joint: '#1a2a6a', ground: '#f6e9c0', c1: '#3a4ad8', c2: '#f2c230', c3: '#f6e9c0', c4: '#3a4ad8', c5: '#2a9a6a', frame: '#3a4ad8', metal: '#c99a3c' },
  rose: { joint: '#5a3a3a', ground: '#fbf0ea', c1: '#e88aa0', c2: '#8ab894', c3: '#fbf0ea', c4: '#c8a050', c5: '#b84a6a', frame: '#c87a8a', metal: '#d8b48a' },
  obsidian: { joint: '#c99a3c', ground: '#1a1a1e', c1: '#2a2a32', c2: '#f2ecd8', c3: '#c99a3c', c4: '#c99a3c', c5: '#b8302a', frame: '#141418', metal: '#c99a3c' },
  imperial: { joint: '#2a1a12', ground: '#f4e8cc', c1: '#1a3a9a', c2: '#a8182a', c3: '#f4e8cc', c4: '#d8a830', c5: '#1a7a5a', frame: '#7a1a22', metal: '#d8a830' },
};

// Each family: base ornament, step per variant, builder, and its ten variants (or nine plus the original maze).
const FAMILIES = [
  { id: 'cubes', label: 'Painted cubes', base: 0, step: 0.42, build: graphicCube, print: 'square', variants: [
    { name: 'Chalk Cube', blurb: 'A plain three-tone cube. The simplest set: pure shading, no pattern.', pattern: 'plain', tones: ['#f3f1ec', '#a9a7a2', '#cfcdc8'], colors: ['#000'] },
    { name: 'Ticking Stripe', blurb: 'Mattress-ticking stripes in navy on cream.', pattern: 'bands', tones: ['#f4efe2', '#bdb5a2', '#ddd5c2'], colors: ['#24345a'] },
    { name: 'Checkmate', blurb: 'A 4 × 4 checkerboard on every face.', pattern: 'checker', tones: ['#f4f2ee', '#b2b0ac', '#d6d4d0'], colors: ['#22201e'] },
    { name: 'Nesting Squares', blurb: 'Concentric squares stepping in on each face, like a Josef Albers study.', pattern: 'frames', tones: ['#f2c14e', '#c8541a', '#e8874a'], colors: ['#7a2e14'] },
    { name: 'Dice Corner', blurb: 'A giant die showing four, five and six.', pattern: 'pips', tones: ['#f6f4ef', '#b9b6b0', '#dcd9d3'], colors: ['#1e1d1b', '#f6f4ef', '#c42a2a'] },
    { name: 'Mosaic Cube', blurb: 'Nine glazed tiles per face in terracotta, sage, mustard and teal, set in cream grout.', pattern: 'tiles', tones: ['#efe7d6', '#efe7d6', '#efe7d6'], grout: '#e6dcc8', colors: ['#c4633a', '#7e8a78', '#d9a441', '#2f5a6a', '#b4532e'], gloss: 0.25 },
    { name: 'Hazard Stripe', blurb: 'Diagonal warning stripes in black and yellow.', pattern: 'diagonal', tones: ['#f4c430', '#b88f1a', '#dcae26'], colors: ['#1a1a18'] },
    { name: 'Bauhaus Block', blurb: 'Circle, triangle and square in primary colours: one per face.', pattern: 'bauhaus', tones: ['#f2ede0', '#b5afa2', '#d8d2c4'], colors: ['#d8342a', '#f2c230', '#2456a8', '#1c1b19'] },
    { name: 'Op-Art Target', blurb: 'Ten concentric rings per face, black on white.', pattern: 'rings', tones: ['#f6f6f4', '#b6b6b4', '#dadad8'], colors: ['#141414'] },
    { name: 'Harlequin', blurb: 'Diamond harlequin check in crimson and teal, studded with gold.', pattern: 'harlequin', tones: ['#1f1a1c', '#1f1a1c', '#1f1a1c'], colors: ['#b0213a', '#1a6a6a', '#d8a830'], gloss: 0.3 },
  ] },
  { id: 'mazes', label: 'Mazes', base: 1.1, step: 0.42, build: mazeCube, print: 'square', variants: [
    { original: true, name: 'Maze Cube', blurb: 'The original: a grey cube with one maze carved into its three faces, wrapping over the edges.', n: 7, py: 2025, tones: ['#efeeea', '#8e8d88', '#c2c1bc'] },
    { name: 'Sandstone Maze', blurb: 'A chunky 4 × 4 maze in warm sandstone.', n: 4, tones: ['#f2dcb4', '#a8865a', '#d2b58a'] },
    { name: 'Hedge Maze', blurb: 'Box-hedge walls over gravel paths.', n: 5, tones: ['#5f9a4a', '#2f5a2a', '#477a38'], floor: '#cdbb92' },
    { name: 'Basalt Labyrinth', blurb: 'Dark volcanic stone, 6 × 6 cells per face.', n: 6, tones: ['#6a6a70', '#2e2e34', '#4a4a52'] },
    { name: 'Ice Maze', blurb: 'Frosted white walls with blue shadows in the channels.', n: 8, tones: ['#f6fbff', '#9ec4dc', '#cfe4f2'], floor: '#7fa6c8' },
    { name: 'Coral Maze', blurb: 'Coral pink walls, 9 × 9 cells per face.', n: 9, tones: ['#ffc4b0', '#c8705a', '#e89a84'] },
    { name: 'Ink Maze', blurb: 'Black walls over white paper channels: a drawn maze, inverted.', n: 10, tones: ['#2a2a2e', '#121214', '#1e1e22'], floor: '#f2f0ea' },
    { name: 'Canal Maze', blurb: 'Limestone walls with water running through every channel.', n: 11, tones: ['#ece6d6', '#a89e88', '#cbc3ae'], floor: '#2f7fa8' },
    { name: 'Gilded Maze', blurb: 'Gold-capped walls over ebony floors, 12 × 12 cells per face.', n: 12, tones: ['#4a3a2a', '#2a1e14', '#3a2c1e'], cap: '#e0b04a', floor: '#1a1410' },
    { name: 'Neon Maze', blurb: 'A 13 × 13 maze on black, its channels glowing cyan.', n: 13, tones: ['#2a2a3a', '#14141e', '#1e1e2c'], cap: '#3a3a52', floor: '#28e0f0' },
  ] },
  { id: 'steps', label: 'Stepped blocks', base: 1.5, step: 0.4, build: stepsPyramid, print: 'contour', variants: [
    { name: 'Three Steps', blurb: 'Six bevelled blocks: the smallest stepped pyramid.', n: 3, bevel: 0.1, motif: 'none', tones: ['#e8efe2', '#6a8a6a', '#a8c09a'], edge: '#d8c89a', inlay: ['#000', '#000', '#000'] },
    { name: 'Toy Blocks', blurb: 'Primary-coloured toy blocks with a painted dot on every face.', n: 4, bevel: 0.12, motif: 'dot', tones: ['#f2d23a', '#2456a8', '#d8342a'], edge: '#f6f1e2', inlay: ['#d8342a', '#f2d23a', '#2456a8'] },
    { name: 'Denim Steps', blurb: 'Indigo and chambray blocks with stitched diamonds.', n: 5, bevel: 0.12, motif: 'diamond', tones: ['#c8d6ea', '#22345a', '#5a78a8'], edge: '#e0c48a', inlay: ['#22345a', '#c8d6ea', '#e0c48a'] },
    { name: 'Tumbling Blocks', blurb: 'The quilt classic: cream, indigo and saffron blocks with a diamond inlay.', n: 6, bevel: 0.12, motif: 'diamond', tones: ['#f2e6c9', '#2d4373', '#dc9a2c'], edge: '#c99a3c', inlay: ['#c4553a', '#efe2c4', '#2d4373'] },
    { name: 'Liberty Quilt', blurb: 'Red, white and navy blocks, each with a stitched cross.', n: 6, bevel: 0.12, motif: 'cross', tones: ['#f4efe4', '#1e2a4a', '#b8282e'], edge: '#d8c89a', inlay: ['#b8282e', '#f4efe4', '#f4efe4'] },
    { name: 'Terrazzo Steps', blurb: 'Seven tiers of speckled stone blocks with star inlays.', n: 7, bevel: 0.1, motif: 'star', tones: ['#efe8de', '#8a7f74', '#c4b8aa'], edge: '#b8a68a', inlay: ['#c4553a', '#2f6b65', '#e0b04a'] },
    { name: 'Pastel Ziggurat', blurb: 'Seven tiers fading from mint at the walls to pink at the tip.', n: 7, bevel: 0.14, motif: 'diamond', tones: ['#d4f5e2', '#8ac4b0', '#b4e4d0'], layers: '#ffc8dc', edge: '#ffffff', inlay: ['#ff8ab0', '#ffffff', '#8ac4b0'] },
    { name: 'Brick Ziggurat', blurb: 'Eight tiers of terracotta and brick, dotted in cream.', n: 8, bevel: 0.1, motif: 'dot', tones: ['#e8a07a', '#8a3a24', '#c46a46'], edge: '#e8d4b0', inlay: ['#f4e8d0', '#f4e8d0', '#f4e8d0'] },
    { name: 'Midnight Ziggurat', blurb: 'Eight tiers of navy and slate blocks with gold stars.', n: 8, bevel: 0.12, motif: 'star', tones: ['#5a6a8a', '#141c30', '#2e3a5a'], edge: '#d8a830', inlay: ['#e0b04a', '#e0b04a', '#e0b04a'] },
    { name: 'Grand Ziggurat', blurb: 'Nine tiers, 165 blocks: jewel tones, gilded edges and star inlays.', n: 9, bevel: 0.13, motif: 'star', tones: ['#f2e0c0', '#1a3a6a', '#8a1a3a'], layers: '#1a6a5a', edge: '#e0b04a', inlay: ['#8a1a3a', '#e0b04a', '#e0b04a'] },
  ] },
  { id: 'blooms', label: 'Voxel blooms', base: 2.0, step: 0.4, build: voxelBloom, print: 'contour', variants: [
    { name: 'Moss Bloom', blurb: 'A small clump of moss-green voxels creeping out of the corner.', g: 7, fill: 0.16, bias: 2.2, youth: 1.2, ramp: RAMPS.moss },
    { name: 'Glacier Bloom', blurb: 'Ice crystallising out of the corner, white at the walls, deep blue at the edges.', g: 8, fill: 0.15, bias: 2.0, youth: 1.4, ramp: RAMPS.glacier },
    { name: 'Autumn Bloom', blurb: 'A pile of amber and rust voxels like fallen leaves.', g: 9, fill: 0.14, bias: 2.0, youth: 1.5, ramp: RAMPS.autumn },
    { name: 'Coral Reef', blurb: 'Branching coral in peach, pink and violet.', g: 10, fill: 0.12, bias: 1.6, youth: 2.2, ramp: RAMPS.reef },
    { name: 'Candy Bloom', blurb: 'Pastel candy voxels that drift from pink to mint.', g: 10, fill: 0.14, bias: 1.8, youth: 1.6, ramp: RAMPS.candy },
    { name: 'Lava Bloom', blurb: 'Molten yellow at the corner cooling to black at the tips.', g: 11, fill: 0.12, bias: 1.8, youth: 2.0, ramp: RAMPS.lava },
    { name: 'Toxic Bloom', blurb: 'An acid-green growth, 11 voxels deep.', g: 11, fill: 0.13, bias: 1.5, youth: 2.6, ramp: RAMPS.toxic },
    { name: 'Sunset Bloom', blurb: 'Gold through coral to dusk purple, 12 voxels deep.', g: 12, fill: 0.12, bias: 1.6, youth: 2.2, ramp: RAMPS.sunset },
    { name: 'Aurora Bloom', blurb: 'Green, teal and violet streamers branching into the room.', g: 13, fill: 0.1, bias: 1.4, youth: 3.0, ramp: RAMPS.aurora },
    { name: 'Prism Bloom', blurb: 'A 14-voxel rainbow bloom: every hue from the corner outwards.', g: 14, fill: 0.1, bias: 1.3, youth: 3.2, ramp: RAMPS.prism },
  ] },
  { id: 'fractals', label: 'Fractals', base: 2.5, step: 0.42, build: fractal, print: 'square', variants: [
    { name: 'Sponge Seed', blurb: 'A level-2 Menger sponge in bone: 400 cubes.', mask: 'menger', level: 2, ramp: RAMPS.bone, backing: '#2a2620' },
    { name: 'Plus Fractal', blurb: 'A level-2 Vicsek cross: plus signs made of plus signs.', mask: 'vicsek', level: 2, ramp: RAMPS.mint, radial: true, print: 'contour' },
    { name: 'Chequer Lattice', blurb: 'A 3D checkerboard fractal at level 2.', mask: 'checker', level: 2, ramp: RAMPS.charcoal.slice().reverse(), radial: true, print: 'contour' },
    { name: 'Cage Fractal', blurb: 'Only the edges survive at every level: a cube of cube frames.', mask: 'frame', level: 2, ramp: RAMPS.copper, backing: '#1a1410' },
    { name: 'Menger Sponge', blurb: 'A level-3 sponge: 8,000 cubes, with tunnels that deepen from sandstone to oxblood.', mask: 'menger', level: 3, ramp: RAMPS.sandstone, backing: '#2a0910' },
    { name: 'Vicsek Cross', blurb: 'A level-3 Vicsek fractal in gold, reaching for all three walls.', mask: 'vicsek', level: 3, ramp: RAMPS.gold, radial: true, print: 'contour' },
    { name: 'Mosely Snowflake', blurb: 'The level-3 Mosely snowflake: a sponge with its corners removed, in lilac.', mask: 'mosely', level: 3, ramp: RAMPS.lilac, print: 'contour' },
    { name: 'Fractal Chequer', blurb: 'The checkerboard rule at level 3: 2,744 cubes touching only at their edges.', mask: 'checker', level: 3, ramp: RAMPS.ice, radial: true, print: 'contour' },
    { name: 'Obsidian Sponge', blurb: 'A black glass sponge with a molten core glowing in its tunnels.', mask: 'menger', level: 3, ramp: RAMPS.obsidian, backing: '#ffcf6a' },
    { name: 'Gilded Sponge', blurb: 'A level-3 sponge cast in gold, darkening to bronze in the deep tunnels.', mask: 'menger', level: 3, ramp: RAMPS.gold, backing: '#120a02' },
  ] },
  { id: 'orbs', label: 'Orb piles', base: 2.7, step: 0.4, build: orbs, print: 'contour', variants: [
    { name: 'Pearl Quartet', blurb: 'Four big pearls stacked into the corner.', n: 2, ramp: ['#f4ece4', '#e8dcd2'], finish: 'gloss', sheen: [255, 230, 240] },
    { name: 'Gumball Corner', blurb: 'Ten gumballs in every flavour.', n: 3, colors: ['#e8413a', '#f29a2e', '#f2d23a', '#4cb85c', '#3a8ae8', '#b45ad8', '#f6f4ef'], finish: 'gloss' },
    { name: 'Marble Stack', blurb: 'Glossy marbles fading from cobalt at the walls to white at the tip.', n: 3, ramp: ['#1a3a8a', '#6a9ae0', '#f4f8ff'], finish: 'gloss' },
    { name: 'Cannonballs', blurb: 'A stack of twenty iron cannonballs.', n: 4, ramp: ['#3a3a40', '#2a2a30'], finish: 'matte', sheen: [200, 210, 230] },
    { name: 'Bubblegum', blurb: 'Twenty pastel bubblegum balls.', n: 4, colors: RAMPS.pastel, finish: 'gloss' },
    { name: 'Chrome Pile', blurb: 'Thirty-five mirror balls reflecting a sky above and a floor below.', n: 5, ramp: ['#d8dce4', '#c8ccd4'], finish: 'chrome' },
    { name: 'Gilded Beads', blurb: 'Gold beads from deep bronze at the walls to pale gold at the tip.', n: 5, ramp: ['#8a5a1a', '#e8bd5a', '#fff1c2'], finish: 'gloss', sheen: [255, 236, 190] },
    { name: 'Jawbreakers', blurb: 'Fifty-six glossy jawbreakers in rainbow layers.', n: 6, ramp: RAMPS.jaw, finish: 'gloss' },
    { name: 'Planetarium', blurb: 'Fifty-six tiny worlds in ochre, teal, rust and ice.', n: 6, colors: ['#d8a35a', '#2f8a8a', '#b4532e', '#cfe4f2', '#6a5a9a', '#e8d4b0'], finish: 'matte' },
    { name: 'Disco Pyramid', blurb: 'Eighty-four mirror-tiled disco balls: every facet catches a different light.', n: 7, ramp: ['#e8ecf4', '#d0d6e2'], finish: 'disco' },
  ] },
  { id: 'frames', label: 'Nested frames', base: 2.9, step: 0.42, build: nestedFrames, print: 'contour', variants: [
    { name: 'Three Frames', blurb: 'Three charcoal cube outlines, one inside the next.', n: 3, thick: 16, ramp: RAMPS.charcoal },
    { name: 'Brass Frames', blurb: 'Four brass frames, polished.', n: 4, thick: 14, ramp: RAMPS.brass, metallic: true },
    { name: 'Spectrum Frames', blurb: 'Five frames, red to violet.', n: 5, thick: 13, ramp: RAMPS.rainbow },
    { name: 'Night Corridor', blurb: 'Five pale frames receding into a dark corner.', n: 5, thick: 12, ramp: ['#f4f2ee', '#8a8aa4'], backing: '#14141c', print: 'square' },
    { name: 'Neon Tunnel', blurb: 'Six neon frames glowing against black.', n: 6, thick: 10, ramp: RAMPS.neon, backing: '#0a0a12', print: 'square' },
    { name: 'Abacus', blurb: 'Seven wooden frames with a red bead at every front corner.', n: 7, thick: 9, ramp: ['#e8c89a', '#8a5a2a'], balls: '#c42a2a' },
    { name: 'Verdigris', blurb: 'Eight copper frames weathering to green as they recede.', n: 8, thick: 9, ramp: RAMPS.verdigris, metallic: true },
    { name: 'Prism Tunnel', blurb: 'Nine rainbow frames, each corner set with a silver bead.', n: 9, thick: 8, ramp: RAMPS.prism, balls: '#d8dce4' },
    { name: 'Gilt Recursion', blurb: 'Ten gilt frames receding into black, beaded in gold.', n: 10, thick: 7, ramp: RAMPS.brass, metallic: true, balls: '#e8bd5a', backing: '#0c0a08', print: 'square' },
    { name: 'Infinite Gallery', blurb: 'Twelve frames alternating gold and silver, with pearl beads, on oxblood.', n: 12, thick: 6, ramp: ['#e8bd5a', '#d8dce4', '#e8bd5a', '#d8dce4', '#e8bd5a', '#d8dce4'], metallic: true, balls: '#f4ece4', backing: '#2a0910', print: 'square' },
  ] },
  { id: 'tiles', label: 'Tiled cubes', base: 3.3, step: 0.4, build: tiledCube, print: 'square', variants: [
    { name: 'Delft Pinwheel', blurb: 'Blue-and-white pinwheel tiles on a plain cube.', pattern: 'pinwheel', tiles: 3, chamfer: 0, frame: 0, coffer: 0, pal: TILEPALS.delft },
    { name: 'Azulejo Lattice', blurb: 'Portuguese diamond lattice in cobalt and yellow.', pattern: 'lattice', tiles: 4, chamfer: 0, frame: 0, coffer: 0, pal: TILEPALS.azulejo },
    { name: 'Sevilla Chevron', blurb: 'Chevron tiles in yellow, green and black, framed in green.', pattern: 'chevron', tiles: 4, chamfer: 0, frame: 16, coffer: 0, pal: TILEPALS.sevilla },
    { name: 'Celadon Rosette', blurb: 'Octagonal rosettes in celadon glaze, on a cube with bevelled front edges.', pattern: 'rosette', tiles: 3, chamfer: 22, frame: 16, coffer: 0, pal: TILEPALS.celadon },
    { name: 'Iznik Star', blurb: 'Turquoise and cobalt stars sunk in coffered faces.', pattern: 'star', tiles: 3, chamfer: 0, frame: 18, coffer: 14, pal: TILEPALS.iznik, inlay: true },
    { name: 'Zellige Cube', blurb: 'A chamfered cube with coffered faces, set with 8-point-star mosaic, terracotta frames, gold and lapis.', pattern: 'star', tiles: 4, chamfer: 24, frame: 20, coffer: 14, pal: TILEPALS.fez, inlay: true, studs: 7 },
    { name: 'Majorelle Court', blurb: 'Majorelle blue and yellow lattice in gold-lined coffers.', pattern: 'lattice', tiles: 5, chamfer: 24, frame: 20, coffer: 14, pal: TILEPALS.majorelle, inlay: true, studs: 7 },
    { name: 'Rose Riad', blurb: 'Rose and sage rosettes, 5 × 5 per face, with rose-gold trim.', pattern: 'rosette', tiles: 5, chamfer: 24, frame: 20, coffer: 14, pal: TILEPALS.rose, inlay: true, studs: 7 },
    { name: 'Obsidian Star', blurb: 'Black and ivory star mosaic set in gold.', pattern: 'star', tiles: 5, chamfer: 24, frame: 20, coffer: 14, pal: TILEPALS.obsidian, inlay: true, studs: 9 },
    { name: 'Imperial Zellige', blurb: 'Six stars per row in lapis, crimson and gold, with gilded studs on every chamfer.', pattern: 'star', tiles: 6, chamfer: 26, frame: 20, coffer: 16, pal: TILEPALS.imperial, inlay: true, studs: 11 },
  ] },
  { id: 'crystals', label: 'Crystals', base: 3.7, step: 0.42, build: crystals, print: 'contour', variants: [
    { name: 'Quartz Trio', blurb: 'Three clear quartz points growing out of the walls.', count: 3, size: 210, base: '#8a96a8', tip: '#ffffff' },
    { name: 'Smoky Quartz', blurb: 'Five smoky-brown crystals.', count: 5, size: 200, base: '#3a2e28', tip: '#c8b8a8' },
    { name: 'Citrine Spray', blurb: 'Six honey-gold citrine points.', count: 6, size: 190, base: '#8a4a0a', tip: '#ffe48a' },
    { name: 'Rose Quartz', blurb: 'Eight pale pink crystals.', count: 8, size: 180, base: '#b46a80', tip: '#ffe4ec' },
    { name: 'Emerald Spur', blurb: 'Nine emerald crystals fanning out from the corner.', count: 9, size: 180, base: '#0a4a2a', tip: '#8af0b4' },
    { name: 'Amethyst Geode', blurb: 'Eleven amethyst points rising from a dark rock matrix.', count: 11, size: 170, base: '#3a1a5a', tip: '#e4c8ff', matrix: 10, rock: '#4a4448', seed: 3 },
    { name: 'Aquamarine Burst', blurb: 'Thirteen sea-blue crystals over grey rock.', count: 13, size: 165, base: '#1a5a7a', tip: '#cff8ff', matrix: 12, rock: '#5a5a5e', seed: 5 },
    { name: 'Ruby Druse', blurb: 'Fifteen ruby crystals packed on a black matrix.', count: 15, size: 155, base: '#5a0a1a', tip: '#ff9aaa', matrix: 14, rock: '#4a4044', seed: 9 },
    { name: 'Watermelon Tourmaline', blurb: 'Seventeen crystals: some pink, some green, like sliced tourmaline.', count: 17, size: 150, multi: ['#e84a7a', '#3aa86a', '#f2a0b8', '#2a7a4a'], matrix: 14, rock: '#5a5458', seed: 11 },
    { name: 'Prism Garden', blurb: 'Twenty crystals in every colour of the spectrum.', count: 20, size: 145, multi: RAMPS.prism, matrix: 16, rock: '#6a6670', seed: 13 },
  ] },
  { id: 'reliquaries', label: 'Reliquaries', base: 4.1, step: 0.42, build: reliquary, print: 'square', variants: [
    { name: 'Bronze Reliquary', blurb: 'A bronze cage on ochre damask, holding a small topaz.', metal: '#a8743a', gem: '#e8a03a', gemR: 56, lining: VELVETS.ochre, beam: 18, node: 28, rod: 6, pearls: 0, finial: 11 },
    { name: 'Silver Reliquary', blurb: 'A silver cage on sapphire damask, holding a sapphire.', metal: '#c8ccd4', gem: '#1a3aa8', gemR: 62, lining: VELVETS.sapphire, beam: 18, node: 28, rod: 6, pearls: 0, finial: 12, glint: [220, 230, 255] },
    { name: 'Rose Reliquary', blurb: 'Rose gold on rose velvet, a pink tourmaline and one pearl per rod.', metal: '#e0a088', gem: '#e8508a', gemR: 66, lining: VELVETS.rose, beam: 18, node: 30, rod: 6.5, pearls: 1, finial: 12 },
    { name: 'Emerald Reliquary', blurb: 'Gold on green damask, with an emerald and two pearls per rod.', metal: '#c99a3c', gem: '#0a8a4a', gemR: 72, lining: VELVETS.emerald, beam: 20, node: 32, rod: 7, pearls: 2, finial: 13, glint: [220, 255, 230] },
    { name: 'Gilded Reliquary', blurb: 'An open gold cage lined with damask velvet. A ruby floats inside behind pearl-strung rods and casts a soft shadow.', metal: '#c99a3c', gem: '#b3122f', gemR: 80, lining: VELVETS.crimson, beam: 20, node: 32, rod: 7, pearls: 3, finial: 13, beads: true },
    { name: 'Amethyst Shrine', blurb: 'Silver, plum damask and a large amethyst, threaded with gold beads.', metal: '#d4d8e0', gem: '#7a2ab4', gemR: 80, lining: VELVETS.plum, beam: 20, node: 32, rod: 7, pearls: 3, finial: 14, beads: true },
    { name: 'Diamond Vault', blurb: 'A white diamond inside a second, finer silver cage, all within gold.', metal: '#c99a3c', gem: '#d8e4f0', gemR: 64, lining: VELVETS.midnight, beam: 20, node: 32, rod: 7, pearls: 3, finial: 14, inner: '#d4d8e0', glint: [255, 255, 255] },
    { name: 'Midnight Shrine', blurb: 'Gunmetal on teal damask, a citrine caged inside gold.', metal: '#5a5e68', gem: '#f2b01a', gemR: 66, lining: VELVETS.teal, beam: 20, node: 32, rod: 7, pearls: 4, finial: 14, inner: '#c99a3c' },
    { name: 'Sapphire Sanctum', blurb: 'A large sapphire in a double cage, pearls on every rod and wall beam.', metal: '#c99a3c', gem: '#1a3aa8', gemR: 70, lining: VELVETS.sapphire, beam: 20, node: 32, rod: 7, pearls: 4, finial: 15, inner: '#d4d8e0', wallPearls: true, beads: true, glint: [220, 230, 255] },
    { name: 'Imperial Reliquary', blurb: 'The most ornate: a great ruby, double cage, pearls and gold beads everywhere, on crimson damask.', metal: '#d8a830', gem: '#c0102a', gemR: 76, lining: VELVETS.crimson, beam: 22, node: 34, rod: 7.5, pearls: 4, finial: 16, inner: '#e8bd5a', wallPearls: true, beads: true },
  ] },
];

const PRINT = {
  square: 'Square stickers: cut on the edge.',
  contour: 'Clear background: print on clear vinyl, or contour-cut around the shape.',
};

// The 100 sets: the original maze first, then everything else by rising ornament.
export const CATALOG = (() => {
  const all = [];
  FAMILIES.forEach((fam, fi) => fam.variants.forEach((v, vi) => {
    all.push({ fam, fi, v, vi, score: fam.base + vi * fam.step + (v.original ? -100 : 0) });
  }));
  all.sort((a, b) => a.score - b.score);
  const maxScore = Math.max(...all.map((e) => e.score));
  return all.map((e, i) => ({
    index: i,
    num: String(i + 1).padStart(3, '0'),
    title: e.v.name,
    blurb: e.v.blurb,
    family: e.fam.id,
    familyLabel: e.fam.label,
    ornament: e.v.original ? 4 : Math.max(1, Math.min(10, Math.round(1 + (9 * Math.max(0, e.score)) / maxScore))),
    print: PRINT[e.v.print || e.fam.print],
    original: !!e.v.original,
    slug: e.v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
    seed: 1000 + e.fi * 37 + e.vi * 101,
    _fam: e.fam, _v: e.v,
  }));
})();
export const FAMILY_LIST = FAMILIES.map((f) => ({ id: f.id, label: f.label }));

// Build one set for a real sticker size and eye point (both mm).
// Returns { W (canonical), Wmm, k, defs, inners: [right, left, ceiling], count }.
export function buildSet(entry, { size = S, eye = EYE } = {}) {
  const k = size / S;
  VIEW_EYE = eye.map((e) => e / k);
  try {
    const built = renderScene(entry._fam.build(entry._v, rng(entry.seed)));
    return { ...built, Wmm: built.W * k, k, eye };
  } finally { VIEW_EYE = EYE; }
}
export function stickerFiles(entry, built) {
  const files = {};
  const cm = mm(built.Wmm / 10);
  for (let ax = 0; ax < 3; ax++) {
    const t = `${entry.num} ${entry.title}: ${SURFACES[ax].replace('-', ' ')} sticker, ${cm} × ${cm} cm`;
    files[SURFACES[ax]] = wrapSvg(built.inners[ax], built.W, built.Wmm, t, built.defs);
  }
  files.layout = layoutSvg(built.inners, built.W, built.Wmm, built.defs, `${entry.num} ${entry.title}`, built.eye);
  return files;
}
