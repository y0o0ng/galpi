"""⑤ Output: the scrolling code panel under the picture, and the ffmpeg writer."""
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


class SceneCodePanel:
    """The scene's own code in the panel, with the live line: while an event happens its line comes to the middle of the panel on an eased
    scroll and is lit (a soft band behind it, brighter text, the event's name at the right); between events the panel drifts slowly. The
    position is a pure periodic function of the frame, so the last frame leads into the first.

    cfg (the scene file's "panel"):
      segments  [{"file": path from the repo root, "from": first line's text, "to": text of the first line left out}, ...]; lines are found
                by their text, never by number; the gutter shows the real line numbers and a gap row sits between segments
      timeline  path of the json that `tram_stop.py --timeline` wrote
      fixed     true: the panel stands still with all rows centred (they must fit); only the live line's light moves
      live      {event: {"line": text of the line (a substring), "tag": label (default the event's name), "delay": frames after the event's
                start, "hold": frames it stays live (default until its end)}}; an event is live from its start until its hold is over or
                a later event begins
    """
    LEAD, FADE_IN, FADE_OUT, DRIFT = 6, 5, 12, 0.7        # frames the ease starts before the event; the band's fades; rows of the slow drift
    BAND, ACCENT, HOT = (30, 40, 62), (110, 160, 255), (236, 241, 250)

    def __init__(self, width, height, cfg, frames):
        import json
        self.w, self.h, self.frames = width, height, frames
        self.font = ImageFont.truetype(MONO, 17)
        self.small = ImageFont.truetype(MONO, 15)
        self.lh, self.head = 22, 40
        self.body = height - self.head
        self.name = cfg.get("title") or pathlib.Path(cfg["segments"][0]["file"]).name
        rows = []                                          # (line number or None, text)
        for seg in cfg["segments"]:
            src = (ROOT / seg["file"]).read_text().splitlines()
            a = next(i for i, t in enumerate(src) if t.strip().startswith(seg["from"]))
            b = next(i for i in range(a + 1, len(src)) if src[i].strip().startswith(seg["to"]))
            while not src[b - 1].strip():
                b -= 1
            if rows:
                rows.append((None, "..."))
            rows += [(i + 1, src[i]) for i in range(a, b)]
        self.rows = rows
        self.fixed = bool(cfg.get("fixed"))
        if self.fixed and len(rows) * self.lh > self.body:
            raise ValueError(f"fixed panel: {len(rows)} rows do not fit in {self.body // self.lh}")
        tl = json.loads((ROOT / cfg["timeline"]).read_text())
        if tl["frames"] != frames:
            raise ValueError(f"timeline has {tl['frames']} frames, the video {frames}")
        evs = {e["name"]: e for e in tl["events"]}
        keys = []                                          # (panel start, row, tag, hold) sorted by start
        for name, c in cfg["live"].items():
            e = evs[name]
            row = next(i for i, (n, t) in enumerate(rows) if n and c["line"] in t)
            s = e["start"] + c.get("delay", 0)
            keys.append((s, row, c.get("tag", name), c.get("hold", e["end"] - s)))
        keys.sort()
        self.live = []                                     # (row, tag, live from, live until)
        for j, (s, row, tag, hold) in enumerate(keys):
            end = min(s + hold, keys[j + 1][0] if j + 1 < len(keys) else frames)
            self.live.append((row, tag, s, end))
        rowc = [k[1] for k in keys]
        self.rowc, self.starts = rowc, [k[0] - self.LEAD for k in keys]
        self.ease = [int(min(40, max(14, 14 + 0.6 * abs(r - rowc[j - 1])))) for j, r in enumerate(rowc)]
        if self.starts[0] < 0 or any(a + e > frames for a, e in zip(self.starts, self.ease)) or self.live[-1][3] + self.FADE_OUT > frames:
            raise ValueError("an event's ease or fade would cross the loop's end")
        self._draw(rows)

    def _draw(self, rows):
        pad = self.body // 2 + self.lh
        h = len(rows) * self.lh + 2 * pad
        tall, hot = Image.new("RGB", (self.w, h), BG), Image.new("RGB", (self.w, h), self.BAND)
        d, dh = ImageDraw.Draw(tall), ImageDraw.Draw(hot)
        bright = {k: tuple(min(255, int(c * 1.3 + 25)) for c in v) for k, v in COLORS.items()}
        bright["txt"] = self.HOT
        for r, (num, text) in enumerate(rows):
            y = pad + r * self.lh + 2
            for dr, pal in ((d, COLORS), (dh, bright)):
                if num:
                    dr.text((14, y), f"{num:>4}", fill=pal["gut"], font=self.font)
                x, pos = 66, 0
                if not num:
                    dr.text((66, y), text, fill=pal["com"], font=self.font)
                    continue
                for m in TOKEN.finditer(text):
                    x = self._run(dr, x, y, text[pos:m.start()], "txt", pal)
                    x = self._run(dr, x, y, m.group(), m.lastgroup, pal)
                    pos = m.end()
                self._run(dr, x, y, text[pos:], "txt", pal)
        for row, tag, s, e in self.live:
            y = pad + row * self.lh
            dh.rectangle((0, y, 3, y + self.lh - 1), fill=self.ACCENT)
            dh.text((self.w - 14 - dh.textlength(tag, font=self.small), y + 3), tag, fill=self.ACCENT, font=self.small)
        self.pad = pad
        self.tall, self.hot = np.asarray(tall).astype(np.float32), np.asarray(hot).astype(np.float32)

    def _run(self, d, x, y, s, kind, pal):
        if s:
            d.text((x, y), s, fill=pal[kind], font=self.font)
            x += d.textlength(s, font=self.font)
        return x

    @staticmethod
    def _smooth(u):
        u = min(1.0, max(0.0, u))
        return u * u * (3 - 2 * u)

    def position(self, i):
        """The row (a fraction) that sits in the middle of the panel at frame i."""
        if self.fixed:
            return (len(self.rows) - 1) / 2
        p = self.rowc[-1]
        for j, (a, e) in enumerate(zip(self.starts, self.ease)):
            p += (self.rowc[j] - self.rowc[j - 1]) * self._smooth((i - a) / e)
        return p + self.DRIFT * np.sin(2 * np.pi * i / self.frames)

    def alpha(self, i):
        """[(row, 0..1)]: how lit each live line is at frame i."""
        out = []
        for row, tag, s, e in self.live:
            a = self._smooth((i - (s - 2)) / self.FADE_IN) * (1 - self._smooth((i - e) / self.FADE_OUT))
            if a > 0:
                out.append((row, a))
        return out

    def render(self, i):
        off = (self.pad + (self.position(i) + 0.5) * self.lh + 2) - self.body / 2          # top of the slice, in pixels (fractional)
        o, fr = int(np.floor(off)), off - np.floor(off)
        sl = lambda im: im[o:o + self.body + 1]
        mask = np.zeros(self.body, np.float32)
        ys = np.arange(self.body) + off                                                    # tall-image y of each body row
        for row, a in self.alpha(i):
            c = self.pad + (row + 0.5) * self.lh + 2
            band = np.clip((self.lh / 2 + 3 - np.abs(ys + 0.5 - c)) / 3, 0, 1)
            mask = np.maximum(mask, band * a)
        m = mask[:, None, None]
        a, b = sl(self.tall), sl(self.hot)
        mixed = a * (1 - np.pad(m, ((0, 1), (0, 0), (0, 0)), mode="edge")) + b * np.pad(m, ((0, 1), (0, 0), (0, 0)), mode="edge")
        px = mixed[:-1] * (1 - fr) + mixed[1:] * fr
        im = Image.new("RGB", (self.w, self.h), BG)
        im.paste(Image.fromarray((px + 0.5).astype(np.uint8)), (0, self.head))
        d = ImageDraw.Draw(im)
        d.rectangle((0, 0, self.w, self.head - 1), fill=HEADER)
        d.ellipse((16, 15, 26, 25), fill=(255, 95, 86)); d.ellipse((34, 15, 44, 25), fill=(255, 189, 46))
        d.ellipse((52, 15, 62, 25), fill=(39, 201, 63))
        d.text((80, 11), self.name, fill=COLORS["txt"], font=self.small)
        d.text((self.w - 190, 11), f"frame {i + 1:04d}/{self.frames:04d}", fill=COLORS["gut"], font=self.small)
        d.line((0, 0, self.w, 0), fill=(40, 44, 56))
        return np.asarray(im)
