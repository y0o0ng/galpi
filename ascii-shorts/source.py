"""① Source: scene spec -> background plate + transparent hero, generated with OpenAI.
A code scene lists its own images instead (code_scene.py).

The light spec goes into both prompts so the two images agree. The palette and
environment go into the background only: environment words in the hero prompt
make gpt-image-2.6-flare paint a background and break transparency.
"""
import argparse, base64, datetime, json, os, pathlib, urllib.request
import concurrent.futures as cf

ROOT = pathlib.Path(__file__).resolve().parent
STYLE = ("Anime background art, cel shading with flat color regions and crisp hard-edged shadow shapes, "
         "clean confident line art, limited palette.")
# How to paint for the ASCII renderer (tested 2026-12-12 on three subjects, README `생성 화법`): it changes the
# painting, not the subject. Only on opaque pictures: words about what is behind the subject make the
# transparent model paint a background.
TREAT = ("Keep the scene's natural time of day and overall brightness. Light it from one clear direction with a strong "
         "key light, so every object reads as a solid volume: a distinct lit side and shadow side. Rich, finely painted "
         "detail and texture throughout. The main subject stands apart from what is behind it by a clear difference in "
         "brightness, not only in hue; rich saturated colors rather than pastel or washed-out; avoid large flat white or "
         "near-white areas.")
BG_MODEL, HERO_MODEL = "gpt-image-2", "gpt-image-2.6-flare"   # only flare does real transparency


def api_key():
    key = os.environ.get("OPENAI_API_KEY")
    if key:
        return key
    for line in (ROOT.parent / ".env").read_text().splitlines():
        if line.startswith("OPENAI_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("OPENAI_API_KEY not found")


def prompts(spec):
    hero = spec["hero"]
    bg = (f"{spec['background']}. Leave the central area open and calm as a stage, with no {hero['subject']} "
          f"and no animals in it. {STYLE} {TREAT} Lighting: {spec['light']}. Palette: {spec['palette']}. "
          "Vertical composition. No text, no letters, no people, no logos, no real landmarks.")
    fg = (f"{hero['subject']}, {hero['view']}. Isolated subject with nothing around it: no environment, "
          f"no water, no plants, no ground, no cast shadow. {STYLE} Lighting: {spec['light']}. No text.")
    return bg, fg


def code_prompts(spec):
    """A code scene: one prompt per image, each with the shared style and light. Transparent
    images go to the model that really does transparency."""
    jobs = []
    for name, im in spec["images"].items():
        t = im.get("transparent", False)
        treat = "" if t else f"{TREAT} "
        prompt = f"{im['prompt']} {STYLE} {treat}Lighting: {spec['light']}. No text, no letters, no logos."
        jobs.append((HERO_MODEL if t else BG_MODEL, prompt, im.get("size", "1024x1536"), t, name))
    return jobs


def generate(model, prompt, size, transparent, out):
    body = {"model": model, "prompt": prompt, "size": size, "quality": "medium", "output_format": "png"}
    if transparent:
        body["background"] = "transparent"
    req = urllib.request.Request("https://api.openai.com/v1/images/generations", data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {api_key()}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=400) as r:
        out.write_bytes(base64.b64decode(json.load(r)["data"][0]["b64_json"]))
    return out


def edit(model, prompt, im, out, size="1024x1536"):
    """Edit an image (the images/edits endpoint): the framing stays, so positions carry over."""
    import io, uuid
    buf = io.BytesIO(); im.save(buf, "PNG")
    b = uuid.uuid4().hex
    parts = [f'--{b}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
             for k, v in (("model", model), ("prompt", prompt), ("size", size), ("quality", "medium"), ("output_format", "png"))]
    parts.append(f'--{b}\r\nContent-Disposition: form-data; name="image"; filename="in.png"\r\nContent-Type: image/png\r\n\r\n'.encode()
                 + buf.getvalue() + b"\r\n")
    parts.append(f"--{b}--\r\n".encode())
    req = urllib.request.Request("https://api.openai.com/v1/images/edits", data=b"".join(parts),
                                 headers={"Authorization": f"Bearer {api_key()}", "Content-Type": f"multipart/form-data; boundary={b}"})
    with urllib.request.urlopen(req, timeout=400) as r:
        out.write_bytes(base64.b64decode(json.load(r)["data"][0]["b64_json"]))
    return out


def main():
    p = argparse.ArgumentParser()
    p.add_argument("scene", help="path to scenes/<name>.json")
    p.add_argument("--force", action="store_true", help="regenerate even if images exist")
    a = p.parse_args()
    spec_path = pathlib.Path(a.scene)
    spec = json.loads(spec_path.read_text())
    work = ROOT / "work" / spec_path.stem
    work.mkdir(parents=True, exist_ok=True)
    if spec.get("kind") == "code":
        jobs = [j for j in code_prompts(spec) if a.force or not (work / f"{j[-1]}.png").exists()]
        with cf.ThreadPoolExecutor(4) as ex:
            for f in cf.as_completed([ex.submit(generate, *j[:4], work / f"{j[-1]}.png") for j in jobs]):
                print(f.result())
        night = {}
        if spec.get("night") and (a.force or jobs or not (work / "night.png").exists()):
            from lightmap import still, NIGHT_PROMPT
            print(edit(HERO_MODEL, NIGHT_PROMPT, still(spec, work), work / "night.png"))
        if spec.get("night"):
            from lightmap import NIGHT_PROMPT
            night = {"night": {"model": HERO_MODEL, "edit_of": "stack", "prompt": NIGHT_PROMPT}}
        mats = {}
        if spec.get("materials"):
            from lightmap import still
            from materials import MATERIAL_PROMPT
            if a.force or jobs or not (work / "material.png").exists():
                print(edit(BG_MODEL, MATERIAL_PROMPT, still(spec, work), work / "material.png"))
            mats = {"material": {"model": BG_MODEL, "edit_of": "stack", "prompt": MATERIAL_PROMPT}}
        (work / "source.json").write_text(json.dumps({
            "scene": spec_path.name, "ai_generated": True,
            "generated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
            **{j[-1]: {"model": j[0], "prompt": j[1]} for j in code_prompts(spec)}, **night, **mats}, ensure_ascii=False, indent=2))
        return
    bg_prompt, hero_prompt = prompts(spec)
    jobs = [(BG_MODEL, bg_prompt, "1024x1536", False, work / "background.png"),
            (HERO_MODEL, hero_prompt, "1024x1024", True, work / "hero.png")]
    jobs = [j for j in jobs if a.force or not j[-1].exists()]
    with cf.ThreadPoolExecutor(2) as ex:
        for f in cf.as_completed([ex.submit(generate, *j) for j in jobs]):
            print(f.result())
    rec = {} if jobs or not (work / "source.json").exists() else json.loads((work / "source.json").read_text())
    if not rec:
        rec = {"scene": spec_path.name, "ai_generated": True,
               "generated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
               "background": {"model": BG_MODEL, "prompt": bg_prompt},
               "hero": {"model": HERO_MODEL, "prompt": hero_prompt}}
    if spec.get("materials"):
        from PIL import Image
        from materials import MATERIAL_PROMPT
        if a.force or jobs or not (work / "material.png").exists():
            print(edit(BG_MODEL, MATERIAL_PROMPT, Image.open(work / "background.png").convert("RGB"), work / "material.png"))
        rec["material"] = {"model": BG_MODEL, "edit_of": "background", "prompt": MATERIAL_PROMPT}
    (work / "source.json").write_text(json.dumps(rec, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
