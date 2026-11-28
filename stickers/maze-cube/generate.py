#!/usr/bin/env python3
"""
Maze-cube corner illusion stickers, as SVG.

A cube with a maze carved into its three visible faces is placed (virtually)
in a room corner, its three back faces flush against the ceiling and the two
walls. Every visible face of the cube is projected from a chosen eye point
onto the real surfaces behind it. Each surface ends up with exactly one
square sticker, the size of the cube's edge. Stuck into the corner and seen
from the eye point, the three squares read as one solid cube sticking out of
the corner; from anywhere else they look warped.

Standard library only:

    python3 generate.py                      # 300 mm cube, ceiling corner
    python3 generate.py --size 200 --cells 6 --seed 42
    python3 generate.py --corner floor --view-distance 1200

Outputs (in --out, default ./svg next to this script):
    sticker-ceiling.svg / sticker-floor.svg   the horizontal surface
    sticker-left-wall.svg                     wall on your left, facing the corner
    sticker-right-wall.svg                    wall on your right, facing the corner
    layout.svg                                all three as an unfolded net, with labels
    view.svg                                  what the eye point should see
"""

import argparse
import math
import random
from pathlib import Path

# Local frame: the room near the corner is the positive octant.
#   axis 0 (x): distance out from the RIGHT wall   (right wall is x = 0)
#   axis 1 (y): distance out from the LEFT wall    (left wall is y = 0)
#   axis 2 (d): distance from the ceiling (down) or floor (up)
# "Left"/"right" are as seen by someone facing the corner from the eye point.
SURFACES = {
    0: "right-wall",
    1: "left-wall",
    2: None,  # "ceiling" or "floor", filled in from --corner
}


def others(ax):
    return [a for a in (0, 1, 2) if a != ax]


# ---------------------------------------------------------------- the maze --

def carve_maze(n, rng):
    """Return the set of voxels removed from an M^3 cube (M = 2n + 1).

    The three outward faces (layer M-1 on each axis) share one maze: an
    n x n grid of cells per face, joined to the neighbouring face across
    each of the three visible edges, so corridors wrap around the cube.
    """
    top = 2 * n  # index of the outer voxel layer
    cells = []
    for ax in (0, 1, 2):
        u, v = others(ax)
        for a in range(n):
            for b in range(n):
                c = [0, 0, 0]
                c[ax], c[u], c[v] = top, 2 * a + 1, 2 * b + 1
                cells.append(tuple(c))

    nbrs = {c: [] for c in cells}

    def link(c1, c2, wall):
        nbrs[c1].append((c2, wall))
        nbrs[c2].append((c1, wall))

    # neighbours inside a face
    for c in cells:
        ax = c.index(top)
        for w in others(ax):
            c2 = list(c)
            c2[w] += 2
            if c2[w] < top:
                wall = list(c)
                wall[w] += 1
                link(c, tuple(c2), tuple(wall))

    # neighbours across the three visible cube edges
    for ax1 in (0, 1, 2):
        for ax2 in range(ax1 + 1, 3):
            ax3 = 3 - ax1 - ax2
            for m in range(n):
                c1, c2, edge = [0] * 3, [0] * 3, [0] * 3
                c1[ax1], c1[ax2], c1[ax3] = top, top - 1, 2 * m + 1
                c2[ax2], c2[ax1], c2[ax3] = top, top - 1, 2 * m + 1
                edge[ax1], edge[ax2], edge[ax3] = top, top, 2 * m + 1
                link(tuple(c1), tuple(c2), tuple(edge))

    # recursive backtracker -> long, winding corridors
    carved = set(cells)
    start = rng.choice(cells)
    seen = {start}
    stack = [start]
    while stack:
        c = stack[-1]
        options = [(c2, w) for c2, w in nbrs[c] if c2 not in seen]
        if not options:
            stack.pop()
            continue
        c2, wall = rng.choice(options)
        seen.add(c2)
        carved.add(wall)
        stack.append(c2)
    return carved


# ------------------------------------------------------------ the geometry --

