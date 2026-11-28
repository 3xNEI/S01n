# Corner Studio

A 3D living room where you try out anamorphic corner stickers before you print them. There are 100 sticker sets, from a plain shaded cube to a jewelled reliquary. You can size each set to your own room, move around to watch the illusion lock in and fall apart, and export print-ready SVGs.

![All 100 sets, seen from the sweet spot](preview.jpg)

## Using it

Open `index.html` in a browser. It's one self-contained page; it only loads three.js and the fonts from a CDN.

- **Sets:** browse all 100, filter by family, step through them with ‹ › (or `[` `]`), or press **Surprise me**. #001 is the original maze cube; the rest are ordered by ornament.
- **Moving around:** drag to move around the corner, and scroll or pinch to step closer. **Sweet spot** glides back to the eye point. **Wander** walks a loop that passes through the sweet spot. **Reveal** outlines the three flat stickers and the cube they pretend to be. The ring at the top right shows how close you are to the sweet spot, and a ring on the floor marks where to stand.
- **Size & room:** sticker size (10 to 120 cm), ceiling height, eye height and your distance from the walls. Every change re-projects the set from the new eye point, so the preview and the export always match. The cube has to stay closer to the corner than you are, so the panel caps the size accordingly.
- **Export:** download the three stickers and a layout sheet as true-size SVGs, either one by one or as a ZIP with a README that says where to stand.

## How it works

`generator.js` builds each set as a 3D scene in the corner's frame, with the room as the positive octant and the cube's back faces flush against the ceiling and walls. It then projects every visible polygon from the eye point onto the three surfaces and clips each one to the part of its surface you can actually see.

- **Draw order:** voxel sets (mazes, sponges, blooms, blocks) are drawn in ascending i+j+k order, which is exact for an eye beyond the grid. Everything else (frames, crystals, cages, gems) goes through a BSP tree.
- **Shadows:** casters are projected along a few jittered light directions and stacked for a soft edge.
- **Scaling:** scenes are built at 300 mm with the eye scaled to match. The SVG `viewBox` then maps that to the real size, so the coordinates stay small at any print size.
- **The original maze** reuses the maze from `../maze-cube/generate.py`. The generator includes a bit-exact port of CPython's `random.Random(2025).choice`, so the maze comes out identical and can be re-projected for any room.

The ten families are painted cubes, mazes, stepped blocks, voxel blooms, fractals (Menger, Vicsek, Mosely, checker, frame), orb piles, nested frames, tiled cubes (zellige, azulejo, Delft, Iznik), crystals and reliquaries.

## Files

| File | What it is |
| --- | --- |
| `generator.js` | Projection engine and the 100-set catalogue (an ES module, no dependencies) |
| `app.src.html` | The app: room, controls and export |
| `build.py` | Inlines the generator. It writes `app.html` (the body as published) and `index.html` (a complete page) |
| `preview.jpg` | All 100 sets rendered from the sweet spot |

After editing either source file, run `python3 build.py`.
