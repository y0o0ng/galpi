---
name: voxel-diorama
description: Build a looping voxel-diorama short (1080x1920, seamless loop, the scene's own code under it, synthesized sound effects) from a request or a reference image, with Blender from code. Use when asked for a new diorama scene in ascii-shorts, or to change one.
---

# Voxel diorama shorts

A small world built from voxels in Blender, from code, seen from a fixed 2:1 isometric camera; something happens in it
(an event with a beginning and an end) and it loops without a seam. Under the picture runs the scene's own timeline code,
its live line lit. The sound is synthesized from the same timeline. The first scene is the seaside tram stop
(`blender/tram_stop.py`, `scenes/tram-stop.json`, fixed as `out/tram-stop-v1.mp4`): read it before building a new one; most
of what a scene needs is already there to copy.

Everything below was tried and kept. Why each rule holds is in `AESTHETICS.md` (repo `ascii-shorts/`).

## Workflow

1. **Plan** — fill `references/plan.md` from the request or the image (an image is a reference for layout, focal colour and
   mood; you rebuild it from parts, you never paste it). Show the plan to the owner before building.
2. **Build the still** — a new `blender/<scene>.py` from parts (`references/parts.md`); render one frame at 1080x1440 and check
   it (`references/checks.md`: coverage, focal colour). Show the still before adding motion.
3. **Timeline** — one block at the top of the scene file, the events as constants in the order they happen; every motion a pure
   function of the frame; `--timeline` exports them.
4. **Motion** — review key frames at half size first (540x720, low samples), then render the whole loop once at 1080x1440.
5. **Sound** — map timeline events to kinds in the scene file; add a kind to `sound.py` only when none fits.
6. **Video** — `pixel.py --seq ... --audio ...` (no new Blender render needed for panel or sound changes).
7. **Check** — seam, shimmer, coverage, levels (`references/checks.md`); then the owner watches and listens.
8. Record what changed in `AESTHETICS.md` (rule, evidence, status) and the scene in `README.md`.

## Rules

**Camera and frame**
- Orthographic, 30° down, turned 45° (2:1). Ortho scale such that a voxel's horizontal edge is a whole number of pixels at the
  360 px reference width; snap the voxel lattice origin to a pixel corner (`tram_stop.cam_setup`).
- Portrait: build the world **upward** (a hillside, terraces, a tower) so it fills 80–90 % of the width and about 70 % of the height.
- At 30° a top face shows half its depth: make terrace tops deeper than their walls are high (walls ~7, tops 15–16 voxels) and put
  the life on the tops (paths, hedges, laundry, planters).
- One leading line across the frame (a track, a road, a stream).
- Make small things at least ~6 px on screen (people are 4×2×7 voxels); smaller props read as specks.

**Light and colour**
- Dark sky; the light comes from the scene itself (lamps as point lights landing on something, lit windows, machines, vehicles).
  Few lights, each one with a job.
- One saturated focal colour (the tram's green), with nothing standing in front of it.
- The diorama is graded apart from its background (`pixel.py` `look()`, the scene file's `"pixel": {"grade": [1.35, 1.15]}`);
  the background (sky, moon and stars, sea) stays as rendered. Output is the voxel render itself at 1080x1440.

**Motion**
- Every motion is a function of the frame number only; every period divides the loop (576 frames = 24 s at 24 fps: 192, 96,
  64, 48 …); fixed seeds; deterministic per-object hashes.
- One wind for everything that sways or drifts: `particles.wind()` / `lean()`. Particles are parts: `particles.swarm(kind, …)`,
  a new kind is one `KINDS` entry.
- Vehicles ease in and out (quadratic); doors move in whole voxel steps.
- People are single rigid figures that **hop** (walk: 12 frames per hop, 3 voxels, 1.6 high; run: 8 frames, 3.4 voxels,
  1.8 high; 22 % squash on landing); a hop lands on a new ground height.
- Things appear and disappear **behind real voxels** (a tunnel mouth, a rock, a hut). The clip plane is only a safety net.
- The loop closes on the same state with different people: someone stays (on a bench), someone else comes and goes.

**Panel and sound**
- The panel shows the scene's own timeline block, fixed (`"panel": {"fixed": true}`); only the live line lights, with a short
  tag at the right. Keep timeline comments short enough that the tag never covers them.
- Sound effects only (music is added in the app when posting). Levels are a hierarchy: bells and signals in front, doors in the
  middle, rumble, waves and wind underneath; broadband noise lower still because it sounds louder at the same number.

**Render**
- Cycles seed fixed and not animated. Parts that never glow use the no-emission material (`voxel.material(emit=False)`,
  `mesh_object(..., emit=False)`): a moving part that could emit makes Cycles redraw the whole frame's noise.

## Commands (from `ascii-shorts/`)

```
B=~/ai/blender/blender
nice -n 19 $B -b -P blender/<scene>.py -- --out work/<scene>/still.png --frame 1 --size 1080x1440 --samples 64 --passes work/<scene>/still-passes
nice -n 19 $B -b -P blender/<scene>.py -- --out work/<scene>/frames --size 1080x1440 --samples 64 --passes work/<scene>/passes
$B -b -P blender/<scene>.py -- --timeline work/<scene>/timeline.json
.venv/bin/python sound.py scenes/<scene>.json --timeline work/<scene>/timeline.json --out work/<scene>/sound.wav --report
.venv/bin/python pixel.py --seq work/<scene>/frames --ids-dir work/<scene>/passes --scene scenes/<scene>.json --audio work/<scene>/sound.wav --out out/<scene>.mp4
.venv/bin/python -m unittest discover -s tests
```

The full loop at 1080x1440 and 64 samples takes about 12 minutes; review at half size before it. Keep earlier outputs in `out/`
by renaming, never by deleting.
