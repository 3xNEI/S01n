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
      if (p === best) { cop.push(p); continue; }    // a splitter never splits itself, so the walk always terminates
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
    this.holes = null;                       // portal scenes: hole outline (3D points) on each surface
  }
  add(pts, mat, o = {}) {
    const n = o.n || newell(pts);
    if (o.cast !== false && this.shadows.length) this.casters.push([pts, n]);
    if (!o.behind) { pts = clipOctant(pts); if (pts.length < 3) return; }
    const c = centroid(pts);
    if (dot(n, sub(this.eye, c)) <= 1e-9) return;
    const rgb = o.rgb ? clampRgb(col(o.rgb)) : mat.shade(n, c, this, o.gain ?? 1);
    if (!o.behind && !o.front) for (let ax = 0; ax < 3; ax++) {
      if (n[ax] > 0.999 && pts.every((p) => Math.abs(p[ax]) < 1e-6)) { this.bg[ax].push([pts, rgb]); return; }
    }
    this.items.push({ pts, rgb, layer: o.layer || 0, n, w: dot(n, pts[0]), behind: !!o.behind });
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
    const ord = (list) => (this.ordered ? list : bspOrder(list, this.eye));
    const polys = ord(this.items.filter((p) => !p.behind)), back = ord(this.items.filter((p) => p.behind));
    const res = [0, 1, 2].map((ax) => ({ bg: this.bg[ax], shadow: this.shadows.map(() => []), art: [], raw: this.raw[ax], behind: [], hole: null }));
    let ext = this.size;
    const holeExt = [0, 0, 0];
    if (this.holes) this.holes.forEach((h, ax) => { for (const p of h) for (const o of others(ax)) holeExt[ax] = Math.max(holeExt[ax], p[o]); res[ax].hole = h; });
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
    for (const poly of back) {             // seen through the hole: clip to the hole's box; the SVG clipPath does the rest
      for (let ax = 0; ax < 3; ax++) {
        if (!holeExt[ax]) continue;
        let pr = poly.pts.map((p) => { const tt = E[ax] / (E[ax] - p[ax]); return [E[0] + tt * (p[0] - E[0]), E[1] + tt * (p[1] - E[1]), E[2] + tt * (p[2] - E[2])]; });
        for (const o of others(ax)) {
          if (pr.length < 3) break;
          pr = clipPlane(pr, AXV[o], 0);
          if (pr.length >= 3) pr = clipPlane(pr, mul(AXV[o], -1), -holeExt[ax] - 1);
        }
        if (pr.length >= 3) res[ax].behind.push([pr, poly.rgb]);
      }
    }
    for (let ax = 0; ax < 3; ax++) ext = Math.max(ext, holeExt[ax]);
    const W = Math.ceil(ext / 10 - 1e-6) * 10;
    for (let ax = 0; ax < 3; ax++) {
      const conv = (list) => list.map(([pts, rgb]) => [pts.map((p) => toXY(p, ax, W)), rgb]).filter(([q]) => Math.abs(area2(q)) > 1e-3);
      res[ax].bg = conv(res[ax].bg);
      res[ax].art = conv(res[ax].art);
      res[ax].behind = conv(res[ax].behind);
      if (res[ax].hole) res[ax].hole = res[ax].hole.map((p) => toXY(p, ax, W));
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
function stickerInner(layer, shadowOps, ax) {
  let s = '<g stroke-width="0.25" stroke-linejoin="round">\n' + paths(layer.bg) + '</g>\n';
  s += layer.raw.join('\n');
  layer.shadow.forEach((list, i) => {
    if (!list.length) return;
    const c = toHex(list[0][1]);
    s += `<g opacity="${shadowOps[i]}" fill="${c}" stroke="${c}" stroke-width="0.4" stroke-linejoin="round">\n` + paths(list, false) + '</g>\n';
  });
  if (layer.behind.length && layer.hole) {
    s += `<clipPath id="hole-${ax}"><path d="${pathD(layer.hole)}"/></clipPath>\n`;
    s += `<g clip-path="url(#hole-${ax})" stroke-width="0.25" stroke-linejoin="round">\n` + paths(layer.behind) + '</g>\n';
  }
  s += '<g stroke-width="0.25" stroke-linejoin="round">\n' + paths(layer.art) + '</g>\n';
  return s;
}
const mm = (v) => String(Math.round(v * 100) / 100);
export function wrapSvg(inner, W, wmm, hmm, title, defs = '') {
  const fit = Math.abs(wmm - hmm) > 0.01 ? ' preserveAspectRatio="none"' : '';
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${mm(wmm)}mm" height="${mm(hmm)}mm" viewBox="0 0 ${W} ${W}"${fit}>\n<title>${esc(title)}</title>\n`
    + (defs ? `<defs>${defs}</defs>\n` : '') + inner + '</svg>\n';
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Physical size of each sticker (mm) for per-axis extents ax, ay, ad of the sticker squares.
export function stickerDims(Ax, Ay, Ad) { return { 'right-wall': [Ay, Ad], 'left-wall': [Ax, Ad], ceiling: [Ax, Ay] }; }
export function layoutSvg(inners, W, ext, defs, title, eyeMm) {
  // unfolded net in real millimetres: ceiling above the left wall, right wall beside it
  const [Ax, Ay, Ad] = ext, big = Math.max(Ax, Ay, Ad);
  const m = Math.max(20, big * 0.1), Wd = Ax + Ay + 2 * m, Hd = Ay + Ad + 2 * m + m * 0.5;
  const pos = { 2: [0, 0, Ax, Ay], 1: [0, Ay, Ax, Ad], 0: [Ax, Ay, Ay, Ad] };
  const fs = Math.max(4, big / 22);
  const font = 'font-family="Helvetica, Arial, sans-serif"';
  let s = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${mm(Wd)}mm" height="${mm(Hd)}mm" viewBox="0 0 ${mm(Wd)} ${mm(Hd)}">\n<title>${esc(title)}: print layout</title>\n`;
  if (defs) s += `<defs>${defs}</defs>\n`;
  for (const ax of [2, 1, 0]) {
    const [x, y, w, h] = pos[ax];
    s += `<svg x="${mm(x + m)}" y="${mm(y + m)}" width="${mm(w)}" height="${mm(h)}" viewBox="0 0 ${W} ${W}" preserveAspectRatio="none">\n${inners[ax]}</svg>\n`;
    s += `<rect x="${mm(x + m)}" y="${mm(y + m)}" width="${mm(w)}" height="${mm(h)}" fill="none" stroke="#e0007a" stroke-width="0.4" stroke-dasharray="3 2"/>\n`;
    s += `<text x="${mm(x + m + w / 2)}" y="${mm(y + m - fs * 0.5)}" ${font} font-size="${mm(fs * 0.8)}" font-weight="700" fill="#e0007a" text-anchor="middle">${SURFACES[ax].replace('-', ' ').toUpperCase()} · ${mm(w / 10)} × ${mm(h / 10)} cm</text>\n`;
  }
  s += `<circle cx="${mm(Ax + m)}" cy="${mm(Ay + m)}" r="${mm(fs * 0.35)}" fill="#e0007a"/>\n`;
  s += `<text x="${mm(Ax + m + fs * 0.8)}" y="${mm(Ay + m - fs * 0.8)}" ${font} font-size="${mm(fs * 0.7)}" fill="#e0007a">room corner</text>\n`;
  s += `<text x="${mm(m)}" y="${mm(Hd - m * 0.35)}" ${font} font-size="${mm(fs * 0.5)}" fill="#555">Print at 100%. Cut on the dashed lines; the dot goes into the ceiling corner. Sweet spot: eye ${mm(eyeMm[1] / 10)} cm from the left wall, ${mm(eyeMm[0] / 10)} cm from the right wall, ${mm(eyeMm[2] / 10)} cm below the ceiling.</text>\n`;
  return s + '</svg>\n';
}

// Render a scene: returns { W, inners[ax], defs, polyCount }
function renderScene(sc) {
  const { res, W } = sc.stickers();
  const ops = sc.shadows.map(([, op]) => op);
  return { W, defs: sc.defs, inners: res.map((layer, ax) => stickerInner(layer, ops, ax)), count: res.reduce((n, l) => n + l.art.length, 0) };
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
  tiles(d, ax, r) {                  // a patchwork of glazed tiles in random sizes
    d(rect(0, 0, S, S), 'grout');
    const gap = S * 0.012;
    const split = (u0, w0, u1, w1, depth) => {
      if (depth >= 4 || (depth >= 2 && r() < 0.35) || u1 - u0 < S * 0.16 || w1 - w0 < S * 0.16) { d(rect(u0 + gap, w0 + gap, u1 - gap, w1 - gap), Math.floor(r() * 5)); return; }
      if (u1 - u0 >= w1 - w0) { const m = u0 + (u1 - u0) * (0.3 + 0.4 * r()); split(u0, w0, m, w1, depth + 1); split(m, w0, u1, w1, depth + 1); }
      else { const m = w0 + (w1 - w0) * (0.3 + 0.4 * r()); split(u0, w0, u1, m, depth + 1); split(u0, m, u1, w1, depth + 1); }
    };
    split(0, 0, S, S, 0);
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
    if (v.celtic) { put(rect(p0, p0, p1, p1), pal.ground); plait(put, p0, p0, p1, p1, (p1 - p0) / (2 * v.cells), v.frac, pal, v.double); continue; }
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
      if (v.celtic) {
        const putS = (poly, c) => { if (poly.length >= 3) sc.add(poly.map(([x, y]) => F(ax, x, y)), glaze(c), { n, cast: false }); };
        const cord = { rib: pal.cord || pal.metal, out: pal.out, det: pal.det };
        for (const [u0, w0, u1, w1] of [[0, 0, a, wf], [0, a - wf, a, a], [0, wf, wf, a - wf], [a - wf, wf, a, a - wf]]) plait(putS, u0 + 2, w0 + 2, u1 - 2, w1 - 2, wf / 2.6, 0.62, cord, false);
      } else if (v.inlay) {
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
          if (v.celtic) {
            const boss = (f) => Array.from({ length: 12 }, (_, q) => addv(m, addv(mul(along, ch * 0.34 * f * Math.cos((q * Math.PI) / 6)), mul(ac, ch * 0.34 * f * Math.sin((q * Math.PI) / 6)))));
            sc.add(boss(1), glaze(pal.out), { n: norm(n), cast: false }); sc.add(boss(0.8), glaze(pal.c1), { n: norm(n), cast: false }); sc.add(boss(0.35), gold, { n: norm(n), cast: false });
          } else sc.add([addv(m, mul(along, 8)), addv(m, mul(ac, ch * 0.42)), addv(m, mul(along, -8)), addv(m, mul(ac, -ch * 0.42))], glaze(pal.c1), { n: norm(n), cast: false });
        }
      }
    }
    const tri = [[S, a, a], [a, S, a], [a, a, S]], n = norm([1, 1, 1]), cen = centroid(tri);
    sc.add(tri, gold, { n, cast: false });
    if (v.celtic) {
      const e1 = norm(sub(tri[0], cen)), e2 = cross(n, e1), rin = len(sub(lerp(tri[1], tri[2], 0.5), cen)) * 0.92;
      const to3 = ([x, y]) => addv(cen, addv(mul(e1, x), mul(e2, y)));
      sc.add(circle(0, 0, rin, 30).map(to3), glaze(pal.ground), { n, cast: false });
      for (const [hw, c] of [[rin * 0.085, pal.out], [rin * 0.055, pal.rib]]) for (const arm of triskele(rin * 0.95)) for (const qd of ribbon(arm, hw)) sc.add(qd.map(to3), glaze(c), { n, cast: false });
    } else {
      sc.add(tri.map((p) => lerp(cen, p, 0.62)), glaze(pal.c1), { n, cast: false });
      sc.add(tri.map((p) => lerp(cen, p, 0.3)), gold, { n, cast: false });
    }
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
    const base = P(ax, -10, u, 15 + r() * 175, w, 15 + r() * 175);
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

// ------------------------------------------------------- knots & spirals ---
function strip2(cx, cw, dx, dw, t0, t1, hw) {
  const nx = -dw, nw = dx;
  return [[cx + dx * t0 + nx * hw, cw + dw * t0 + nw * hw], [cx + dx * t1 + nx * hw, cw + dw * t1 + nw * hw],
    [cx + dx * t1 - nx * hw, cw + dw * t1 - nw * hw], [cx + dx * t0 - nx * hw, cw + dw * t0 - nw * hw]];
}
// Celtic plait: two families of diagonal ribbons, over and under in turn at every crossing.
function plait(put, u0, w0, u1, w1, c, frac, pal, double) {
  const R2 = Math.SQRT1_2, half = (frac * Math.SQRT2 * c) / 2, o = Math.max(0.6, c * 0.1), span = (u1 - u0) + (w1 - w0) + 4 * c;
  const box = (q) => clipBox2(q, u0, w0, u1, w1);
  const seg = (ax0, aw0, dx, dw, t0, t1) => {
    put(box(strip2(ax0, aw0, dx, dw, t0, t1, half + o)), pal.out);
    put(box(strip2(ax0, aw0, dx, dw, t0, t1, half)), pal.rib);
    if (double) { put(box(strip2(ax0, aw0, dx, dw, t0, t1, half * 0.42)), pal.out); put(box(strip2(ax0, aw0, dx, dw, t0, t1, half * 0.26)), pal.det); }
  };
  const aMin = Math.floor(-(w1 - w0) / (2 * c)) - 1, aMax = Math.ceil((u1 - u0) / (2 * c)) + 1;
  const bMax = Math.ceil((u1 - u0 + (w1 - w0)) / (2 * c)) + 1;
  for (let a = aMin; a <= aMax; a++) seg(u0 + 2 * a * c, w0, R2, R2, -span, span);           // '/' ribbons
  for (let b = -1; b <= bMax; b++) seg(u0 + (2 * b + 1) * c, w0, -R2, R2, -span, span);     // '\' ribbons, on top
  const L = half * 1.35 + o;
  for (let a = aMin; a <= aMax; a++) for (let b = -1; b <= bMax; b++) {
    if ((((a + b) % 2) + 2) % 2) continue;                                                   // at these crossings '/' goes over
    const s = ((2 * b + 1 - 2 * a) * c) / Math.SQRT2;
    const cu = u0 + 2 * a * c + s * R2, cw = w0 + s * R2;
    if (cu < u0 - L || cu > u1 + L || cw < w0 - L || cw > w1 + L) continue;
    seg(u0 + 2 * a * c, w0, R2, R2, s - L, s + L);
  }
}
function triskele(R) {               // three spiral arms from a shared centre
  return [0, 1, 2].map((k) => Array.from({ length: 48 }, (_, i) => {
    const th = (i / 47) * 2.5 * Math.PI, rr = R * (0.1 + 0.86 * (i / 47)), ph = (k * 2 * Math.PI) / 3;
    return [rr * Math.cos(th + ph), rr * Math.sin(th + ph)];
  }));
}
function ribbon(pts, hw) {
  const q = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a0, a1] = pts[i], [b0, b1] = pts[i + 1], l = Math.hypot(b0 - a0, b1 - a1) || 1;
    const nx = (-(b1 - a1) / l) * hw, ny = ((b0 - a0) / l) * hw, ex = ((b0 - a0) / l) * hw * 0.35, ey = ((b1 - a1) / l) * hw * 0.35;
    q.push([[a0 - ex + nx, a1 - ey + ny], [b0 + ex + nx, b1 + ey + ny], [b0 + ex - nx, b1 + ey - ny], [a0 - ex - nx, a1 - ey - ny]]);
  }
  return q;
}

// ---- 11. lattices: a 3D truss of beams, optionally with gaps and a caged core
function lattice(v, r) {
  const n = v.n, g = v.g, M = n * g + 1;
  const on = (x) => x % g === 0;
  const c0 = Math.floor(M * 0.34), c1 = Math.ceil(M * 0.66);
  const isCore = (i, j, k) => v.core && i >= c0 && j >= c0 && k >= c0 && i < c1 && j < c1 && k < c1;
  const gap = (a, b, c, d) => { let h = (a * 73856093) ^ (b * 19349663) ^ (c * 83492791) ^ (d * 2654435761) ^ (v.mix || 0); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  const solid = (i, j, k) => {
    if (i < 0 || j < 0 || k < 0 || i >= M || j >= M || k >= M) return false;
    if (isCore(i, j, k)) return true;
    const cnt = on(i) + on(j) + on(k);
    if (cnt === 3) return true;
    if (cnt < 2) return false;
    if (!v.missing) return true;
    const q = [i, j, k], ax = !on(i) ? 0 : !on(j) ? 1 : 2;
    return gap(ax, Math.floor(q[ax] / g), q[(ax + 1) % 3], q[(ax + 2) % 3]) >= v.missing;
  };
  const sc = new Scene({ ordered: true });
  if (v.backing) for (let ax = 0; ax < 3; ax++) sc.wall(ax, v.backing);
  voxelFaces(sc, M, solid, (vx, ax, plane, blockers) => {
    const cen = [vx[0] + 0.5, vx[1] + 0.5, vx[2] + 0.5]; cen[ax] = plane;
    let base;
    if (isCore(...vx)) base = col(v.coreRgb);
    else if (v.nodeRgb && on(vx[0]) && on(vx[1]) && on(vx[2])) base = col(v.nodeRgb);
    else base = ramp(v.ramp, v.radial ? Math.hypot(...cen) / (M * 1.6) : Math.min(M - cen[0], M - cen[1], M - cen[2]) / (M * 0.45));
    return scale(base, [1, 0.7, 0.85][ax] * (1 - 0.05 * blockers));
  });
  return sc;
}

// ---- 12. portals: the corner breaks open onto a space behind the walls
const FAR = 3800;
function coneDir(sc, spread, rnd) {   // a random direction through the hole, around the corner axis
  const axis = norm(mul(sc.eye, -1)), [, e1, e2] = basis(axis);
  const a = rnd() * 2 * Math.PI, s = spread * Math.sqrt(rnd());
  return norm(addv(axis, addv(mul(e1, Math.cos(a) * s), mul(e2, Math.sin(a) * s))));
}
const deep = (sc, dir, depth) => addv(sc.eye, mul(dir, len(sc.eye) * depth));   // depth > 1.2 lies behind the walls
function bill(sc, c, rad, rgb, sides = 18, rot = 0, sx = 1) {                    // a flat shape facing the eye
  const n = norm(sub(sc.eye, c)), [, e1, e2] = basis(n);
  sc.add(Array.from({ length: sides }, (_, k) => { const a = rot + (k * 2 * Math.PI) / sides; return addv(c, addv(mul(e1, rad * sx * Math.cos(a)), mul(e2, rad * Math.sin(a)))); }),
    null, { n, rgb, behind: true, cast: false });
}
function billPoly(sc, c, poly, rgb, rot = 0) {
  const n = norm(sub(sc.eye, c)), [, e1, e2] = basis(n), cs = Math.cos(rot), sn = Math.sin(rot);
  sc.add(poly.map(([x, y]) => addv(c, addv(mul(e1, x * cs - y * sn), mul(e2, x * sn + y * cs)))), null, { n, rgb, behind: true, cast: false });
}
function farBox(sc, colourAt, G = 16) {   // a far dome centred on the eye: smooth gradients, no box edges
  const E = sc.eye, A = norm(mul(E, -1)), [, e1, e2] = basis(A), Rd = len(E) * 3.5, rings = Math.max(8, G), segs = Math.max(16, G * 3), tmax = 0.8;
  const at = (th, ph) => addv(E, mul(addv(mul(A, Math.cos(th)), addv(mul(e1, Math.sin(th) * Math.cos(ph)), mul(e2, Math.sin(th) * Math.sin(ph)))), Rd));
  for (let i = 0; i < rings; i++) for (let j = 0; j < segs; j++) {
    const t0 = (tmax * i) / rings, t1 = (tmax * (i + 1)) / rings, p0 = (2 * Math.PI * j) / segs, p1 = (2 * Math.PI * (j + 1)) / segs;
    const q = i === 0 ? [at(0, 0), at(t1, p0), at(t1, p1)] : [at(t0, p0), at(t1, p0), at(t1, p1), at(t0, p1)];
    if (q.some((p) => p.some((x, k) => x > E[k] * 0.9))) continue;          // only what lies ahead of the eye
    let n = newell(q); if (dot(n, sub(E, centroid(q))) < 0) n = mul(n, -1);
    sc.add(q, null, { n, rgb: clampRgb(colourAt(norm(sub(centroid(q), E)))), behind: true, cast: false });
  }
}
const UP = [0, 0, -1];
const elev = (d) => dot(d, UP);
function tube(sc, v, r, { sides = 24, rings = 26, step = 105, radius = 290, twist = 0, taper = 0, colourAt, endRgb, inset = 0 }) {
  const A = norm(mul(sc.eye, -1)), [, e1, e2] = basis(A), ringPts = [];
  for (let k = 0; k <= rings; k++) {
    const c = mul(A, k * step - 60), rr = radius * (1 - (taper * k) / rings), rot = twist * k + Math.PI / sides;
    ringPts.push(Array.from({ length: sides }, (_, j) => { const a = rot + (j * 2 * Math.PI) / sides; return addv(c, addv(mul(e1, rr * Math.cos(a)), mul(e2, rr * Math.sin(a)))); }));
  }
  for (let k = 0; k < rings; k++) for (let j = 0; j < sides; j++) {
    const q = [ringPts[k][j], ringPts[k][(j + 1) % sides], ringPts[k + 1][(j + 1) % sides], ringPts[k + 1][j]];
    const rgb = clampRgb(colourAt(k, j, rings));
    for (const part of twist ? [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] : [q]) {
      const cq = centroid(part), axisPt = mul(A, dot(cq, A));
      let n = newell(part); if (dot(n, sub(axisPt, cq)) < 0) n = mul(n, -1);
      sc.add(part, null, { n, rgb, behind: true, cast: false });
    }
  }
  if (endRgb) { const c = mul(A, rings * step - 60); bill(sc, c, radius * (1 - taper) * 1.02, endRgb, sides, Math.PI / sides); }
  return ringPts;
}
const PORTAL_SCENES = {
  sky(sc, v, r, sunset) {
    const sky = sunset ? ['#ffd58a', '#ff9a6a', '#d0607a', '#6a4a9a', '#2a2a6a'] : ['#f4ead2', '#bfe0f2', '#86bce6', '#4f8fd8', '#2f62b0'];
    farBox(sc, (d) => ramp(sky, (elev(d) - 0.2) / 0.72));
    const sun = deep(sc, coneDir(sc, 0.12, r), 2.3);
    bill(sc, sun, 150, mix(sky[1], '#fff6e0', 0.5), 28); bill(sc, sun, 95, mix(sky[0], '#ffffff', 0.6), 28); bill(sc, sun, 55, sunset ? '#fff0c8' : '#ffffff', 28);
    for (let k = 0; k < 9; k++) {
      const c = deep(sc, coneDir(sc, 0.32, r), 1.5 + r() * 0.8), s = 28 + r() * 40;
      for (let q = 0; q < 5; q++) {
        const off = [(r() - 0.5) * s * 3, (r() - 0.5) * s * 3, (r() - 0.5) * s];
        const cc = addv(c, off);
        bill(sc, addv(cc, [0, 0, s * 0.25]), s * (0.8 + r() * 0.5), sunset ? '#c87a8a' : '#c8d4e4', 16);
        bill(sc, cc, s * (0.75 + r() * 0.5), sunset ? '#ffd8c0' : '#ffffff', 16);
      }
    }
  },
  sunset(sc, v, r) { PORTAL_SCENES.sky(sc, v, r, true); },
  space(sc, v, r, galaxy) {
    const bg = ['#1a1040', '#0b1030', '#05060f', '#020208'];
    farBox(sc, (d) => ramp(bg, (elev(d) - 0.25) / 0.6));
    for (let k = 0; k < 10; k++) bill(sc, deep(sc, coneDir(sc, 0.35, r), 2.35), 140 + r() * 260, mix(r() < 0.5 ? '#2a1a5a' : '#0f3a4a', '#05060f', 0.35 + r() * 0.3), 20);
    for (let k = 0; k < 320; k++) {
      const b = r(), c = b > 0.9 ? '#ffffff' : b > 0.6 ? '#cfd8ff' : b > 0.3 ? '#ffe9c0' : '#8a90b0';
      bill(sc, deep(sc, coneDir(sc, 0.42, r), 2.25), 2 + r() * (b > 0.9 ? 7 : 4), c, 4, r());
    }
    if (galaxy) {
      const ctr = deep(sc, coneDir(sc, 0.04, r), 2.1);
      for (const [rad, c] of [[230, '#2a1a4a'], [150, '#4a2a6a'], [80, '#c88ad0'], [38, '#fff0d8']]) bill(sc, ctr, rad, c, 24);
      for (let arm = 0; arm < 2; arm++) for (let i = 0; i < 170; i++) {
        const t = i / 170, th = arm * Math.PI + t * 3.4 * Math.PI, rr = 30 + t * 330, jit = 22 * (r() - 0.5);
        const n = norm(sub(sc.eye, ctr)), [, e1, e2] = basis(n);
        const p = addv(ctr, addv(mul(e1, (rr + jit) * Math.cos(th)), mul(e2, (rr + jit) * Math.sin(th) * 0.55)));
        bill(sc, p, 3 + r() * 6, mix('#fff0d0', '#7ab8ff', t), 5, r());
      }
    } else {
      const pc = deep(sc, coneDir(sc, 0.08, r), 1.75), pr = 95 + r() * 40, pcol = ['#d8a35a', '#5a8ad8', '#c8604a', '#7ad0b0'][Math.floor(r() * 4)];
      const ringN = norm(addv(norm(sub(sc.eye, pc)), [0.6, -0.3, 0.2])), [, f1, f2] = basis(ringN);
      const ring = (rr) => Array.from({ length: 40 }, (_, j) => addv(pc, addv(mul(f1, rr * Math.cos((j * Math.PI) / 20)), mul(f2, rr * Math.sin((j * Math.PI) / 20)))));
      const ri = ring(pr * 1.4), ro = ring(pr * 2.1);
      for (let j = 0; j < 40; j++) { const q = [ri[j], ri[(j + 1) % 40], ro[(j + 1) % 40], ro[j]]; let nn = newell(q); if (dot(nn, sub(sc.eye, centroid(q))) < 0) nn = mul(nn, -1); sc.add(q, null, { n: nn, rgb: mix(pcol, '#f4ead8', 0.5 + 0.2 * (j % 2)), behind: true, cast: false }); }
      sc.solid(sphereFaces(pc, pr, 14, 22), new Mat(pcol, { amb: 0.25, dif: 0.95 }), { inside: pc, behind: true, cast: false });
      const mc = deep(sc, coneDir(sc, 0.25, r), 1.5);
      sc.solid(sphereFaces(mc, 26, 8, 12), new Mat('#d8d4cc', { amb: 0.25, dif: 0.9 }), { inside: mc, behind: true, cast: false });
    }
  },
  galaxy(sc, v, r) { PORTAL_SCENES.space(sc, v, r, true); },
  tunnel(sc, v, r) {
    farBox(sc, () => [8, 8, 12], 4);
    const pal = v.tube || ['#f4e8d0', '#c8a878', '#6a4a2a', '#1a1008'];
    tube(sc, v, r, { sides: 20, rings: 28, colourAt: (k, j, K) => scale(ramp(pal, k / K), k % 4 === 0 ? 1.35 : k % 2 ? 1 : 0.86), endRgb: '#fff6dc' });
  },
  wormhole(sc, v, r) {
    farBox(sc, () => [6, 4, 14], 4);
    tube(sc, v, r, { sides: 18, rings: 34, step: 90, twist: 0.13, taper: 0.55, colourAt: (k, j, K) => scale(ramp(['#ff3ab8', '#b43aff', '#3a6aff', '#3affd8', '#ffffff'], k / K), j % 2 ? 1 : 0.7), endRgb: '#ffffff' });
  },
  grid(sc, v, r) {
    farBox(sc, () => [4, 4, 10], 4);
    const pts = tube(sc, v, r, { sides: 4, rings: 26, step: 120, colourAt: (k) => scale([16, 14, 34], 1 - k / 40) });
    const neon = v.neon || '#3affd8';
    for (let k = 0; k < pts.length; k += 2) for (let j = 0; j < 4; j++) {     // rings of light
      const a = pts[k][j], b = pts[k][(j + 1) % 4], c = centroid([a, b]), A = norm(mul(sc.eye, -1)), d = mul(A, 7);
      sc.add([a, b, addv(b, d), addv(a, d)], null, { n: norm(sub(mul(A, dot(c, A)), c)), rgb: scale(neon, 1 - k / 40), behind: true, cast: false, layer: 1 });
    }
    for (let j = 0; j < 4; j++) for (const f of [0.25, 0.5, 0.75]) for (let k = 0; k + 1 < pts.length; k++) {   // rails
      const a = lerp(pts[k][j], pts[k][(j + 1) % 4], f), b = lerp(pts[k + 1][j], pts[k + 1][(j + 1) % 4], f);
      const side = norm(sub(pts[k][(j + 1) % 4], pts[k][j])), A = norm(mul(sc.eye, -1)), c = centroid([a, b]);
      sc.add([addv(a, mul(side, -3)), addv(a, mul(side, 3)), addv(b, mul(side, 3)), addv(b, mul(side, -3))], null, { n: norm(sub(mul(A, dot(c, A)), c)), rgb: scale(v.neon2 || '#ff3ab8', 1 - k / 40), behind: true, cast: false, layer: 1 });
    }
  },
  aquarium(sc, v, r) {
    farBox(sc, (d) => ramp(['#0a2a4a', '#0f5a8a', '#2a9ac8', '#8ad8f0'], (elev(d) - 0.2) / 0.7));
    const weed = ['#1f5a3a', '#2f7a3a', '#4a8a2a', '#6a9a3a'];
    for (let k = 0; k < 12; k++) {
      let p = addv(deep(sc, coneDir(sc, 0.32, r), 1.5 + r() * 0.9), [0, 0, 700]), sway = r() * 6;
      const wcol = weed[Math.floor(r() * weed.length)], hw = 7 + r() * 8;
      for (let s = 0; s < 14; s++) {
        const q = addv(p, [Math.sin(sway + s * 0.6) * 18, Math.cos(sway + s * 0.5) * 18, -95]);
        const side = norm(cross(norm(sub(sc.eye, p)), sub(q, p)));
        const quad = [addv(p, mul(side, hw)), addv(q, mul(side, hw * 0.92)), addv(q, mul(side, -hw * 0.92)), addv(p, mul(side, -hw))];
        let n = newell(quad); if (dot(n, sub(sc.eye, p)) < 0) n = mul(n, -1);
        sc.add(quad, null, { n, rgb: scale(wcol, 0.8 + 0.25 * (s / 14)), behind: true, cast: false });
        p = q;
      }
    }
    for (let k = 0; k < 30; k++) {
      const c = deep(sc, coneDir(sc, 0.32, r), 1.3 + r() * 0.9), s = 20 + r() * 30, flip = r() < 0.5 ? 1 : -1;
      const colA = ['#ff8a3a', '#ffd23a', '#3a8aff', '#ff5a7a', '#f4f4f4'][Math.floor(r() * 5)], colB = mix(colA, '#ffffff', 0.4);
      billPoly(sc, c, [[flip * s * 1.0, 0], [flip * s * 1.8, s * 0.55], [flip * s * 1.8, -s * 0.55]], scale(colA, 0.85));
      bill(sc, c, s, colA, 14, 0, 1.7);
      billPoly(sc, c, [[-flip * s * 0.4, s * 0.55], [-flip * s * 0.2, s * 0.9], [flip * s * 0.1, s * 0.5]], colB);
      bill(sc, addv(c, [0, 0, 0]), s * 0.12, '#1a1a1a', 8);
    }
    for (let k = 0; k < 60; k++) { const c = deep(sc, coneDir(sc, 0.35, r), 1.3 + r()); const s = 3 + r() * 8; bill(sc, c, s, '#cfefff', 10); bill(sc, c, s * 0.45, '#ffffff', 8); }
  },
  canopy(sc, v, r) {
    farBox(sc, (d) => ramp(['#e8f4e0', '#bfe0f2', '#86bce6', '#5a9ad8'], (elev(d) - 0.25) / 0.65));
    for (let k = 0; k < 7; k++) {
      const x = -400 - r() * 2400, y = -400 - r() * 2400, top = [x * 0.55 - 300, y * 0.55 - 300, -3200], bot = [x, y, 2600], rad = 60 + r() * 60;
      sc.solid(prismFaces(bot, top, rad, 7), new Mat('#5a4030', { amb: 0.35, dif: 0.8 }), { inside: lerp(bot, top, 0.5), behind: true, cast: false });
    }
    const greens = ['#1f4a24', '#2f6a2a', '#4a8a34', '#7ab040', '#a8d060'];
    for (let k = 0; k < 140; k++) { const c = deep(sc, coneDir(sc, 0.4, r), 1.3 + r() * 1.3); bill(sc, c, 25 + r() * 70, greens[Math.floor(r() * greens.length)], 9, r() * 6); }
  },
  gears(sc, v, r) {
    farBox(sc, (d) => ramp(['#4a2e1a', '#2a1a10', '#140c06'], (elev(d) - 0.3) / 0.5), 8);
    const metals = ['#d8a84a', '#c8803a', '#b8b8b0', '#e8c060'];
    const gears = Array.from({ length: 20 }, (_, k) => ({ c: deep(sc, coneDir(sc, 0.3, r), 1.18 + k * 0.05), R: 70 + r() * 130, m: metals[Math.floor(r() * 4)], rot: r() * 6 }));
    for (const g of gears.reverse()) {
      const shade = Math.max(0.35, 1.25 - len(sub(g.c, sc.eye)) / (len(sc.eye) * 2.4)), teeth = Math.max(8, Math.round(g.R / 9));
      for (let t = 0; t < teeth; t++) { const a = g.rot + (t * 2 * Math.PI) / teeth, w = (Math.PI / teeth) * g.R * 0.9; billPoly(sc, g.c, [[g.R * 0.92, -w / 2], [g.R * 1.14, -w * 0.36], [g.R * 1.14, w * 0.36], [g.R * 0.92, w / 2]], scale(g.m, shade * 0.85), a); }
      bill(sc, g.c, g.R, scale(g.m, shade), 36, g.rot);
      bill(sc, g.c, g.R * 0.78, scale(g.m, shade * 0.72), 36, g.rot);
      for (let s = 0; s < 5; s++) { const a = g.rot + (s * 2 * Math.PI) / 5; billPoly(sc, g.c, [[g.R * 0.2, -g.R * 0.07], [g.R * 0.78, -g.R * 0.09], [g.R * 0.78, g.R * 0.09], [g.R * 0.2, g.R * 0.07]], scale(g.m, shade), a); }
      bill(sc, g.c, g.R * 0.24, scale(g.m, shade * 1.1), 20, g.rot);
      bill(sc, g.c, g.R * 0.08, [20, 14, 10], 12);
    }
  },
  infinity(sc, v, r) {
    farBox(sc, () => [6, 6, 8], 4);
    const A = norm(mul(sc.eye, -1)), [, e1, e2] = basis(A), pal = v.tube || ['#ffd27a', '#ff6a8a', '#8a6aff', '#3ad0ff'];
    for (let k = 18; k >= 0; k--) {
      const c = mul(A, k * 120 + 40), h = 300, t = 11, col2 = scale(ramp(pal, k / 18), 1 - k / 26);
      const sq = (s) => [[-s, -s], [s, -s], [s, s], [-s, s]].map(([x, y]) => addv(c, addv(mul(e1, x), mul(e2, y))));
      const o = sq(h), i = sq(h - t);
      for (let j = 0; j < 4; j++) sc.add([o[j], o[(j + 1) % 4], i[(j + 1) % 4], i[j]], null, { n: mul(A, -1), rgb: col2, behind: true, cast: false });
      for (const p of o) bill(sc, p, 7, mix(col2, '#ffffff', 0.6), 8);
    }
  },
};
const HOLE_AMP = { round: 0, jagged: 0.08, cracked: 0.12 };
function portal(v, r) {
  const sc = new Scene({ light: [0.55, 0.45, 0.75] });
  const R = v.radius;
  sc.holes = [];
  const framesToDraw = [];
  for (let ax = 0; ax < 3; ax++) {
    const [u, w] = others(ax);
    let bd;
    if (v.shape === 'square') { bd = []; for (let k = 0; k <= 6; k++) bd.push([R, (R * k) / 6]); for (let k = 5; k >= 0; k--) bd.push([(R * k) / 6, R]); }
    else {
      const ph = [r() * 6.3, r() * 6.3, r() * 6.3], fr = [3 + Math.floor(r() * 3), 7 + Math.floor(r() * 4), 15 + Math.floor(r() * 6)], amp = HOLE_AMP[v.shape] || 0;
      bd = [];
      for (let k = 0; k <= 48; k++) {
        const th = ((k / 48) * Math.PI) / 2, env = Math.sin(2 * th);
        let nz = 0.55 * Math.sin(th * 2 * fr[0] + ph[0]) + 0.3 * Math.sin(th * 2 * fr[1] + ph[1]) + 0.15 * Math.sin(th * 2 * fr[2] + ph[2]);
        if (v.shape === 'cracked') nz += (k % 3 === 1 ? -0.9 : 0.3) * (0.5 + 0.5 * Math.sin(th * 23 + ph[0]));
        const rr = R * (1 + amp * nz * env);
        bd.push([rr * Math.cos(th), rr * Math.sin(th)]);
      }
    }
    const to3 = ([a, b], d = 0) => P(ax, d, u, a, w, b);
    sc.holes.push([to3([0, 0]), ...bd.map((q) => to3(q))]);
    framesToDraw.push([ax, bd, to3]);
  }
  if (v.shape === 'square' && !v.frame) v = { ...v, frame: 'stone' };
  PORTAL_SCENES[v.scene](sc, v, r);
  // the hole's edge, drawn on the wall in front of everything behind it
  for (const [ax, bd, to3] of framesToDraw) {
    const n = AXV[ax], lift = 0.3;
    const fw = v.frame === 'broken' ? R * 0.035 : v.frame ? R * 0.085 : 0;
    if (!fw) continue;
    const outer = v.shape === 'square'
      ? bd.map(([a, b]) => [a >= R - 1e-6 ? a + fw : a, b >= R - 1e-6 ? b + fw : b])
      : bd.map(([a, b]) => { const l = Math.hypot(a, b); return [(a * (l + fw)) / l, (b * (l + fw)) / l]; });
    const ring = { gold: '#c99a3c', stone: '#b8b0a0', neon: '#3affd8', broken: '#f2efe9', wood: '#7a5034' }[v.frame];
    const m = v.frame === 'gold' ? metal(ring) : v.frame === 'neon' ? new Mat(ring, { amb: 1.1, dif: 0 }) : matte(ring);
    for (let k = 0; k + 1 < bd.length; k++) sc.add([to3(bd[k], lift), to3(bd[k + 1], lift), to3(outer[k + 1], lift), to3(outer[k], lift)], m, { n, front: true, cast: false });
    if (v.frame === 'broken') {
      for (let k = 0; k + 1 < bd.length; k++) sc.add([to3(bd[k], lift + 0.1), to3(bd[k + 1], lift + 0.1), to3(lerp([0, 0, 0], [...bd[k + 1], 0], 1.012).slice(0, 2), lift + 0.1), to3(lerp([0, 0, 0], [...bd[k], 0], 1.012).slice(0, 2), lift + 0.1)], matte('#7a7068'), { n, front: true, cast: false, layer: 1 });
      for (let c = 0; c < 7; c++) {
        const k = 2 + Math.floor(r() * (bd.length - 4)), [a, b] = bd[k], l = Math.hypot(a, b), ext = 1.06 + r() * 0.16, wob = (r() - 0.5) * 0.2;
        const tip = [(a / l) * l * ext + wob * l * 0.3 * (-b / l), (b / l) * l * ext + wob * l * 0.3 * (a / l)], side = [(-b / l) * 1.6, (a / l) * 1.6];
        sc.add([to3([a + side[0], b + side[1]], lift + 0.2), to3(tip, lift + 0.2), to3([a - side[0], b - side[1]], lift + 0.2)], matte('#8a8078'), { n, front: true, cast: false, layer: 2 });
      }
    } else if (v.frame === 'gold' || v.frame === 'stone') {
      for (let k = 2; k + 2 < bd.length; k += 4) { const mid = lerp([...bd[k], 0], [...outer[k], 0], 0.5); sc.add(diamond(mid[0], mid[1], fw * 0.3).map((q) => to3(q, lift + 0.2)), matte(v.frame === 'gold' ? '#1f4fa3' : '#6a6458'), { n, front: true, cast: false, layer: 1 }); }
    }
  }
  return sc;
}

// ------------------------------------------------------ palettes for remixes ---
const POOL = [
  ['Basalt', '#b4b4ba', '#3a3a42', '#6e6e78', ['#d8a830', '#c4553a', '#e8e4dc', '#2f6b65']],
  ['Coral', '#ffd0bf', '#b8584a', '#e88d78', ['#2f6b6b', '#fff1e0', '#f2c14e', '#6a2a3a']],
  ['Jade', '#cfe8d6', '#2f6b4a', '#7fb594', ['#e8d4a0', '#b8492c', '#1a3a2a', '#f4f0e4']],
  ['Indigo', '#c8d0ec', '#1e2a5a', '#5a6ab0', ['#f2c230', '#e8e4dc', '#c42a4a', '#6ac0d8']],
  ['Saffron', '#fbe3a8', '#a8641a', '#e8a840', ['#7a1a22', '#1f4fa3', '#fff4dc', '#2f6b4a']],
  ['Rose', '#fbe0e4', '#a84a62', '#e8a0b0', ['#5a8a74', '#f4e8d0', '#7a2a4a', '#d8b46a']],
  ['Moss', '#dfe8c4', '#4a5a2a', '#94a868', ['#c4633a', '#f2ead6', '#2a3a2a', '#d9a441']],
  ['Ember', '#ffd9a8', '#7a1a10', '#e86a2a', ['#2a1a12', '#ffe8a0', '#b8302a', '#4a2a5a']],
  ['Glacier', '#f4fbff', '#3a6a9a', '#a8d0e8', ['#1a3a6a', '#ffffff', '#6ac0d8', '#c8b8e8']],
  ['Obsidian', '#5a5a66', '#121218', '#2e2e38', ['#d8a830', '#c8302a', '#e8e4dc', '#4ad0c8']],
  ['Ivory', '#fbf6ea', '#b8aa90', '#e0d6c2', ['#2a2a2a', '#b8492c', '#2f4a5c', '#c99a3c']],
  ['Copper', '#f6c8a0', '#7a3a1a', '#c87a4a', ['#2f6b65', '#f4e0c8', '#3a2a20', '#8ad0c0']],
  ['Verdigris', '#c8ece0', '#2a5a52', '#5aa898', ['#b87a3a', '#f0e8d8', '#1a2a28', '#d8a830']],
  ['Plum', '#e8d0ec', '#4a1a52', '#9a5aa8', ['#e8bd5a', '#f4ecf4', '#2a0a2a', '#6ac0a8']],
  ['Teal', '#c8eef0', '#0f4a52', '#3a9aa4', ['#f2a03a', '#f4f0e8', '#c43a4a', '#0a2a30']],
  ['Sienna', '#f6dcc0', '#8a3a1a', '#cc7a4a', ['#2f4a5c', '#f4ead8', '#4a2a1a', '#e8b84a']],
  ['Lilac', '#f0e8fa', '#6a4a9a', '#b8a0dc', ['#f2c8d8', '#3a2a5a', '#ffffff', '#8ad0b0']],
  ['Midnight', '#5a6a9a', '#0e1430', '#2a3a6a', ['#e8c45a', '#c8d8f0', '#8a3aa8', '#3ad0e0']],
  ['Sunrise', '#ffe9b8', '#c4583a', '#ff9a6a', ['#6a3a8a', '#fff6e0', '#3a6ab8', '#f2c230']],
  ['Mint', '#e4f8ee', '#3a8a6a', '#9adcbc', ['#f2a0b8', '#ffffff', '#2a4a5a', '#e8c45a']],
  ['Charcoal', '#c8c8cc', '#1e1e22', '#5a5a62', ['#e8413a', '#f2d23a', '#3a8ae8', '#ffffff']],
  ['Sand', '#f4e4c4', '#a07a4a', '#d4b48a', ['#3a6a8a', '#fff8e8', '#8a4a2a', '#5a7a4a']],
  ['Peacock', '#c8f0e8', '#0a3a4a', '#1a8a8a', ['#2a4ab8', '#e8c45a', '#6a1a5a', '#f4f0e4']],
  ['Candy', '#fff0f6', '#c84a8a', '#ffb3d1', ['#6ac7ff', '#f6e64a', '#5ae0b0', '#ffffff']],
].map(([name, l, d, m, acc]) => ({ name, l, d, m, acc, ramp: [mix(l, '#ffffff', 0.35), l, m, d, mix(d, '#000000', 0.45)].map((c) => clampRgb(col(c))) }));
const pick = (arr, k) => arr[((k % arr.length) + arr.length) % arr.length];
const CELTIC = [
  { name: 'Granite', ground: '#4a4e4a', rib: '#c9c4b8', out: '#2a2c2a', det: '#8a8a80', frame: '#6a6e68', metal: '#a8a8a0', cord: '#d8d2c4', c1: '#2f4a5c' },
  { name: 'Illuminated', ground: '#1f3a8a', rib: '#e0b04a', out: '#1a1410', det: '#c0302a', frame: '#c0302a', metal: '#e0b04a', cord: '#e0b04a', c1: '#1f7a5a' },
  { name: 'Bronze', ground: '#3a2414', rib: '#c08a4a', out: '#1a0e06', det: '#6a4220', frame: '#5a3a1e', metal: '#c08a4a', cord: '#d8a868', c1: '#2f6b5a' },
  { name: 'Shamrock', ground: '#1f5a3a', rib: '#efe6c8', out: '#0e2a1a', det: '#7ab87a', frame: '#e8dfc4', metal: '#c9a043', cord: '#1f5a3a', c1: '#c9a043' },
  { name: 'Jet', ground: '#16161a', rib: '#d8dce4', out: '#000000', det: '#8a90a0', frame: '#2a2a30', metal: '#d8dce4', cord: '#d8dce4', c1: '#7a1a2a' },
  { name: 'Peat', ground: '#3a2a1e', rib: '#d8a840', out: '#1a120a', det: '#8a5a20', frame: '#6a4a2a', metal: '#d8a840', cord: '#e8c870', c1: '#4a6a3a' },
  { name: 'Heather', ground: '#4a2a5a', rib: '#e8d8f0', out: '#24102e', det: '#b08ad0', frame: '#6a4a7a', metal: '#c8b8e0', cord: '#e8d8f0', c1: '#c9a043' },
  { name: 'Sea Glass', ground: '#0f4a52', rib: '#c8f0e8', out: '#06262a', det: '#5ab0b0', frame: '#e8f4f0', metal: '#a8d8d0', cord: '#0f4a52', c1: '#e0b04a' },
  { name: 'Vellum', ground: '#efe4c8', rib: '#a8321e', out: '#3a2414', det: '#e0b04a', frame: '#2a4a8a', metal: '#e0b04a', cord: '#efe4c8', c1: '#1f7a5a' },
  { name: 'Slate', ground: '#2f3a44', rib: '#9ab0c0', out: '#141a20', det: '#d8e4ec', frame: '#4a5a66', metal: '#b8c4cc', cord: '#9ab0c0', c1: '#c0302a' },
];
const GEMS = [['Ruby', '#b3122f'], ['Sapphire', '#1a3aa8'], ['Emerald', '#0a8a4a'], ['Amethyst', '#7a2ab4'], ['Citrine', '#f2b01a'], ['Topaz', '#e8a03a'], ['Diamond', '#d8e4f0'], ['Aquamarine', '#4ab8d0'], ['Garnet', '#7a1020'], ['Peridot', '#8ac83a']];
const METALS = [['Gilded', '#c99a3c'], ['Silver', '#c8ccd4'], ['Rose-gold', '#e0a088'], ['Bronze', '#a8743a'], ['Gunmetal', '#5a5e68'], ['Platinum', '#e4e6ea']];
const MORE = {
  cubes(k) {
    const P = pick(POOL, k * 7 + 3), pat = pick(['bands', 'checker', 'frames', 'pips', 'tiles', 'diagonal', 'bauhaus', 'rings', 'harlequin'], k);
    const noun = { bands: 'Stripe', checker: 'Check', frames: 'Squares', pips: 'Dice', tiles: 'Mosaic', diagonal: 'Chevron', bauhaus: 'Bauhaus', rings: 'Target', harlequin: 'Harlequin' }[pat];
    return { name: `${P.name} ${noun}`, blurb: `A painted cube: ${noun.toLowerCase()} pattern in ${P.name.toLowerCase()} tones.`, pattern: pat, tones: [P.l, P.d, P.m], colors: P.acc, grout: P.l, gloss: k % 3 === 0 ? 0.25 : 0 };
  },
  mazes(k) {
    const P = pick(POOL, k * 5 + 1), n = 4 + (k % 11), floor = k % 3 === 1 ? P.acc[0] : null, cap = k % 5 === 2 ? P.acc[3] : null;
    return { name: `${P.name} ${pick(['Labyrinth', 'Warren', 'Meander'], k + Math.floor(k / 24))}`, blurb: `A ${n} × ${n} maze in ${P.name.toLowerCase()} tones${floor ? ', with coloured channels' : ''}${cap ? ' and capped walls' : ''}.`, n, tones: [P.l, P.d, P.m], floor, cap };
  },
  steps(k) {
    const P = pick(POOL, k * 11 + 2), n = 3 + (k % 7), motif = pick(['dot', 'diamond', 'cross', 'star', 'none'], k);
    return { name: `${P.name} ${pick(['Steps', 'Ziggurat', 'Blocks', 'Terraces'], k + Math.floor(k / 24))}`, blurb: `${n} tiers of bevelled blocks in ${P.name.toLowerCase()} tones${motif === 'none' ? '' : `, each face set with a ${motif}`}.`, n, bevel: 0.1 + (k % 3) * 0.02, motif, tones: [P.l, P.d, P.m], edge: P.acc[3], inlay: [P.acc[0], P.acc[2], P.acc[1]], layers: k % 4 === 1 ? P.acc[1] : null };
  },
  blooms(k) {
    const P = pick(POOL, k * 13 + 5), g = 6 + (k % 10);
    return { name: `${P.name} ${pick(['Bloom', 'Growth', 'Drift', 'Coral'], k + Math.floor(k / 24))}`, blurb: `Voxels growing ${g} deep out of the corner, ${P.name.toLowerCase()} at the walls to bright at the tips.`, g, fill: 0.09 + (k % 5) * 0.015, bias: 1.3 + (k % 4) * 0.25, youth: 1.2 + (k % 6) * 0.35, ramp: k % 2 ? P.ramp.slice().reverse() : [P.d, P.m, P.l, P.acc[0]] };
  },
  fractals(k) {
    const P = pick(POOL, k * 13 + 4), mask = pick(['menger', 'mosely', 'vicsek', 'checker', 'frame'], k), level = k % 3 === 0 ? 3 : 2;
    const dense = mask === 'menger' || mask === 'frame';
    const noun = { menger: 'Sponge', mosely: 'Snowflake', vicsek: 'Cross', checker: 'Chequer', frame: 'Cage' }[mask];
    return { name: `${P.name} ${noun}`, blurb: `A level-${level} ${noun.toLowerCase()} fractal in ${P.name.toLowerCase()}, deepening into the tunnels.`, mask, level, ramp: P.ramp, backing: dense ? mix(P.d, '#000000', 0.6).map(Math.round) : null, radial: !dense, print: dense ? 'square' : 'contour' };
  },
  orbs(k) {
    const P = pick(POOL, k * 19 + 6), n = 2 + (k % 6), finish = pick(['gloss', 'matte', 'chrome', 'gloss', 'disco'], k);
    return { name: `${P.name} ${pick(['Marbles', 'Pearls', 'Beads', 'Baubles'], k + Math.floor(k / 24))}`, blurb: `${[0, 0, 4, 10, 20, 35, 56, 84][n]} ${finish === 'chrome' ? 'mirror' : finish === 'disco' ? 'disco' : finish} balls stacked into the corner, in ${P.name.toLowerCase()}.`, n, finish, ...(k % 2 ? { colors: [P.l, P.m, ...P.acc] } : { ramp: [P.d, P.m, P.l] }) };
  },
  frames(k) {
    const P = pick(POOL, k * 7 + 8), n = 3 + (k % 10), backing = k % 4 === 1 ? mix(P.d, '#000000', 0.7).map(Math.round) : null;
    return { name: `${P.name} ${pick(['Frames', 'Corridor', 'Recursion', 'Gallery'], k + Math.floor(k / 24))}`, blurb: `${n} cube outlines receding into the corner, ${P.name.toLowerCase()} to ${P.acc[0] ? 'accent' : 'dark'}.`, n, thick: Math.max(5, 16 - n), ramp: [P.l, P.m, P.d, P.acc[0]], metallic: k % 2 === 0, balls: k % 3 === 0 ? P.acc[1] : null, backing, print: backing ? 'square' : 'contour' };
  },
  tiles(k) {
    const P = pick(POOL, k * 5 + 9), pattern = pick(['star', 'lattice', 'pinwheel', 'rosette', 'chevron'], k), lvl = k % 4;
    const pal = { joint: mix(P.d, '#000000', 0.3).map(Math.round), ground: P.l, c1: P.acc[0], c2: P.acc[1], c3: P.l, c4: P.acc[2], c5: P.acc[3], frame: P.d, metal: '#c99a3c' };
    const noun = { star: 'Star', lattice: 'Lattice', pinwheel: 'Pinwheel', rosette: 'Rosette', chevron: 'Chevron' }[pattern];
    return { name: `${P.name} ${noun} ${pick(['Tile', 'Court', 'Riad', 'Patio'], k + Math.floor(k / 24))}`, blurb: `${noun} tiles in ${P.name.toLowerCase()} glaze, ${3 + (k % 4)} per row${lvl >= 2 ? ', set in gilded coffers' : ''}.`, pattern, tiles: 3 + (k % 4), chamfer: lvl >= 2 ? 24 : 0, frame: lvl >= 1 ? 18 : 0, coffer: lvl >= 2 ? 14 : 0, pal, inlay: lvl >= 2, studs: lvl === 3 ? 7 : 0 };
  },
  crystals(k) {
    const P = pick(POOL, k * 11 + 7), count = 3 + (k % 16), multi = k % 5 === 4 ? P.acc : null;
    return { name: `${P.name} ${pick(['Cluster', 'Spray', 'Geode', 'Druse', 'Spire'], k + Math.floor(k / 24))}`, blurb: `${count} ${P.name.toLowerCase()} crystal points growing out of the walls${k % 3 === 2 ? ' from a rock matrix' : ''}.`, count, size: 265 - count * 5, base: mix(P.d, '#000000', 0.2).map(Math.round), tip: mix(P.l, '#ffffff', 0.3).map(Math.round), multi, matrix: k % 3 === 2 ? 8 + (k % 8) : 0, rock: mix(P.d, '#5a5458', 0.6).map(Math.round), seed: 20 + k };
  },
  reliquaries(k) {
    const [gn, gc] = pick(GEMS, k * 3 + 1), [mn, mc] = pick(METALS, k), lv = k % 5, lin = pick(Object.values(VELVETS), k * 7 + 2);
    return { name: `${gn} ${pick(['Reliquary', 'Shrine', 'Vault', 'Sanctum', 'Casket'], k + Math.floor(k / 10))}`, blurb: `A ${mn.toLowerCase()} cage on damask, holding ${gn === 'Amethyst' || gn === 'Emerald' || gn === 'Aquamarine' ? 'an' : 'a'} ${gn.toLowerCase()}${lv >= 2 ? ' behind pearl-strung rods' : ''}${lv >= 3 ? ' and a second inner cage' : ''}.`,
      metal: mc, gem: gc, gemR: 56 + lv * 5, lining: lin, beam: 18 + (lv >= 3 ? 2 : 0), node: 28 + lv, rod: 6 + lv * 0.4, pearls: Math.min(4, lv), finial: 11 + lv, beads: lv >= 2, inner: lv >= 3 ? pick(METALS, k + 2)[1] : null, wallPearls: lv >= 4 };
  },
  celtic(k) {
    const P = pick(CELTIC, k), d = Math.floor(k / CELTIC.length) % 5, cells = [3, 4, 5, 6, 8][d], double = d >= 2 || k % 3 === 0, ch = d >= 1 ? 24 : 0;
    return { name: `${P.name} ${['Knot', 'Plait', 'Weave', 'Interlace', 'Knotwork'][d]}`, blurb: `${P.name} knotwork: woven plait panels, ${cells} strands deep${double ? ' in double-strand ribbon' : ''}, with a cord-twist frame${ch ? ' and a triple spiral where the edges meet' : ''}.`,
      celtic: true, cells, frac: 0.56, double, tiles: 1, pattern: 'star', chamfer: ch, frame: 22, coffer: d >= 1 ? 12 : 6, pal: P, studs: d >= 3 ? 9 : d >= 1 ? 5 : 0 };
  },
  portals(k) {
    const scenes = ['sky', 'sunset', 'space', 'tunnel', 'galaxy', 'wormhole', 'grid', 'aquarium', 'canopy', 'infinity', 'gears'];
    const scene = pick(scenes, k), shape = pick(['round', 'jagged', 'square', 'cracked'], k >= 44 ? k : Math.floor(k / scenes.length)), frame = k >= 44 ? pick(['gold', 'stone', 'neon', 'wood'], k) : shape === 'jagged' || shape === 'cracked' ? 'broken' : pick([null, 'stone', null, 'gold'], k);
    const sn = { sky: 'Sky', sunset: 'Sunset', space: 'Starfield', tunnel: 'Tunnel', galaxy: 'Galaxy', wormhole: 'Wormhole', grid: 'Neon Grid', aquarium: 'Aquarium', canopy: 'Canopy', infinity: 'Infinity', gears: 'Clockwork' }[scene];
    const hn = { round: 'Oculus', jagged: 'Breach', square: 'Hatch', cracked: 'Rupture' }[shape];
    const fn = { gold: 'Gilded ', stone: 'Stone ', neon: 'Neon ', wood: 'Timber ' }[frame] || '';
    const what = { sky: 'a summer sky with drifting clouds', sunset: 'a sunset sky', space: 'deep space: stars, a ringed planet and its moon', tunnel: 'a long lit tunnel', galaxy: 'a spiral galaxy', wormhole: 'a twisting neon wormhole', grid: 'a neon grid tunnel', aquarium: 'an aquarium full of fish and bubbles', canopy: 'a forest canopy seen from below', infinity: 'an infinity mirror of glowing frames', gears: 'the clockwork behind the wall' }[scene];
    return { name: `${fn}${sn} ${hn}`.replace('Neon Neon', 'Neon'), blurb: `The corner ${shape === 'square' ? 'opens through a square hatch' : shape === 'round' ? 'opens in a round oculus' : 'is broken open'} onto ${what}.`, scene, shape, frame, radius: 235 + (k % 5) * 12, tube: k % 2 ? null : undefined };
  },
  lattices(k) {
    const P = pick(POOL, k * 5 + 1), n = 2 + (k % 7), g = n >= 6 ? 3 + (k % 2) : pick([3, 4, 3, 5, 2], k), missing = pick([0, 0, 0.16, 0.3], k), core = k % 3 === 2;
    return { name: `${P.name} ${pick(['Truss', 'Lattice', 'Scaffold', 'Jungle Gym'], k + Math.floor(k / 24))}`, blurb: `A ${n} × ${n} × ${n} truss in ${P.name.toLowerCase()}${missing ? ', with beams missing at random' : ''}${core ? ', caging a solid core' : ''}.`, n, g, missing, core, coreRgb: P.acc[0], nodeRgb: k % 2 ? P.acc[2] : null, ramp: P.ramp, radial: k % 2 === 1, backing: k % 5 === 4 ? mix(P.d, '#000000', 0.7).map(Math.round) : null, mix: k * 7919, print: k % 5 === 4 ? 'square' : 'contour' };
  },
};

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
    { name: 'Mosaic Cube', blurb: 'A patchwork of glazed tiles in every size, terracotta, sage, mustard and teal, set in cream grout.', pattern: 'tiles', tones: ['#efe7d6', '#efe7d6', '#efe7d6'], grout: '#e6dcc8', colors: ['#c4633a', '#7e8a78', '#d9a441', '#2f5a6a', '#b4532e'], gloss: 0.25 },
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

FAMILIES.push(
  { id: 'lattices', label: 'Lattices', build: lattice, print: 'contour', variants: [] },
  { id: 'celtic', label: 'Celtic knots', build: tiledCube, print: 'square', variants: [] },
  { id: 'portals', label: 'Portals', build: portal, print: 'hole', variants: [] },
);
const PRINT = {
  square: 'Square stickers: cut on the edge.',
  contour: 'Clear background: print on clear vinyl, or contour-cut around the shape.',
  hole: 'Shaped like the hole: cut along its outline, or print on clear vinyl.',
};
const GRAPHIC_ORDER = ['plain', 'bands', 'checker', 'frames', 'pips', 'tiles', 'diagonal', 'bauhaus', 'rings', 'harlequin'];
const SCENE_RANK = { sky: 0.15, sunset: 0.2, tunnel: 0.35, space: 0.45, infinity: 0.45, grid: 0.5, wormhole: 0.55, galaxy: 0.6, aquarium: 0.65, canopy: 0.7, gears: 0.85 };
// per family: how many sets, where its ornament range starts and spans, and what makes a variant more intricate
const META = {
  cubes: { count: 35, base: 0, span: 2.6, cx: (v) => GRAPHIC_ORDER.indexOf(v.pattern) / 9 },
  mazes: { count: 35, base: 1.0, span: 3.6, cx: (v) => (v.n - 4) / 10 + (v.cap || v.floor ? 0.08 : 0) },
  steps: { count: 35, base: 1.2, span: 3.2, cx: (v) => ((v.n - 3) / 6) * 0.8 + ({ none: 0, dot: 0.05, cross: 0.1, diamond: 0.12, star: 0.2 }[v.motif] || 0) },
  blooms: { count: 35, base: 1.8, span: 3.2, cx: (v) => (v.g - 6) / 9 },
  lattices: { count: 40, base: 2.2, span: 3.6, cx: (v) => Math.min(1, (v.n * v.g) / 30) * 0.7 + v.missing * 0.6 + (v.core ? 0.12 : 0) },
  fractals: { count: 35, base: 2.6, span: 3.4, cx: (v) => (v.level - 2) * 0.7 + ({ vicsek: 0, checker: 0.08, frame: 0.12, menger: 0.16, mosely: 0.22 }[v.mask] || 0) },
  orbs: { count: 35, base: 2.6, span: 3.2, cx: (v) => ((v.n - 2) / 5) * 0.8 + ({ matte: 0, gloss: 0.05, chrome: 0.15, disco: 0.2 }[v.finish] || 0) },
  frames: { count: 35, base: 2.9, span: 3.4, cx: (v) => ((v.n - 3) / 9) * 0.8 + (v.balls ? 0.1 : 0) + (v.backing ? 0.05 : 0) },
  tiles: { count: 35, base: 3.3, span: 3.6, cx: (v) => ((v.tiles - 3) / 3) * 0.45 + (v.chamfer ? 0.2 : 0) + (v.coffer ? 0.15 : 0) + (v.studs ? 0.1 : 0) },
  crystals: { count: 35, base: 3.6, span: 3.6, cx: (v) => (v.count / 20) * 0.8 + (v.matrix ? 0.15 : 0) + (v.multi ? 0.05 : 0) },
  celtic: { count: 50, base: 4.0, span: 4.4, cx: (v) => ((v.cells - 3) / 5) * 0.6 + (v.double ? 0.15 : 0) + (v.chamfer ? 0.15 : 0) + (v.studs ? 0.08 : 0) },
  portals: { count: 60, base: 4.2, span: 4.6, cx: (v) => SCENE_RANK[v.scene] + ({ round: 0, square: 0.03, jagged: 0.08, cracked: 0.12 }[v.shape] || 0) + (v.frame && v.frame !== 'broken' ? 0.15 : v.frame ? 0.08 : 0) },
  reliquaries: { count: 35, base: 5.2, span: 4, cx: (v) => ((v.pearls || 0) / 4) * 0.35 + (v.inner ? 0.2 : 0) + (v.wallPearls ? 0.2 : 0) + (v.beads ? 0.1 : 0) + (v.gemR / 80) * 0.15 },
};
const ROMAN = ['', '', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

// All sets: the original maze first, then everything else by measured intricacy.
export const CATALOG = (() => {
  const all = [], names = new Set();
  const uniq = (nm) => { let n = nm, k = 2; while (names.has(n)) { n = `${nm} ${ROMAN[k] || k}`; k++; } names.add(n); return n; };
  FAMILIES.forEach((fam, fi) => {
    const m = META[fam.id], list = fam.variants.slice();
    for (let k = 0; list.length < m.count; k++) list.push(MORE[fam.id](k));
    list.forEach((v, vi) => {
      v.name = uniq(v.name);
      all.push({ fam, fi, v, vi, score: v.original ? -1 : m.base + m.span * Math.max(0, Math.min(1.2, m.cx(v))) + ((vi * 0.618034 + fi * 0.37) % 1) * 0.45 });
    });
  });
  all.sort((a, b) => a.score - b.score);
  const sc = all.filter((e) => !e.v.original).map((e) => e.score), lo = Math.min(...sc), hi = Math.max(...sc);
  return all.map((e, i) => ({
    index: i,
    num: String(i + 1).padStart(3, '0'),
    title: e.v.name,
    blurb: e.v.blurb,
    family: e.fam.id,
    familyLabel: e.fam.label,
    ornament: e.v.original ? 4 : Math.max(1, Math.min(10, Math.round(1 + (9 * (e.score - lo)) / (hi - lo)))),
    print: PRINT[e.v.print || e.fam.print],
    original: !!e.v.original,
    slug: e.v.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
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
// built.ks: per-axis scale [along x, along y, down d] from canonical units to mm (a stretched box);
// without it the set is scaled uniformly by built.Wmm / built.W.
export function stickerFiles(entry, built) {
  const ks = built.ks || [built.Wmm / built.W, built.Wmm / built.W, built.Wmm / built.W];
  const ext = ks.map((k) => built.W * k), dims = stickerDims(...ext);
  const files = {};
  for (let ax = 0; ax < 3; ax++) {
    const [w, h] = dims[SURFACES[ax]];
    const t = `${entry.num} ${entry.title}: ${SURFACES[ax].replace('-', ' ')} sticker, ${mm(w / 10)} × ${mm(h / 10)} cm`;
    files[SURFACES[ax]] = wrapSvg(built.inners[ax], built.W, w, h, t, built.defs);
  }
  files.layout = layoutSvg(built.inners, built.W, ext, built.defs, `${entry.num} ${entry.title}`, built.eye);
  return files;
}
