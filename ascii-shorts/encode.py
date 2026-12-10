"""⑧ Output: the scrolling code panel under the picture, and the ffmpeg writer."""
import pathlib, re, subprocess
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent
MONO = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"
BG, HEADER = (11, 13, 18), (20, 23, 31)
COLORS = {"kw": (199, 146, 234), "num": (247, 140, 108), "str": (195, 232, 141), "com": (92, 99, 112),
          "fn": (130, 170, 255), "txt": (171, 178, 191), "gut": (70, 76, 90)}
TOKEN = re.compile(r'(?P<com>#.*)|(?P<str>"[^"]*"|\'[^\']*\')|(?P<kw>\b(?:def|return|for|in|if|else|elif|import|from|'
                   r'class|while|and|or|not|lambda|with|as|None|True|False)\b)|(?P<num>\b\d+(?:\.\d+)?\b)|'
                   r'(?P<fn>\b[a-z_]+(?=\())')


class CodePanel:
    """A real source file scrolling at a constant speed; it wraps seamlessly over the loop."""

    def __init__(self, width, height, cfg, frames):
        self.w, self.h, self.frames = width, height, frames
        self.name = cfg["source"]
        self.font = ImageFont.truetype(MONO, 17)
        self.small = ImageFont.truetype(MONO, 15)
        self.lh, self.head = 22, 40
        src = (ROOT / cfg["source"]).read_text().splitlines()[:cfg["lines"]]
        self.n = len(src)
        visible = (height - self.head) // self.lh + 2
        lines = [(i % self.n + 1, src[i % self.n]) for i in range(self.n + visible)]
        tall = Image.new("RGB", (width, len(lines) * self.lh), BG)
        d = ImageDraw.Draw(tall)
        for row, (num, text) in enumerate(lines):
            y = row * self.lh + 2
            d.text((14, y), f"{num:>3}", fill=COLORS["gut"], font=self.font)
            x, pos = 66, 0
            for m in TOKEN.finditer(text):
                x = self._run(d, x, y, text[pos:m.start()], "txt")
                x = self._run(d, x, y, m.group(), m.lastgroup)
                pos = m.end()
            self._run(d, x, y, text[pos:], "txt")
        self.tall = np.asarray(tall)

    def _run(self, d, x, y, s, kind):
        if s:
            d.text((x, y), s, fill=COLORS[kind], font=self.font)
            x += d.textlength(s, font=self.font)
        return x

    def render(self, i):
        off = round(i / self.frames * self.n * self.lh)
        body = self.tall[off:off + self.h - self.head]
        im = Image.new("RGB", (self.w, self.h), BG)
        im.paste(Image.fromarray(body), (0, self.head))
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, self.w, self.head - 1), fill=HEADER)
        d.ellipse((16, 15, 26, 25), fill=(255, 95, 86)); d.ellipse((34, 15, 44, 25), fill=(255, 189, 46))
        d.ellipse((52, 15, 62, 25), fill=(39, 201, 63))
        d.text((80, 11), self.name, fill=COLORS["txt"], font=self.small)
        d.text((self.w - 190, 11), f"frame {i + 1:04d}/{self.frames:04d}", fill=COLORS["gut"], font=self.small)
        d.line((0, 0, self.w, 0), fill=(40, 44, 56))
        return np.asarray(im)


def writer(path, w, h, fps):
    return subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}",
                             "-r", str(fps), "-i", "-", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "18",
                             "-preset", "medium", "-movflags", "+faststart", str(path)], stdin=subprocess.PIPE)
