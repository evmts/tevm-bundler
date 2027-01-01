"""Drawing kit: a 1280x720 stage drawn at 2x with Pillow, then reduced for smooth edges.

Every text call records its box, so check.py can fail on clipped or overlapping text.
Every progress query goes through Clock, so identical frames are reused, not redrawn.
"""
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H, S = 1280, 720, 2
BAND = 624  # caption band starts here; scenes must stay above it
MARGIN = 64

BG = "#F3F6F8"
PANEL = "#FFFFFF"
INK = "#14212B"
MUTED = "#526371"
LINE = "#C6D1D9"
ACCENT = "#1F6FC4"
TINT = "#DCEAF8"
GREY = "#9AA9B5"
WARN = "#A8430B"
WARN_TINT = "#FBE9DD"
GOOD = "#17714A"
CODE_BG = "#14212B"
CODE_FG = "#E4ECF2"
CODE_DIM = "#8FA3B2"
CODE_HI = "#274156"

FONT_ROOT = Path("/usr/share/fonts/truetype")
FONTS = {
    "sans": "liberation/LiberationSans-Regular.ttf",
    "bold": "liberation/LiberationSans-Bold.ttf",
    "mono": "jetbrains-mono/JetBrainsMono-Regular.ttf",
    "monob": "jetbrains-mono/JetBrainsMono-Bold.ttf",
}


@lru_cache(None)
def font(face, size):
    # Basic layout keeps code literal: JetBrains Mono ligatures would redraw "/=" and "..".
    return ImageFont.truetype(str(FONT_ROOT / FONTS[face]), round(size * S), layout_engine=ImageFont.Layout.BASIC)


def width(text, face, size):
    return font(face, size).getlength(text) / S


def mix(a, b, p):
    a, b = (tuple(int(c[i:i + 2], 16) for i in (1, 3, 5)) for c in (a, b))
    return "#%02X%02X%02X" % tuple(round(x + (y - x) * p) for x, y in zip(a, b))


class Clock:
    """Scene time. p(start, dur) is an eased 0..1 progress; queries are logged for reuse."""

    def __init__(self, t):
        self.t, self.log = t, {}

    def p(self, start, dur=0.6):
        x = min(1.0, max(0.0, (self.t - start) / dur))
        value = 1 - (1 - x) ** 3
        self.log[(start, dur)] = value
        return value