def visible_faces(n, carved, size, tones, recess, ao, gradient):
    """All exposed outward faces, back to front, as (polygon_mm, rgb)."""
    M = 2 * n + 1
    c = size / M

    def solid(v):
        return all(0 <= v[i] < M for i in range(3)) and v not in carved

    faces = []
    voxels = [(i, j, k) for i in range(M) for j in range(M) for k in range(M)]
    # Eye is beyond the cube on every axis, so a voxel can only be hidden by
    # voxels with larger coordinates: drawing by ascending i+j+k is exact.
    voxels.sort(key=sum)
    diag = M * math.sqrt(2)
    for v in voxels:
        if not solid(v):
            continue
        for ax in (0, 1, 2):
            air = list(v)
            air[ax] += 1
            if solid(tuple(air)):
                continue
            u, w = others(ax)
            plane = v[ax] + 1
            quad = []
            for du, dw in ((0, 0), (1, 0), (1, 1), (0, 1)):
                p = [0.0, 0.0, 0.0]
                p[ax] = plane * c
                p[u] = (v[u] + du) * c
                p[w] = (v[w] + dw) * c
                quad.append(tuple(p))

            # shading: flat tone per orientation; channel floors darker;
            # a little ambient occlusion from neighbouring blocks; a soft
            # falloff away from the cube's front corner. Channel side walls
            # keep their orientation's full tone so they always contrast
            # with the block tops around them.
            side_wall = any(v[b] == M - 1 for b in (u, w))
            shade = 1.0 if (plane == M or side_wall) else recess
            blockers = 0
            for a in (u, w):
                for s in (-1, 1):
                    q = list(air)
                    q[a] += s
                    blockers += solid(tuple(q))
            shade *= 1.0 - ao * blockers
            centre = [(v[i] + 0.5) for i in range(3)]
            centre[ax] = plane
            dist = math.dist(centre, (M, M, M)) / diag
            shade *= 1.0 - gradient * dist
            rgb = tuple(max(0, min(255, round(ch * shade))) for ch in tones[ax])
            faces.append((quad, rgb))
    return faces


def project_to_surface(poly, eye, ax):
    """Central projection from the eye onto the plane coord[ax] == 0."""
    out = []
    for p in poly:
        t = eye[ax] / (eye[ax] - p[ax])
        out.append(tuple(eye[i] + t * (p[i] - eye[i]) for i in range(3)))
    return out


def clip_halfspace(poly, axis):
    """Sutherland-Hodgman: keep the part of poly with coord[axis] >= 0."""
    if not poly:
        return poly
    out = []
    prev = poly[-1]
    for cur in poly:
        pin, cin = prev[axis] >= 0, cur[axis] >= 0
        if cin != pin:
            t = prev[axis] / (prev[axis] - cur[axis])
            out.append(tuple(prev[i] + t * (cur[i] - prev[i]) for i in range(3)))
        if cin:
            out.append(cur)
        prev = cur
    return out


def surface_frame(ax, sz):
    """(R, U) unit vectors, in local coords, for sticker x-right / y-up.

    Chosen so each sticker reads un-mirrored when looked at from inside the
    room, and so the three tile as an L-shaped net around the corner point.
    sz = -1 for a ceiling corner (local d points down), +1 for a floor corner.
    """
    up = (0, 0, -1) if sz < 0 else (0, 0, 1)  # world up, in local coords
    if ax == 0:      # right wall
        return (0, 1, 0), up
    if ax == 1:      # left wall
        return (-1, 0, 0), up
    # ceiling sits above the left wall in the net, floor sits below it
    return (-1, 0, 0), ((0, 1, 0) if sz < 0 else (0, -1, 0))


def to_sticker_xy(p, ax, sz, size):
    R, U = surface_frame(ax, sz)
    r = sum(p[i] * R[i] for i in range(3))
    u = sum(p[i] * U[i] for i in range(3))
    x = r + (size if min(R) < 0 else 0)
    y = -u + (size if max(U) > 0 else 0)
    return x, y


# ------------------------------------------------------------------- SVG ----

def hexcol(rgb):
    return "#%02x%02x%02x" % rgb


def path_d(pts, ox=0.0, oy=0.0):
    head, *rest = pts
    s = "M%.2f %.2f" % (head[0] + ox, head[1] + oy)
    s += "".join("L%.2f %.2f" % (x + ox, y + oy) for x, y in rest)
    return s + "Z"


def paths_svg(polys, ox=0.0, oy=0.0, seam=0.25):
    # Each polygon is stroked in its own colour so anti-aliasing never shows
    # hairline gaps between neighbours.
    return "\n".join(
        '<path fill="%s" stroke="%s" d="%s"/>' % (hexcol(rgb), hexcol(rgb), path_d(pts, ox, oy))
        for pts, rgb in polys
    ) if polys else ""


