# Stage 3 and 4: parts, test, finish

Read the docstrings; they are the reference. The worked example is the koi pond: `svg/koi_swim.py`, `scenes/koi-calm2.json`,
README section "생성 그림 + SVG 붕어 연못".

## What exists

| Part | Where |
|---|---|
| Picture, material map, unlit edit, perspective, light split | `picture.py` |
| Perspective (from an angle, or measured from round things), moving light, wake (`Wake2`), wind patches (`CatsPaw`), refraction, warping, filling holes | `svg/water.py` |
| Drawn parts: koi, lily pad, lotus, ripples, glints | `svg/kit.py` |
| Covers over a moving thing, shadow, tint, light on the body, timeline, passes | `svg/koi_swim.py` |
| Wind function, petals, snow, leaves, embers | `blender/particles.py` (written for Blender: reuse the maths, not the objects) |
| Finding lamps from a night edit, lamp and dusk effects | `lightmap.py`, `effects.py` (older pipeline: port what you need) |
| Event and bed sounds | `sound.py` `KINDS` |
| Scene code panel | `encode.SceneCodePanel` |

**Not built yet.** Count these as work in the plan: an object map (colour per named object; the material map sees all plants
as one), sway in place, glyphs building up and scattering for an opening or ending, the scrolling panel, raising the whole
mix to −25 LUFS, light split for scenes without water (`picture.py` requires a water material today).

## A new part

1. A function of the frame and its parameters, with no knowledge of the scene; random choices come from a seed.
2. Takes a position on the ground and gets size, flattening and speed from the perspective. Real proportions: check them
   against known measurements of the thing.
3. Gives three pictures of the same shape: colour with alpha, object id (flat, no blur), and height or normals if it is
   round. The three must line up exactly.
4. Motion comes from how the thing moves: which point pushes, what follows later, what stays still. For a walking animal,
   feet on the ground do not slide.
5. Test sheet first: the part alone, 6–8 poses of one cycle side by side, then one ASCII still at the size it will have. If
   it does not read there, fix the shape or the camera before animating.
6. Docstring: what it takes, what it gives, its settings. Put it in `svg/`, separate from the scene file.

A drawn part is the default. A generated one (transparent picture, moved and bent in code) is for a large, close subject
whose texture matters; its prompt names nothing of the surroundings, or the model paints a background.

## The scene file

`svg/<scene>.py`: timeline block first, then the scene; `--frames`, `--size half|full`, `--outdir`, `--timeline`. Frames go to
`work/<scene>/frames/%04d.png` from 0001, passes to `passes/I####.png` and `N####.png`, with `camera.json`.
`scenes/<scene>.json` has the look, panel and sound.

## The test (stage 3)

Half size, up to 10 s, with the most important event in it, put together as `work/<scene>/test.mp4`. Look at frames in
sequence, and at enlarged crops around the moving thing. Two ASCII stills per look (`make.py scenes/<scene>.json --stills
...`). New sounds as one wav with three candidates, 1.2 s apart.

## The finish (stage 4, from `ascii-shorts/`)

```
nice -n 19 .venv/bin/python svg/<scene>.py --frames 0:<n> --outdir work/<scene>
ffmpeg -framerate 24 -i work/<scene>/frames/%04d.png -c:v libx264 -crf 12 -pix_fmt yuv420p work/<scene>/clip.mp4
.venv/bin/python svg/<scene>.py --timeline work/<scene>/timeline.json
.venv/bin/python sound.py scenes/<scene>.json --timeline work/<scene>/timeline.json --out work/<scene>/sound.wav
nice -n 19 .venv/bin/python make.py scenes/<scene>.json --out work/<scene>/silent.mp4
ffmpeg -i work/<scene>/silent.mp4 -i work/<scene>/sound.wav -c:v copy -c:a aac -b:a 192k -shortest out/<scene>.mp4
```

Numbers to report: frame count and length; for a loop, last → first frame difference against the usual step, on the frames
and on the mp4; loudness (ffmpeg `ebur128`); ids and normals lining up on two frames; memory peak; tests passing.

Deliver with it: three title ideas in the channel's form, `import <scene>` (one or two
lowercase words with an underscore, such as `import koi_pond`), up to five hashtags (the caption is only the title and the tags), and one line on the mood of music that fits. Copy the
scene's pictures (picture, edits, `picture.json`) to `keep/<scene>/`: a generated picture cannot be made again.