class Stage:
    def __init__(self):
        self.img = Image.new("RGB", (W * S, H * S), BG)
        self.d = ImageDraw.Draw(self.img)
        self.boxes = []

    def finish(self):
        return self.img.reduce(S)

    def text(self, x, y, text, size=24, face="sans", fill=INK, anchor="la", limit=None):
        w = width(text, face, size)
        if limit is not None and w > limit + 0.5:
            raise ValueError(f"text is {w:.0f}px, limit {limit}px: {text!r}")
        self.d.text((x * S, y * S), text, font=font(face, size), fill=fill, anchor=anchor)
        box = self.d.textbbox((x * S, y * S), text, font=font(face, size), anchor=anchor)
        self.boxes.append((tuple(v / S for v in box), text))
        return w

    def lines(self, x, y, rows, size=24, gap=1.4, **kw):
        for i, row in enumerate(rows):
            self.text(x, y + i * size * gap, row, size, **kw)

    def box(self, x, y, w, h, fill=PANEL, outline=LINE, r=8, stroke=1.5):
        self.d.rounded_rectangle([x * S, y * S, (x + w) * S, (y + h) * S], r * S, fill,
                                 outline, round(stroke * S) if outline else 0)

    def rect(self, x, y, w, h, fill):
        if w > 0 and h > 0:
            self.d.rectangle([x * S, y * S, (x + w) * S - 1, (y + h) * S - 1], fill)

    def bar(self, x, y, w, h, fill):
        """Horizontal bar: square at the baseline, rounded at the data end."""
        if w > 0:
            r = min(4, w / 2)
            self.d.rounded_rectangle([x * S, y * S, (x + w) * S, (y + h) * S], r * S, fill,
                                     corners=(False, True, True, False))

    def line(self, x0, y0, x1, y1, fill=MUTED, w=2):
        self.d.line([x0 * S, y0 * S, x1 * S, y1 * S], fill, round(w * S))

    def dot(self, x, y, r, fill, ring=BG):
        self.d.ellipse([(x - r - 2) * S, (y - r - 2) * S, (x + r + 2) * S, (y + r + 2) * S], ring)
        self.d.ellipse([(x - r) * S, (y - r) * S, (x + r) * S, (y + r) * S], fill)

    def arrow(self, x0, y0, x1, y1, p=1.0, fill=MUTED, w=2):
        """Straight arrow that grows from its start as p goes 0..1."""
        if p <= 0.02:
            return
        length = max(((x1 - x0) ** 2 + (y1 - y0) ** 2) ** 0.5, 1)
        ux, uy = (x1 - x0) / length, (y1 - y0) / length
        ex, ey = x0 + ux * length * p, y0 + uy * length * p
        self.line(x0, y0, ex - ux * 6, ey - uy * 6, fill, w)
        self.d.polygon([(v * S) for v in (ex, ey, ex - ux * 11 - uy * 6, ey - uy * 11 + ux * 6,
                                          ex - ux * 11 + uy * 6, ey - uy * 11 - ux * 6)], fill)

    def title(self, text):
        self.text(MARGIN, 44, text, 36, "bold", limit=W - 2 * MARGIN)

    def source(self, text):
        self.text(MARGIN, 592, text, 16, fill=MUTED, limit=W - 2 * MARGIN)

    def code(self, x, y, w, h, rows, size=18, label=None, hi=(), reveal=1.0, gap=1.5):
        """Dark code or terminal panel. rows are strings; hi holds highlighted row indexes."""
        self.box(x, y, w, h, CODE_BG, None)
        top = y + 16
        if label:
            self.text(x + 20, y + 12, label, 16, "mono", CODE_DIM, limit=w - 40)
            top = y + 44
        if top + len(rows) * size * gap > y + h + 4:
            raise ValueError(f"code overflows its panel: {label or rows[0]!r}")
        shown = round(len(rows) * reveal)
        for i, row in enumerate(rows[:shown]):
            ry = top + i * size * gap
            if i in hi:
                self.rect(x + 8, ry - size * 0.2, w - 16, size * gap, CODE_HI)
            if row:
                dim = row.lstrip().startswith(("//", "/*", "…"))
                self.text(x + 20, ry, row, size, "mono", CODE_DIM if dim else CODE_FG, limit=w - 40)


def caption_band(stage, rows):
    stage.rect(0, BAND, W, H - BAND, INK)
    y = BAND + (H - BAND - len(rows) * 34) / 2 + 17
    for i, row in enumerate(rows):
        stage.text(W / 2, y + i * 34, row, 26, "sans", "#FFFFFF", "mm", limit=W - 120)


def wrap(text, limit=W - 120, size=26):
    rows, row = [], ""
    for word in text.split():
        trial = f"{row} {word}".strip()
        if width(trial, "sans", size) > limit:
            rows.append(row)
            row = word
        else:
            row = trial
    rows.append(row)
    if len(rows) > 2:
        raise ValueError(f"caption needs {len(rows)} lines: {text!r}")
    return rows


class Scene:
    """draw(stage, clock) paints one scene. cues is [(start_seconds, text), ...]."""

    def __init__(self, seconds, draw, cues):
        assert cues[0][0] == 0, "captions must start with the scene"
        self.seconds, self.draw, self.cues = seconds, draw, cues

    def caption(self, t):
        return [text for start, text in self.cues if start <= t + 1e-9][-1]


def timeline(scenes):
    """Absolute (start, end, text) cues for a whole video."""
    out, base = [], 0.0
    for scene in scenes:
        ends = [start for start, _ in scene.cues[1:]] + [scene.seconds]
        out += [(base + start, base + end, text) for (start, text), end in zip(scene.cues, ends)]
        base += scene.seconds
    return out


def paint(scene, t):
    stage, clock = Stage(), Clock(t)
    scene.draw(stage, clock)
    content = len(stage.boxes)
    caption_band(stage, wrap(scene.caption(t)))
    return stage, clock, content
