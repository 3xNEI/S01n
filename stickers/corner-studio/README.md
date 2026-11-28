# Corner Studio

A 3D living room where you try out anamorphic corner stickers before you print them. There are 500 sticker sets, from a plain shaded cube to portals that break the corner open onto the sky, the stars, an aquarium or clockwork. You can size each set up to 2 m, distort it, move around to watch the illusion lock in and fall apart, and export print-ready SVGs.

![A sample of the sets (every fifth one), seen from the sweet spot](preview.jpg)

## Using it

Open `index.html` in a browser. It's one self-contained page; it only loads three.js and the fonts from a CDN.

- **Sets:** search by name, number or family; filter by family; step through with ‹ › (or `[` `]`); or press **Surprise me**. #001 is the original maze cube, and the rest are ordered by measured intricacy.
- **Moving around:** drag to move around the corner, and scroll or pinch to step closer.
  - **Sweet spot** glides to the eye point.
  - **Wander** walks a loop through it.
  - **Reveal** outlines the flat stickers and the cube they imitate.
  - The ring at the top right shows how close you are to the sweet spot, and a ring on the floor marks where to stand.
- **Size & distort:**
  - **Sticker size** (10 cm to 2 m) resizes the printed stickers. The artwork keeps its shape, and the sweet spot moves back as they grow.
  - **Stretch:** drag any of the box's three outer corners along its corner line (or use the sliders) to stretch the box: along the left wall, along the right wall, or down the corner. A small dot appears under the pointer when a corner can be dragged. The stickers become rectangles and the artwork stretches with them, so the illusion still holds from the moved sweet spot.
  - **Depth** and **Tilt** distort the artwork: they move the viewpoint and re-project the stickers for it.
  - **Ceiling height** only changes the preview room.
- **Export:** download the three stickers and a layout sheet as true-size SVGs, either one by one or as a ZIP with a README that says where to stand.

## The 500 sets

The 13 families, from simplest to most ornate:

| Family | Sets | What they are |
| --- | --- | --- |
| Painted cubes | 35 | stripes, checks, dice, Bauhaus, op-art, harlequin |
| Mazes | 35 | one maze carved through three faces, 4×4 to 14×14 |
| Stepped blocks | 35 | pyramids of bevelled toy blocks with inlays |
| Voxel blooms | 35 | organic voxel growth out of the corner |
| Lattices | 40 | 3D trusses, some with missing beams or a caged core |
| Fractals | 35 | Menger, Mosely, Vicsek, checker and cage fractals |
| Orb piles | 35 | marbles, pearls, chrome and disco balls |
| Nested frames | 35 | cube outlines receding into the corner |
| Tiled cubes | 35 | zellige, azulejo, Delft and Iznik-style tiles in coffered, chamfered cubes |
| Crystals | 35 | crystal clusters growing out of the walls |
| Celtic knots | 50 | woven plait panels, cord-twist frames, triple spirals |
| Portals | 60 | the corner opens onto sky, sunset, stars, a galaxy, tunnels, a wormhole, a neon grid, an aquarium, a forest canopy, an infinity mirror or clockwork |
| Reliquaries | 35 | open metal cages on damask, holding a cut gem |

The original sets are hand-designed. The rest are generated from a shared pool of 24 named palettes with deterministic seeds, so every set looks the same each time.

## How it works

`generator.js` builds each set as a 3D scene in the corner's frame, with the room as the positive octant. It then projects every visible polygon from the eye point onto the ceiling and the two walls, and clips each one to the part of its surface you can actually see.

- **Objects that stick out of the corner:**
  - Voxel sets are drawn in ascending i+j+k order, which is exact for an eye beyond the grid.
  - Everything else goes through a BSP tree.
- **Portals:** their geometry sits *behind* the wall planes. It's projected the same way, then clipped to the hole's outline with an SVG `clipPath`, and the hole's frame or broken plaster is drawn on top.
- **Scaling:** scenes are built at 300 mm with the eye scaled to match. The SVG `viewBox` then maps that to any print size.
- **The original maze** reuses the maze from `../maze-cube/generate.py`. A bit-exact port of CPython's `random.Random(2025).choice` makes it come out identical.

## Files

| File | What it is |
| --- | --- |
| `generator.js` | Projection engine and the 500-set catalogue (an ES module, no dependencies) |
| `app.src.html` | The app: room, controls and export |
| `build.py` | Inlines the generator. It writes `app.html` (the body as published) and `index.html` (a complete page) |
| `preview.jpg` | Every fifth set, rendered from the sweet spot |

After editing either source file, run `python3 build.py`.
