# Stage 2: the picture

`picture.py <spec>.json` (its docstring has the spec) generates the picture, edits it into a material map and an unlit
version, and works out the perspective and the light split. It adds the camera sentence, the house style and the painting
rules (`source.STYLE`, `source.TREAT`) to your prompt. Do not repeat or contradict those.

## Writing the prompt (English, in this order)

1. The place and the focus, with position and size in the frame, from the sketch.
2. The moving thing's path as an empty place: "the stone path under the tree is empty". Say that the picture has none of the
   moving things (by name), no people, and nothing caught mid-motion: no falling petals, splashes or flying birds. Whatever
   is painted there stays frozen for the whole film.
3. The elements that will cover the moving thing or sway, each a clear shape with a crisp edge. No mist, haze or steam
   across them.
4. The light: source, direction, and the effects you will move, painted plainly (caustics, patches of light through leaves,
   glare, glints).
5. The palette.

Describe the scene, not the technique: nothing about ASCII, screens or glowing letters. No names of studios or artists. Give
the things the plan needs and leave the rest to the model, or every picture comes out alike.

Run `--dry` first, read the whole prompt, then generate **only the picture**: the edits come after it has passed.

## Checking the picture (open it)

- The path is empty and nothing is frozen mid-motion. The focus is where the sketch has it, and stands out in brightness.
- The viewpoint matches the plan. When round things lie on the ground, compare the measured slant with the planned angle.
- Covers have clean edges; the light effects are there.

Failed: change the sentence that caused it and try again, at most twice. Then make the edits and check them too: same
outlines as the picture (overlay them), light gone from the unlit one, object map separating what the plan names.
