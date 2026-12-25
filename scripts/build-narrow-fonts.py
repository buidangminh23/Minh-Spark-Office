import io
import sys
from pathlib import Path

from fontTools import subset
from fontTools.pens.recordingPen import DecomposingRecordingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont

FAMILY = 'Office 23 Narrow'
NARROW = 0.82
STYLES = {'Regular': 'Regular', 'Bold': 'Bold', 'Italic': 'Italic', 'BoldItalic': 'Bold Italic'}
VIETNAMESE = {ord(char) for char in 'ÀÁÂÃÈÉÊÌÍÒÓÔÕÙÚÝàáâãèéêìíòóôõùúýĂăĐđĨĩŨũƠơƯư₫'} | set(range(0x1EA0, 0x1EFA)) | {0x300, 0x301, 0x302, 0x303, 0x306, 0x309, 0x31B, 0x323}
NO_BREAK_HYPHEN = 0x2011


def scale_positions(node, factor, seen):
    if id(node) in seen:
        return
    seen.add(id(node))
    if isinstance(node, (list, tuple)):
        for item in node:
            scale_positions(item, factor, seen)
        return
    if not hasattr(node, '__dict__'):
        return
    for name, value in list(vars(node).items()):
        if name in ('XCoordinate', 'XPlacement', 'XAdvance') and isinstance(value, int):
            setattr(node, name, round(value * factor))
        else:
            scale_positions(value, factor, seen)


def build(wide_path, metrics_path, style):
    metrics = TTFont(metrics_path)
    metric_cmap = metrics.getBestCmap()
    options = subset.Options(hinting=False, layout_features=['*'], name_IDs=['*'], glyph_names=False, drop_tables=['FFTM', 'DSIG', 'gasp'], notdef_outline=True)
    subsetter = subset.Subsetter(options)
    subsetter.populate(unicodes=set(metric_cmap) | VIETNAMESE)
    font = TTFont(wide_path)
    subsetter.subset(font)
    buffer = io.BytesIO()
    font.save(buffer)
    font = TTFont(io.BytesIO(buffer.getvalue()))

    cmap = font.getBestCmap()
    factors = {}
    advances = {}
    for code, glyph in cmap.items():
        wide = font['hmtx'][glyph][0]
        if wide and code in metric_cmap and code not in VIETNAMESE - set(range(0x20, 0x180)):
            advances[glyph] = metrics['hmtx'][metric_cmap[code]][0]
            ratio = advances[glyph] / wide
            factors[glyph] = ratio if abs(ratio - NARROW) > 0.02 else NARROW
    glyph_set = font.getGlyphSet()
    glyphs = {}
    for glyph in font.getGlyphOrder():
        recording = DecomposingRecordingPen(glyph_set)
        glyph_set[glyph].draw(recording)
        pen = TTGlyphPen(None)
        recording.replay(TransformPen(pen, (factors.get(glyph, NARROW), 0, 0, 1, 0, 0)))
        glyphs[glyph] = pen.glyph()
    for glyph, shape in glyphs.items():
        wide = font['hmtx'][glyph][0]
        shape.recalcBounds(font['glyf'])
        font['glyf'][glyph] = shape
        font['hmtx'][glyph] = (advances.get(glyph, round(wide * NARROW)), getattr(shape, 'xMin', 0))

    if 'GPOS' in font:
        scale_positions(font['GPOS'].table, NARROW, set())
    if 'kern' in font:
        for table in font['kern'].kernTables:
            table.kernTable = {pair: round(value * NARROW) for pair, value in table.kernTable.items()}
    for table in font['cmap'].tables:
        if table.isUnicode() and 0x2D in table.cmap:
            table.cmap.setdefault(NO_BREAK_HYPHEN, table.cmap[0x2D])
    for name in ('ascent', 'descent', 'lineGap'):
        setattr(font['hhea'], name, getattr(metrics['hhea'], name))
    for name in ('sTypoAscender', 'sTypoDescender', 'sTypoLineGap', 'usWinAscent', 'usWinDescent', 'usWidthClass', 'xAvgCharWidth'):
        setattr(font['OS/2'], name, getattr(metrics['OS/2'], name))
    font['OS/2'].panose.bProportion = metrics['OS/2'].panose.bProportion

    names = font['name']
    copyright_text = names.getDebugName(0)
    names.names = []
    label = STYLES[style]
    texts = {
        0: copyright_text, 1: FAMILY, 2: label, 3: f'{FAMILY} {label} 1.0', 4: f'{FAMILY} {label}', 5: 'Version 1.0',
        6: f"{FAMILY.replace(' ', '')}-{style}", 10: 'Condensed version of Liberation Sans 2.1.5',
        13: 'This Font Software is licensed under the SIL Open Font License, Version 1.1.', 14: 'https://openfontlicense.org',
    }
    for number, text in texts.items():
        names.setName(text, number, 3, 1, 0x409)
    return font


def main():
    source, target = map(Path, sys.argv[1:3])
    target.mkdir(parents=True, exist_ok=True)
    for style in STYLES:
        font = build(source / f'LiberationSans-{style}.ttf', source / f'LiberationSansNarrow-{style}.ttf', style)
        font.save(target / f'Office23Narrow-{style}.ttf')


main()
