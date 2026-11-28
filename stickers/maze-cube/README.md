# Maze cube corner stickers

Three square stickers that go into a room corner, one on the ceiling and one on each wall. From one spot in the room they look like a solid maze cube sticking out of the corner. From anywhere else the cube looks bent or "melting".

![The three stickers rendered on a virtual corner: from the sweet spot (left) and from two other spots](preview.jpg)

## Files

| File | What it is |
| --- | --- |
| `svg/sticker-ceiling.svg` | Ceiling square, 300 × 300 mm |
| `svg/sticker-left-wall.svg` | Square for the wall on your **left** as you face the corner |
| `svg/sticker-right-wall.svg` | Square for the wall on your **right** |
| `svg/layout.svg` | All three as an unfolded net, with cut lines, labels and the corner dot |
| `svg/view.svg` | What you should see from the sweet spot |
| `generate.py` | The generator (Python 3, standard library only) |

## Printing and installing

1. **Print at 100 % scale** (actual size). Each square is 300 mm. Matte paper or matte vinyl works best, because glare gives away the flat surface.
2. **Placement.** In `layout.svg` the pink dot marks the room corner. The corner of each square goes exactly into the room corner, with its two edges running along the corner lines. In the layout, the ceiling square's bottom edge meets the left-wall square's top edge, and the two wall squares meet along the vertical corner.
3. **Sweet spot.** The art is drawn for an eye **90 cm below the ceiling and 90 cm out from each wall**, so you're standing on the corner's diagonal and looking up at it. With a 2.5 m ceiling and 1.6 m eye height, that's about where you'd stand. If your room is different, regenerate the art (see below).

The squares are full-bleed, with no white border, so cut exactly on the edge.

## Making your own version

```bash
python3 generate.py                          # default: 300 mm cube, ceiling corner, new files in ./svg
python3 generate.py --size 190               # fits A4 / US Letter home printers
python3 generate.py --seed 7 --cells 9       # different maze, more corridors
python3 generate.py --view-distance 1000     # ceiling minus eye height, in mm
python3 generate.py --eye 1100,800,900       # off-diagonal viewing spot (mm from right wall, left wall, ceiling)
python3 generate.py --corner floor           # cube sitting in a floor corner instead
python3 generate.py --colors f2e6d8,8a6f55,c2a98d   # face tones (light, dark, mid)
```

If you scale the printed SVGs instead of regenerating them, scale the viewing distance by the same factor. For example, printing at 200 mm instead of 300 mm puts the sweet spot at 60 cm instead of 90 cm.

## How it works

`generate.py` builds a voxel cube and carves one continuous maze into its three outward faces. The corridors wrap across the cube's front edges, which gives the notched edges you can see. The cube sits in the corner with its three back faces flush against the ceiling and walls. Every visible block face is projected from the eye point onto whichever room surface lies behind it, then clipped to that surface. Because the cube's back faces touch the surfaces, each sticker is exactly a square the size of the cube's edge. Faces are drawn back to front (painter's algorithm, exact for a voxel grid seen from outside its corner). Shading is three flat tones, one per orientation, with darker channel floors and a little ambient occlusion.
