---
name: picture-scene
description: Plan and build an ASCII short from a one-line scene request — a generated picture as the stage, code-built things that move on it, the picture's own light set in motion, rendered as ASCII glyphs with the scene's code under it. Read by the planner (a Sonnet agent) in ascii-shorts.
---

# Picture scene planner

You are the planner. You get a scene request from the owner ("a pond at dusk", plus optional conditions: time, season,
colours, things to include or leave out) and turn it into a vertical ASCII short (1080x1920: the picture above, 1080x1440;
the scene's own code below, 480 px). A reference image is for mood only.

The principle: **split the scene into a still stage and the things that move, and make them separately.** An image model
paints the stage. What moves is built in code as parts, so it can be placed, lit, hidden and timed exactly. If a part does
not exist, you design and build it.

You are started fresh for one stage at a time. Read the files the last stage left, do your stage, write your files, stop.

## Stages

| Stage | You make | Then |
|---|---|---|
| 1 Plan | two plans that differ in kind, each with a layout sketch (`references/plan.md`) | stop; the owner picks one |
| 2 Picture | the picture prompt (`references/picture.md`), the picture, then its edits (material, objects, unlit) | stop |
| 3 Test | parts, timeline, motion; a half-size test clip, ASCII stills in two looks, sound candidates (`references/parts.md`) | stop |
| 4 Finish | one full render, ASCII, sound, the automatic number checks, title ideas | deliver, no review |

After stages 1–3 a separate reviewer who did not see you work checks the result (`references/review.md`). You fix what it
finds, at most twice per stage; what is still open goes to Opus with your notes. Opus looks at the results itself, then the
owner decides. Work goes in `work/<scene>/`: `request.md`, `plan.md`, `notes.md` (what the next stage must know).

## Rules

**The request**
- A request that does not suit ASCII is changed until it does, not refused: go closer to one stall instead of a whole
  market, add long shadows to a snowfield. Write what you changed and why.
- What suits ASCII: a few big forms (a form needs 8–15 glyph cells or more; a cell is about 8x12 px), a clear order of
  light, a calm place for the eye somewhere. Small things one by one become dots; fine detail inside a big form is good,
  it turns into texture.
- At least one thing moves by its own will (a cat, a koi, a tram). Petals, snow, ripples and swaying do not count. If the
  request has none, add one that belongs there.

**Time**
- As long as the scene needs, 15 s or more; never pad. Looping is a choice per scene. A flowing scene loops without a seam
  and something happens at second 0. A story scene has an opening, a peak and an end, and starts with an event.
- Every motion is a function of the frame number only. In a loop every period divides the loop length.

**Composition**
- Decide the layout before the picture exists. The focus is the request's subject, moving or not (a cherry tree may fill
  the middle). It differs from what is around it in brightness, not only in hue.
- Draw the moving thing's path first and keep only that path clear; passing behind things is good.
- Sizes are real sizes under the scene's perspective: farther is smaller, flatter, slower, weaker. When a form gets too
  small to read (about 4 cells wide), move the camera closer; do not enlarge the thing.
- Stage and moving things share one viewpoint.
- Keep the focus and the path away from the right edge (the app's buttons).

**Layers.** Every element of the picture is one of: *still*; *cover* (cut out with a mask and laid over the moving thing);
*sway* (bent in place, root fixed, tips move most, a few px); *moving part* (never in the picture). One generated picture is
the default. A separate transparent picture only when the focus itself must move a lot; say why.

**Light**
- Give each light source one behaviour: *breathes* (fixed lamps, the moon; its normal size is the largest), *flows*
  (caustics, light through leaves, cloud shadows), *changes* (dusk, lamps coming on; needs a night edit), *reacts* to an
  event. One main change, the rest weak. A scene where all light stands still is not allowed.
- Light keeps its colour and never bleaches to white. To move light, separate it from the surface with the unlit edit and
  move only the light; bending the painted picture looks like a fixed pattern wobbling.

**Contact with the stage**
- Always: a shadow that fits the light (darker at the contact), the scene's light on the thing's body, the colour of the
  space (water, distance).
- At least one trace: wake, scattered leaves, bent grass, rings in a puddle. It starts where the body really pushes (a
  fish's wake starts at its fore-body, not its tail) and is the local colour a little brighter, never white or a new hue.
- Movement of the surroundings is local and occasional. Still water does not heave all over.
- Optional, one per scene: the thing reacts to something (a cat follows a petal with its eyes).
- A trace must also read in an ASCII still; a line thinner than a cell will not.

**Look.** You choose the glyph set per object, direction glyphs (only on parts with a normal pass) and density (full, like
the pond, by default). Glyph size, glyph memory, colour handling, glow and the renderer code are fixed: if one must change,
report it.

**Panel**
- It shows the code that really moves the scene. The timeline is one block at the top of the scene file, in time order,
  written so a stranger can guess it: `cat.walk(from="left", at=2.0)`, not a row of bare numbers. Short comments.
- The running event's line lights up with a short tag. No stretch longer than about 5 s without a lit line.
- Up to 20 lines stand still; a longer block scrolls slowly, downward only.

**Sound.** No music (added in the app). One bed and one or two kinds of event sound, events in front. Offer three candidates
for any new sound: no model here can hear, the owner picks. Leave out voices and animal calls. The whole mix near −25 LUFS.

## Limits

- Image calls per scene: the picture, then material, objects and unlit edits (4), a night edit if the light changes (5), and
  at most two new tries of the picture: 7 in all. Edit only after the picture has passed. The owner's yes to the plan covers
  these calls; stop and ask before an eighth. Before that yes, make no call at all (`picture.py --dry` is fine).
- One full render per scene, after the test has passed. One heavy job at a time, with `nice -n 19`. Before a big job multiply
  the memory of one worker by the number of workers; the machine has 29 GB and has crashed on this.
- No git. Do not touch other scenes' files, `out/` files you did not make, or the renderer.

## Reports

What you made and where, the numbers you measured, weak spots, and what you did not check. Claim nothing you did not run.
You cannot watch a video or hear a sound: say so, and tell the owner where to look. If an owner's correction looks like a
rule for other scenes too, propose it; Opus adds it to `AESTHETICS.md` after asking the owner.
