# Parts

All sizes are in voxels; one voxel is 0.1 Blender units (`V`). Read the code for the exact arguments; this is the map.

## `blender/voxel.py` — grids and meshes

- `Pal({name: "#rrggbb" or ("#rrggbb", emission)})` — the palette (`kit.PAL` is the shared one; add colours there).
- `Grid(pal, (x, y, z))` with `box(...)`, `set(...)` — a part is drawn into a grid.
- `mesh_object(name, grid, pal, offset, voxel, pass_index, pivot=None, jitter=0.07, clip=None, emit=True)` — one Blender object
  with only exposed faces. `emit=False` for anything that never glows (see the render rule in SKILL.md). `pivot` for parts that
  rotate (doors, swaying crowns, laundry).

## `blender/kit.py` — builders (each returns a grid, or a dict of grids for animated parts)

| Group | Builders |
|---|---|
| Ground | `ground(size, zmin, top, top_mat, sub_mat, wall_cols)` (a floating block with soil layers and retaining walls from a height map), `rock_mass(L, D, H, hole, profile)` (stone outcrop, optional arch tunnel) |
| Track | `rails(length, skip=...)`, `tram(open_door, animated)` (36 long; body, glass, under, lights, pantograph, doors) |
| Street | `lamp_post(h, arm)`, `signal(h)` (crossing lamps), `pole(h)`, `wire(p0, p1, sag)`, `stop_sign()`, `vending()`, `post_box()`, `bench(length)`, `bin_()`, `crates()`, `pots(n)`, `bicycle()`, `planter(w, d)` |
| Buildings | `house(w, d, wall_h, roof_h, wall, roof, win_cols, lit, two_floors, door_x, toggle)`, `hut(L, D, wall_h)`, `tower(w, shaft, bell)`, `balcony(w, laundry)` |
| Plants | `cherry(R, trunk_h, split)` (crowns as separate clumps when `split`, so they sway), `bush(w, d, h, col, dots)` |
| Cloth | `laundry(w, split)` |
| People and animals | `person(coat, pants, hair, skin, extra, long_coat)` (4×2×7; extras: hat, bag, scarf, pack), `walker(...)` (the rigid hopping figure, one per facing), `cat()` |
| Sky | `moon(r)` |

`tram_stop.py` holds the scene-level helpers worth copying: `top_map` and `ground_part` (terraces), `put` (place a part with its
id), `cam_setup` and `center_target` (camera, lattice snap, centring), `sky_and_sea`, `lighting`, `hop_state` and
`walkers_state` (hopping people along paths), `door_step`, `blink`, `animate`, `timeline`.

## `blender/particles.py` — wind and particles

- `wind(f, x, y)`, `lean(f, x, y)` — the one wind (three sines with periods 192, 96 and 64, a gust that travels along
  `WIND_DIR`). Everything that sways reads it.
- `swarm(kind, count, region, pal, seed, voxel, pass_index, bounds)` → `Swarm`; call `.update(f)` every frame.
- `KINDS`: `blossom` (used), `snow`, `leaf`, `spark` (entries exist, not yet seen in a video). A new kind is one entry.
- `LOOP = 576` is the loop length the periods are checked against; a scene of another length changes it there.

## `sound.py` — sound effects

- `KINDS`: `crossing_bell`, `tram_bell`, `door_open`, `door_close` (hits), `waves`, `wind` (beds), `wheels` (follows the
  timeline's `tram_speed`). A new kind is one entry (forms: hit, bed, follow; see the module docstring).
- The scene file's `"sound"` section maps timeline events to kinds (`start`, `repeat` every period, `continuous`).

## Output

- `pixel.py` — still (`<render> --ids <I.png> --scene`) or video (`--seq --ids-dir --scene --audio`): grades the diorama apart
  from the background, puts the code panel under it, muxes the sound. `--palette` and the 360 px pixel-art path are options
  that the tram stop does not use.
- `encode.SceneCodePanel` — the scene file's `"panel"`: `segments` (found by their first line's text), `live` (event → line
  text, tag, delay, hold), `fixed`.
