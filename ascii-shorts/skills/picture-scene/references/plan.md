# Stage 1: the plan

Write `work/<scene>/plan.md` with **two plans**. They must differ in kind in at least two of: time and weather, camera, kind
of light, colours, character of the motion, loop or story. Two versions of the same picture are not two plans. Write for the
owner, in Korean, short: what they will see first, technical notes last.

For each plan:

| Item | What to write |
|---|---|
| One line | what a viewer sees |
| Changed from the request | what and why, or "nothing" |
| Focus | what it is, where, how large, why it stands out in brightness |
| Moving thing | what, why it belongs here, its path (enters → passes → leaves), real size, size on screen in px and cells at the nearest and farthest point, speed |
| Camera | degrees below the horizon, distance. The perspective part covers ground seen from above; eye level needs its own check, say so |
| Frame and calm place | what stands at the edges, where the eye rests |
| Layers | every element: still / cover / sway / moving part |
| Light | each source: direction, colour, behaviour; which one is the main change |
| Contact | shadow, light on the body, colour of the space; the trace: where it starts, which way it goes, its colour; a reaction, if any |
| Time | length, loop or story, what happens at second 0, events with their seconds |
| Look | glyph set per object, density |
| Panel | the timeline block as it would appear, in readable code |
| Sound | bed, event sounds; which exist in `sound.py`, which are new |
| Parts | which exist, which must be built, the hardest one and how you would build it |
| Risks | what may fail, and how stage 3 will show it |

**Layout sketch**: one PNG per plan (`work/<scene>/sketch-a.png`, `sketch-b.png`, 540x960, Pillow or SVG): flat shapes in
about the planned brightness, the moving thing at true size at three points of its path, the path as an arrow, the light's
direction, the panel area below. It is for judging the layout, not a drawing. Open it and look at it before you hand it in.

Check before you stop: work the sizes out from real measurements and the camera, do not guess them; make sure the path is
clear in the sketch; make sure something other than particles moves by itself.
