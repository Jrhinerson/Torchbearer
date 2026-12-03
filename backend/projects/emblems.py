"""Generate project monograms using T3 Code's name-based rules."""

from unicodedata import normalize
from xml.sax.saxutils import escape

import regex

GRAPHEMES = regex.compile(r"\X")
ALPHANUMERIC = regex.compile(r"[\p{L}\p{N}]")
LETTER = regex.compile(r"\p{L}")
DIGIT = regex.compile(r"\p{N}")
EAST_ASIAN_SCRIPT = regex.compile(r"[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]")

# Ordered by hue like T3 Code, with backgrounds that keep white text readable.
COLORS = (
    "#4b5563",  # Gray
    "#b91c1c",  # Red
    "#9a3412",  # Orange
    "#92400e",  # Amber
    "#854d0e",  # Yellow
    "#4d7c0f",  # Lime
    "#166534",  # Green
    "#047857",  # Emerald
    "#0f766e",  # Teal
    "#0e7490",  # Cyan
    "#0369a1",  # Sky
    "#1d4ed8",  # Blue
    "#4338ca",  # Indigo
    "#6d28d9",  # Violet
    "#7e22ce",  # Purple
    "#a21caf",  # Fuchsia
    "#be185d",  # Pink
    "#be123c",  # Rose
)


def _words(name):
    words = []
    word = []
    for glyph in GRAPHEMES.findall(name):
        if ALPHANUMERIC.match(glyph):
            word.append(glyph.removesuffix("\u200d"))
            # A joiner at the end of a cluster did not join the next letter.
            if not glyph.endswith("\u200d"):
                continue
        if word:
            words.append(word)
            word = []
    if word:
        words.append(word)
    return words


def _monogram(name):
    words = _words(name)
    if not words:
        return "PR"

    glyphs = words[0]
    first = glyphs[0]
    if EAST_ASIAN_SCRIPT.match(first) or (
        len(words) == len(glyphs) == 1 and len(LETTER.findall(first)) > 1
    ):
        return first

    last_initial = words[-1][0] if len(words) > 1 else glyphs[-1]
    # Numbers distinguish names such as "Web2 App" from "Web App".
    second = next((glyph for glyph in glyphs[1:] if DIGIT.search(glyph)), last_initial)
    return GRAPHEMES.findall(first.upper())[0] + GRAPHEMES.findall(second.upper())[0]


def project_emblem(name):
    name = normalize("NFKC", name).strip()
    color_index = 0
    for char in name.lower() or "project":
        color_index = (color_index * 31 + ord(char)) % len(COLORS)
    return {"monogram": _monogram(name), "color": COLORS[color_index]}


def project_emblem_svg(name):
    emblem = project_emblem(name)
    text = emblem["monogram"]
    width = 27 if len(GRAPHEMES.findall(text)) == 1 else 44
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n'
        f'  <rect width="64" height="64" rx="14" fill="{emblem["color"]}"/>\n'
        f'  <text x="32" y="32" dy="0.35em" text-anchor="middle" textLength="{width}" '
        'lengthAdjust="spacingAndGlyphs" font-family="system-ui, sans-serif" '
        f'font-size="27" font-weight="700" fill="white">{escape(text)}</text>\n'
        "</svg>\n"
    )
