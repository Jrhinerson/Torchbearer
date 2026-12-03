import pytest

from .emblems import COLORS, project_emblem


@pytest.mark.parametrize(
    ("name", "monogram"),
    [
        ("Torchbearer", "TR"),
        ("Release and Build Tools", "RT"),
        ("web2 app", "W2"),
        ("Café Ünïcode", "CÜ"),
        ("ß2", "S2"),
        ("𠮷野家", "𠮷"),
        ("か\u309aな", "か\u309a"),
        ("ｶﾞﾅ", "ガ"),
        ("क्षेत्र योजना", "क्षेयो"),
        ("वाक्\u200dAPI2", "वाA"),
        ("v\u0301elo", "V\u0301O"),
        ("!? 🔧", "PR"),
    ],
)
def test_emblem_uses_project_name(name, monogram):
    assert project_emblem(name)["monogram"] == monogram


def test_color_depends_on_normalized_name():
    emblem = project_emblem("Release Tools")
    assert emblem == project_emblem("  ＲＥＬＥＡＳＥ ＴＯＯＬＳ  ")
    assert emblem["color"] != project_emblem("New Project")["color"]


@pytest.mark.parametrize("color", COLORS)
def test_emblem_colors_have_readable_white_text(color):
    rgb = tuple(int(color[index : index + 2], 16) / 255 for index in (1, 3, 5))
    red, green, blue = [
        value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4 for value in rgb
    ]
    luminance = red * 0.2126 + green * 0.7152 + blue * 0.0722
    assert 1.05 / (luminance + 0.05) >= 4.5
