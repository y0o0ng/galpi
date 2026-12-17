"""Picture entry command, stage P1: one command from a (generated) picture to a work folder of masks, perspective and light.

    nice -n 19 .venv/bin/python picture.py specs/<name>.json [--force] [--dry]      ->  work/<name>/

Spec (json):
    {"name": "pond",                       work folder name (default: the spec file's stem)
     "size": [1080, 1440],                 frame size (default 1080x1440)
     "picture": {"prompt": "...", "light": "...", "palette": "..."}      generate it (gpt-image-2, like source.code_prompts)
             or {"file": "path/to/picture.png"}                          use this picture
     "camera": {"pitch": 55, "fov": 40},   optional; degrees below the horizon at mid-frame. Asked for in the prompt and
                                           turned into the perspective (water.perspective_from_angle)
     "crop_top": null,                     optional; row of the scaled picture where the frame starts (default: centre crop)
     "material": "path or null",           optional: reuse this material map instead of editing the picture
     "unlit": "path or null",              optional: reuse this unlit edit instead of editing the picture
     "water": ["sea"],                     material names (materials.PALETTE) that are water
     "round": ["foliage"],                 material names that hold round things (pads, stones) to measure the slant from
     "ai_generated": true,                 optional: declare given files as AI made (generated/edited ones always count)
     "gen_size": "1024x1536"}              optional: image model size

Steps (each is skipped when its output exists, unless --force; --dry prints the calls and makes none):
  1 picture.png       generated, or copied from the file
  2 material.png      model edit of the picture into a flat colour map (or the given file); then, at frame size, every
                      pixel snapped to materials.PALETTE and cleaned -> materials.png (style ids, uint8), materials-preview.png
  3 unlit.png         model edit of the picture without the light (or the given file)
  4 perspective.json  from the camera (angle) and always measured on the `round` masks; the chosen one is "angle" if a
                      camera is given, else "measured", else "flat". Warns if q disagrees by more than 10%.
  5 light.npz         water.split_light(lit, unlit, water, not water): X, trusted, glare, base, Mn (+ light.png, trusted.png,
                      base.png, glare.png)
  6 picture.json      what was made: models, prompts, the AI flag, the time
picture.png, material.png and unlit.png are the raw images of the model (framing untouched); the frame crop is applied when
they are read, so all of them use the same scale and crop.
"""
import argparse
import datetime
import json
import pathlib
import shutil
import sys

import numpy as np
from PIL import Image, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "svg"))
import source  # noqa: E402
import materials  # noqa: E402
import water  # noqa: E402

# same as svg/koi_swim.py LIGHT_SPLIT (the M8 split: luminance ratio, the additive rest in the sun's hue)
LIGHT_SPLIT = dict(ratio="lum", lum_floor=0.10, tint=(0.0, 1.35), res_hue="sun")
Q_WARN = 0.10
GEN_SIZE = "1024x1536"

UNLIT_PROMPT = (
    "Edit this picture to remove the light and keep everything else. Keep the exact same composition, framing, every "
    "object, its shape, size and position, the colours of every surface, and the same art style. Remove only the lighting: "
    "no direct sunlight, no glare, no bright light patterns (caustics) on any surface, no sparkles or glints, no rim "
    "light. Keep the shadows that give objects their form. Light the whole scene with soft, even, overcast daylight.")


# ------------------------------------------------------------------ spec
def parse_spec(spec, stem="picture"):
    """Validate and fill in a spec dict. Raises ValueError with what is wrong."""
    s = dict(spec)
    s.setdefault("name", stem)
    s["size"] = tuple(int(v) for v in s.get("size", (1080, 1440)))
    if len(s["size"]) != 2 or min(s["size"]) <= 0:
        raise ValueError("size must be [width, height]")
    pic = s.get("picture")
    if not isinstance(pic, dict) or (("file" in pic) == ("prompt" in pic)):
        raise ValueError('picture must be {"file": ...} or {"prompt": ..., "light": ..., "palette": ...} (exactly one of them)')
    if "prompt" in pic:
        for k in ("light", "palette"):
            pic.setdefault(k, "")
    cam = s.get("camera")
    if cam is not None:
        if "pitch" not in cam:
            raise ValueError("camera needs pitch")
        cam.setdefault("fov", 40)
    s.setdefault("crop_top", None)
    s["material"] = s.get("material") or None
    s["unlit"] = s.get("unlit") or None
    for k in ("water", "round"):
        s[k] = list(s.get(k) or [])
        for m in s[k]:
            if m not in materials.PALETTE:
                raise ValueError(f"{k}: {m!r} is not a material name {sorted(materials.PALETTE)}")
    if not s["water"]:
        raise ValueError("water needs at least one material name")
    s.setdefault("gen_size", GEN_SIZE)
    return s


