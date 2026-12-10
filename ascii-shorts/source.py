"""① Source: scene spec -> background plate + transparent hero, generated with OpenAI.

The light spec goes into both prompts so the two images agree. The palette and
environment go into the background only: environment words in the hero prompt
make gpt-image-2.6-flare paint a background and break transparency.
"""
import argparse, base64, datetime, json, os, pathlib, urllib.request
import concurrent.futures as cf

ROOT = pathlib.Path(__file__).resolve().parent
STYLE = ("Anime background art, cel shading with flat color regions and crisp hard-edged shadow shapes, "
         "clean confident line art, limited palette.")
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
          f"and no animals in it. {STYLE} Lighting: {spec['light']}. Palette: {spec['palette']}. "
          "Vertical composition. No text, no letters, no people, no logos, no real landmarks.")
    fg = (f"{hero['subject']}, {hero['view']}. Isolated subject with nothing around it: no environment, "
          f"no water, no plants, no ground, no cast shadow. {STYLE} Lighting: {spec['light']}. No text.")
    return bg, fg


def generate(model, prompt, size, transparent, out):
    body = {"model": model, "prompt": prompt, "size": size, "quality": "medium", "output_format": "png"}
    if transparent:
        body["background"] = "transparent"
    req = urllib.request.Request("https://api.openai.com/v1/images/generations", data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {api_key()}", "Content-Type": "application/json"})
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
    bg_prompt, hero_prompt = prompts(spec)
    jobs = [(BG_MODEL, bg_prompt, "1024x1536", False, work / "background.png"),
            (HERO_MODEL, hero_prompt, "1024x1024", True, work / "hero.png")]
    jobs = [j for j in jobs if a.force or not j[-1].exists()]
    with cf.ThreadPoolExecutor(2) as ex:
        for f in cf.as_completed([ex.submit(generate, *j) for j in jobs]):
            print(f.result())
    (work / "source.json").write_text(json.dumps({
        "scene": spec_path.name, "ai_generated": True,
        "generated_at": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "background": {"model": BG_MODEL, "prompt": bg_prompt},
        "hero": {"model": HERO_MODEL, "prompt": hero_prompt},
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
