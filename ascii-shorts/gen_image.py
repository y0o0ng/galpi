"""Generate a source image for an ASCII short with OpenAI gpt-image-2."""
import argparse, base64, json, os, pathlib, urllib.request

ROOT = pathlib.Path(__file__).resolve().parent

# Appended to every theme so the picture survives conversion to glyphs:
# a dark field with small, very bright light sources the renderer can animate.
COMMON = (
    "Vertical 9:16 composition, large simple shapes that read clearly at low resolution, "
    "one clear subject, cinematic painterly style. "
    "No text, no letters, no people, no logos, no real landmarks."
)
STYLES = {
    "dark": "Mostly deep dark tones with a few small, intensely bright light sources and "
            "sparkling specular highlights, strong contrast. " + COMMON,
    "bright": "Bright, airy and luminous daylight mood with clear saturated colors and soft "
              "pastel shadows, abundant sparkling specular highlights, clean contrast between "
              "the subject and the background. " + COMMON,
}

def api_key():
    key = os.environ.get("OPENAI_API_KEY")
    if key:
        return key
    for line in (ROOT.parent / ".env").read_text().splitlines():
        if line.startswith("OPENAI_API_KEY="):
            return line.split("=", 1)[1].strip().strip('"')
    raise SystemExit("OPENAI_API_KEY not found")

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--theme", required=True)
    p.add_argument("--out", required=True)
    p.add_argument("--quality", default="medium")
    p.add_argument("--style", choices=STYLES, default="dark")
    a = p.parse_args()
    body = json.dumps({
        "model": "gpt-image-2",
        "prompt": f"{a.theme}. {STYLES[a.style]}",
        "size": "1024x1536",
        "quality": a.quality,
    }).encode()
    req = urllib.request.Request(
        "https://api.openai.com/v1/images/generations", data=body,
        headers={"Authorization": f"Bearer {api_key()}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=300) as r:
        data = json.load(r)
    out = ROOT / "images" / a.out
    out.write_bytes(base64.b64decode(data["data"][0]["b64_json"]))
    print(out)

if __name__ == "__main__":
    main()