def svg_doc(w, h, body, units="mm", title=""):
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<svg xmlns="http://www.w3.org/2000/svg" width="{w:g}{u}" height="{h:g}{u}" '
        'viewBox="0 0 {w:g} {h:g}">\n<title>{t}</title>\n{b}\n</svg>\n'
    ).format(w=w, h=h, u=units, b=body, t=title)


def art_group(polys, ox=0.0, oy=0.0, seam=0.25):
    return (
        '<g stroke-width="%g" stroke-linejoin="round">\n%s\n</g>'
        % (seam, paths_svg(polys, ox, oy))
    )


# ------------------------------------------------------------------- main ---

def parse_rgb(s):
    s = s.strip().lstrip("#")
    return tuple(int(s[i:i + 2], 16) for i in (0, 2, 4))


def main():
    here = Path(__file__).resolve().parent
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--size", type=float, default=300, help="cube edge = sticker edge, in mm (default 300)")
    ap.add_argument("--cells", type=int, default=7, help="maze cells along each cube edge (default 7)")
    ap.add_argument("--seed", type=int, default=2025, help="maze random seed")
    ap.add_argument("--corner", choices=("ceiling", "floor"), default="ceiling")
    ap.add_argument("--view-distance", type=float, default=900,
                    help="eye point = this many mm out from each wall and from the ceiling/floor "
                         "(i.e. on the corner's diagonal). Default 900")
    ap.add_argument("--eye", type=str, default=None,
                    help="explicit eye point 'from_right_wall,from_left_wall,from_ceiling_or_floor' in mm; "
                         "overrides --view-distance")
    ap.add_argument("--colors", type=str, default="efeeea,8e8d88,c2c1bc",
                    help="hex tones for the faces that look away from the right wall, the left wall, "
                         "and the ceiling/floor")
    ap.add_argument("--out", type=Path, default=here / "svg")
    args = ap.parse_args()

    size, n = args.size, args.cells
    sz = -1 if args.corner == "ceiling" else 1
    SURFACES[2] = args.corner
    if args.eye:
        eye = tuple(float(t) for t in args.eye.split(","))
    else:
        eye = (args.view_distance,) * 3
    if min(eye) <= size:
        raise SystemExit("the eye point must be farther than --size from all three surfaces")
    tones = [parse_rgb(t) for t in args.colors.split(",")]

    rng = random.Random(args.seed)
    carved = carve_maze(n, rng)
    faces = visible_faces(n, carved, size, tones, recess=0.72, ao=0.05, gradient=0.10)

    # one sticker per surface
    stickers = {ax: [] for ax in (0, 1, 2)}
    for quad, rgb in faces:
        for ax in (0, 1, 2):
            poly = project_to_surface(quad, eye, ax)
            for other in others(ax):
                poly = clip_halfspace(poly, other)
            if len(poly) >= 3:
                pts = [to_sticker_xy(p, ax, sz, size) for p in poly]
                # drop slivers that only touch the corner line
                area = 0.5 * abs(sum(pts[i - 1][0] * pts[i][1] - pts[i][0] * pts[i - 1][1]
                                     for i in range(len(pts))))
                if area > 1e-4:
                    stickers[ax].append((pts, rgb))

    args.out.mkdir(parents=True, exist_ok=True)
    names = {}
    for ax, polys in stickers.items():
        name = "sticker-%s.svg" % SURFACES[ax]
        names[ax] = name
        title = "Maze cube corner sticker: %s (%g mm)" % (SURFACES[ax].replace("-", " "), size)
        (args.out / name).write_text(svg_doc(size, size, art_group(polys), title=title))

    write_layout(args.out / "layout.svg", stickers, size, sz, eye, args)
    write_view(args.out / "view.svg", faces, eye, size, sz)

    print("maze %dx%d per face, cube %g mm, eye %s mm, %s corner" % (n, n, size, eye, args.corner))
    for ax in (0, 1, 2):
        print("  %-26s %5d shapes" % (names[ax], len(stickers[ax])))
    print("  layout.svg, view.svg ->", args.out)