def picture_prompt(spec):
    """The generation prompt, built like source.code_prompts (shared style and treatment) plus the camera sentence."""
    p = spec["picture"]
    cam = spec.get("camera")
    view = (f" Seen from above at about {cam['pitch']:g} degrees below the horizon, the far edge at the top of the frame."
            if cam else "")
    pal = f" Palette: {p['palette']}." if p.get("palette") else ""
    return (f"{p['prompt']}{view} {source.STYLE} {source.TREAT} Lighting: {p['light']}.{pal} "
            "Vertical composition. No text, no letters, no logos.")


# ------------------------------------------------------------------ images
def frame_crop(im, size, crop_top=None):
    """Scale to cover the frame (the width for a taller picture), keep the left/right centre, crop rows from crop_top
    (default centre). Same resize as svg/pond_bg.load_bg."""
    W, H = size
    s = max(W / im.width, H / im.height)
    im = im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS)
    l = (im.width - W) // 2
    t = (im.height - H) // 2 if crop_top is None else int(crop_top)
    t = max(0, min(t, im.height - H))
    return im.crop((l, t, l + W, t + H))


def minmax(m, r, mx):
    return water.minmax(m, r, mx)


def snap_material(im, size, crop_top=None):
    """The material map at frame size: every pixel to the nearest colour of materials.PALETTE (not per cell), then the id
    map smoothed by a 5x5 mode filter (kills specks and slivers). Returns (ids uint8 in materials.STYLES, preview RGB uint8)."""
    a = np.asarray(frame_crop(im.convert("RGB"), size, crop_top), np.float32) / 255
    names = list(materials.PALETTE)
    pal = np.array([materials.PALETTE[k] for k in names], np.float32)
    lab = np.zeros(a.shape[:2], np.uint8)
    best = np.full(a.shape[:2], np.inf, np.float32)
    for i, c in enumerate(pal):                                   # one palette colour at a time: no (H, W, 7, 3) array
        d = np.linalg.norm(a - c, axis=-1)
        lab = np.where(d < best, i, lab)
        best = np.minimum(best, d)
    ids = np.array([materials.STYLES.index(k) for k in names], np.uint8)[lab]
    ids = np.asarray(Image.fromarray(ids).filter(ImageFilter.ModeFilter(5)))
    prev = np.zeros(ids.shape + (3,), np.uint8)
    for k, c in materials.PALETTE.items():
        prev[ids == materials.STYLES.index(k)] = (np.array(c) * 255).astype(np.uint8)
    return ids, prev


def material_mask(ids, names):
    """A clean boolean mask of the materials `names`: open (kills specks, thin slivers) then close (fills pinholes),
    the same cleaning pond_bg.load_mask does."""
    m = np.isin(ids, [materials.STYLES.index(n) for n in names])
    m = minmax(minmax(m, 2, False), 2, True)
    return minmax(minmax(m, 3, True), 3, False)


def flat_perspective():
    return dict(s0=1.0, s1=0.0, q0=1.0, q1=0.0)


def choose_perspective(angle, measured):
    """-> ("angle" | "measured" | "flat", cfg)."""
    if angle is not None:
        return "angle", angle
    if measured is not None:
        return "measured", measured
    return "flat", flat_perspective()


def q_disagreement(a, b, H, rows=(0.0, 0.5, 1.0)):
    """Largest relative difference of the squash q between two fits, at the given fractions of the frame height."""
    return max(abs((a["q0"] + a["q1"] * y * H) / (b["q0"] + b["q1"] * y * H) - 1) for y in rows)


# ------------------------------------------------------------------ the run
def _say(*a):
    print(*a, flush=True)


def _need(path, force):
    return force or not path.exists()


def run(spec, work, force=False, dry=False, root=None):
    """Run the steps for a parsed spec into the work folder. Returns the picture.json dict (or None when dry)."""
    root = pathlib.Path(root or ".")
    work = pathlib.Path(work)
    W, H = spec["size"]
    rec_path = work / "picture.json"
    rec = json.loads(rec_path.read_text()) if rec_path.exists() else {}
    called = False
    if not dry:
        work.mkdir(parents=True, exist_ok=True)
    pic_p, mat_p, unl_p = work / "picture.png", work / "material.png", work / "unlit.png"
    gen_size = spec["gen_size"]

    def stage(path, label, given, make, model, prompt, edit_of=None):
        """One image step. given: a file path to copy, or None to call the model through make()."""
        nonlocal called
        if not _need(path, force):
            _say(f"[skip] {label}: {path.name} exists")
            return True
        if given:
            _say(f"[copy] {label}: {given} -> {path}")
            if not dry:
                shutil.copyfile(root / given, path)
                rec[label] = {"origin": "given file", "file": str(given)}
            return True
        _say(f"[call] {label}: {model} {'edit of ' + edit_of if edit_of else 'generate'} {gen_size}\n       prompt: {prompt}")
        if dry:
            return False
        make()
        called = True
        rec[label] = {"origin": "generated" if not edit_of else "edited", "model": model, "prompt": prompt,
                      **({"edit_of": edit_of} if edit_of else {})}
        return True

    # 1 picture
    pic = spec["picture"]
    prompt = picture_prompt(spec) if "prompt" in pic else None
    stage(pic_p, "picture", pic.get("file"), lambda: source.generate(source.BG_MODEL, prompt, gen_size, False, pic_p),
               source.BG_MODEL, prompt)
    # 2 material, 3 unlit (edits of the raw picture)
    raw = lambda: Image.open(pic_p).convert("RGB")
    stage(mat_p, "material", spec["material"], lambda: source.edit(source.BG_MODEL, materials.MATERIAL_PROMPT, raw(), mat_p, gen_size),
                 source.BG_MODEL, materials.MATERIAL_PROMPT, "picture")
    stage(unl_p, "unlit", spec["unlit"], lambda: source.edit(source.HERO_MODEL, UNLIT_PROMPT, raw(), unl_p, gen_size),
                 source.HERO_MODEL, UNLIT_PROMPT, "picture")
    if dry:
        _say("[dry] nothing was called or written; the steps after the images (masks, perspective, light) run on the files above")
        return None

    # material ids at frame size
    ids_p = work / "materials.png"
    if _need(ids_p, force) or not (work / "materials-preview.png").exists():
        _say("[make] materials.png")
        if not dry:
            ids, prev = snap_material(Image.open(mat_p), (W, H), spec["crop_top"])
            Image.fromarray(ids).save(ids_p)
            Image.fromarray(prev).save(work / "materials-preview.png")
    else:
        _say("[skip] materials.png exists")
    ids = np.asarray(Image.open(ids_p)) if ids_p.exists() else None
    wmask = material_mask(ids, spec["water"]) if ids is not None else None

    # 4 perspective
    per_p = work / "perspective.json"
    if _need(per_p, force):
        _say("[make] perspective.json")
        cam = spec.get("camera")
        ang = water.perspective_from_angle(cam["pitch"], H, cam["fov"]) if cam else None
        meas, rep = None, dict(n=0)
        if spec["round"]:
            meas, rep = water.perspective_from_round_things(material_mask(ids, spec["round"]))
        name, cfg = choose_perspective(ang, meas)
        warn = None
        if ang is not None and meas is not None:
            d = q_disagreement(ang, meas, H)
            if d > Q_WARN:
                warn = f"angle and measured disagree in q by {d * 100:.0f}% (> {Q_WARN * 100:.0f}%); using {name}"
                _say("WARNING:", warn)
        per = dict(chosen=name, cfg=cfg, angle=ang, measured=meas, measured_report=rep, warning=warn)
        per_p.write_text(json.dumps(per, indent=1))
    else:
        _say("[skip] perspective.json exists")

    # 5 light
    lp = work / "light.npz"
    if _need(lp, force):
        _say("[make] light.npz")
        lit = np.asarray(frame_crop(Image.open(pic_p).convert("RGB"), (W, H), spec["crop_top"]), np.float64) / 255
        unl = np.asarray(frame_crop(Image.open(unl_p).convert("RGB"), (W, H), spec["crop_top"]), np.float64) / 255
        L = water.split_light(lit, unl, wmask, ~wmask, None, LIGHT_SPLIT)
        np.savez_compressed(lp, X=L.X.astype(np.float32), trusted=L.trusted, glare=L.glare, base=L.base.astype(np.float32), Mn=L.Mn)
        to = lambda a: Image.fromarray(np.clip(a * 255 + 0.5, 0, 255).astype(np.uint8))
        to(np.clip(L.X[:, :, :3] / 3, 0, 1)).save(work / "light.png")
        to(np.stack([L.trusted] * 3, -1).astype(float)).save(work / "trusted.png")
        to(np.stack([L.glare] * 3, -1)).save(work / "glare.png")
        to(L.base).save(work / "base.png")
        _say(f"       untrusted share of water {L.untrusted:.3f}, Mn {np.round(L.Mn, 3)}")
    else:
        _say("[skip] light.npz exists")

    # 6 picture.json
    rec.update(scene=str(spec["name"]), size=[W, H], water=spec["water"], round=spec["round"], crop_top=spec["crop_top"],
               camera=spec.get("camera"),
               generated_at=datetime.datetime.now().astimezone().isoformat(timespec="seconds") if called or not rec.get("generated_at") else rec["generated_at"],
               ai_generated=bool(called or spec.get("ai_generated") or rec.get("ai_generated")))
    rec_path.write_text(json.dumps(rec, ensure_ascii=False, indent=2))
    _say("[make] picture.json")
    return rec


def main():
    p = argparse.ArgumentParser(description="picture -> masks, perspective, light (work/<name>/)")
    p.add_argument("spec", help="path to a spec json (see the module docstring)")
    p.add_argument("--force", action="store_true", help="redo every step even if its output exists")
    p.add_argument("--dry", action="store_true", help="print the calls and the steps, call and write nothing")
    a = p.parse_args()
    sp = pathlib.Path(a.spec)
    spec = parse_spec(json.loads(sp.read_text()), sp.stem)
    run(spec, ROOT / "work" / spec["name"], a.force, a.dry, ROOT)


if __name__ == "__main__":
    main()