def write_layout(path, stickers, size, sz, eye, args):
    """The three stickers as an unfolded net, with labels and the corner dot."""
    m = 30.0  # margin for labels, mm
    S = size
    if sz < 0:   # ceiling above the left wall, right wall beside the left wall
        pos = {2: (0, 0), 1: (0, S), 0: (S, S)}
    else:        # left and right walls side by side, floor below the left wall
        pos = {1: (0, 0), 0: (S, 0), 2: (0, S)}
    corner = (S, S)  # the one point all three squares share, in both layouts
    W, H = 2 * S + 2 * m, 2 * S + 2 * m
    body = []
    fs = max(5.0, S / 22)
    for ax, (x, y) in pos.items():
        ox, oy = x + m, y + m
        body.append(art_group(stickers[ax], ox, oy))
        body.append('<rect x="%.2f" y="%.2f" width="%g" height="%g" fill="none" stroke="#e0007a" '
                    'stroke-width="0.4" stroke-dasharray="3 2"/>' % (ox, oy, S, S))
    for ax, (x, y) in pos.items():
        label = SURFACES[ax].replace("-", " ").upper()
        cx, cy = x + m + S / 2, y + m + S / 2
        body.append('<text x="%.2f" y="%.2f" font-family="Helvetica, Arial, sans-serif" font-size="%.1f" '
                    'font-weight="700" fill="#e0007a" text-anchor="middle" dominant-baseline="middle" '
                    'opacity="0.85">%s</text>' % (cx, cy, fs, label))
    cx, cy = corner[0] + m, corner[1] + m
    body.append('<circle cx="%.2f" cy="%.2f" r="%.1f" fill="#e0007a"/>' % (cx, cy, fs * 0.35))
    body.append('<text x="%.2f" y="%.2f" font-family="Helvetica, Arial, sans-serif" font-size="%.1f" '
                'fill="#e0007a" text-anchor="start">&#8592; room corner</text>'
                % (cx + fs * 0.7, cy + (fs * 1.6 if sz < 0 else -fs * 0.9), fs * 0.8))
    note = ("Cut on the dashed lines. The dot goes into the corner. Eye point: %g / %g / %g mm "
            "out from the right wall / left wall / %s." % (eye[0], eye[1], eye[2], args.corner))
    body.append('<text x="%.2f" y="%.2f" font-family="Helvetica, Arial, sans-serif" font-size="%.1f" '
                'fill="#555">%s</text>' % (m, H - m / 3, fs * 0.55, note))
    path.write_text(svg_doc(W, H, "\n".join(body), title="Maze cube corner stickers: layout"))


def write_view(path, faces, eye, size, sz):
    """Render what the eye sees: room corner + cube, perspective projection."""
    def world(p):
        return (p[0], p[1], sz * p[2])

    E = world(eye)
    f = [-e for e in E]
    fl = math.sqrt(sum(c * c for c in f))
    f = [c / fl for c in f]
    up = (0, 0, 1)
    r = [f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]
    rl = math.sqrt(sum(c * c for c in r))
    r = [c / rl for c in r]
    u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]]

    def proj(p):
        w = world(p)
        v = [w[i] - E[i] for i in range(3)]
        z = sum(v[i] * f[i] for i in range(3))
        return (sum(v[i] * r[i] for i in range(3)) / z, -sum(v[i] * u[i] for i in range(3)) / z)

    W = 1000.0
    scale = W * 0.42 / (size / math.dist(eye, (0, 0, 0)) * 1.25)

    def tr(pt):
        return (W / 2 + pt[0] * scale, W / 2 + pt[1] * scale)

    body = ['<rect width="%g" height="%g" fill="#f4f2ee"/>' % (W, W)]
    # the three room surfaces, faintly, out to a few cube sizes
    L = size * 4
    walls = {
        0: [(0, 0, 0), (0, L, 0), (0, L, L), (0, 0, L)],
        1: [(0, 0, 0), (L, 0, 0), (L, 0, L), (0, 0, L)],
        2: [(0, 0, 0), (L, 0, 0), (L, L, 0), (0, L, 0)],
    }
    wall_tone = {0: "#ebe8e2", 1: "#e3e0da", 2: "#f7f6f3"}
    for ax in (2, 0, 1):
        pts = [tr(proj(p)) for p in walls[ax]]
        body.append('<path fill="%s" d="%s"/>' % (wall_tone[ax], path_d(pts)))
    for ax in (0, 1, 2):
        end = [0, 0, 0]
        end[ax] = L
        a, b = tr(proj((0, 0, 0))), tr(proj(end))
        body.append('<line x1="%.2f" y1="%.2f" x2="%.2f" y2="%.2f" stroke="#cfcac0" stroke-width="2"/>'
                    % (a[0], a[1], b[0], b[1]))
    polys = [([tr(proj(p)) for p in quad], rgb) for quad, rgb in faces]
    body.append(art_group(polys, seam=0.6))
    path.write_text(svg_doc(W, W, "\n".join(body), units="px", title="Maze cube: view from the eye point"))


if __name__ == "__main__":
    main()
