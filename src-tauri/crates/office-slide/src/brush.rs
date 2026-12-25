use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use crate::fields::{Fields, Raw};
use crate::ranges::{lines_of, marks_of, write_lines, write_marks, EQUATION, MARKS, PARAGRAPHS};

const TEXT_KEYS: [&str; 23] = [
    "fontFamily", "fontSize", "fontWeight", "fontStyle", "textDecoration", "strikethrough", "color", "highlight", "textAlign", "verticalAlign", "textShadow", "lineHeight", "letterSpacing", "isBullet", "bulletStyle", "indentLevel",
    "textDirection", "textColumns", "wordArt", "textOutline", "textGradient", "textGlow", "textCaps",
];
const OBJECT_KEYS: [&str; 15] = [
    "fill", "fillType", "gradient", "stroke", "strokeWidth", "borderStyle", "borderRadius", "shapeShadow", "shadowColor", "shadowBlur", "shadowOffsetX", "shadowOffsetY", "glow", "glowColor", "imageAdjust",
];
const OPACITY: &str = "opacity";

#[derive(Clone, Debug)]
pub struct Brush(Vec<(&'static str, Option<Raw>)>);

impl Brush {
    pub fn of(element: &Element) -> Self {
        Self(TEXT_KEYS.iter().chain(&OBJECT_KEYS).chain(&[OPACITY]).map(|key| (*key, element.fields.raw(key).cloned())).collect())
    }

    fn fits(kind: Kind, key: &str) -> bool {
        key == OPACITY || if kind == Kind::Text { TEXT_KEYS.contains(&key) } else { kind != Kind::Image || OBJECT_KEYS.contains(&key) }
    }
}

fn even_out(fields: &mut Fields, text: &str) -> Result<(), SlideError> {
    if fields.raw(MARKS).is_some() {
        let kept = marks_of(fields, text).into_iter().filter(|mark| mark.fields.raw(EQUATION).is_some()).collect();
        write_marks(fields, text, kept)?;
    }
    if fields.raw(PARAGRAPHS).is_some() {
        let mut lines = lines_of(fields, text);
        lines.iter_mut().flatten().for_each(|line| ["textAlign", "lineHeight", "indentLevel", "bullet", "number"].iter().for_each(|key| line.remove(key)));
        write_lines(fields, text, lines)?;
    }
    Ok(())
}

impl Document {
    pub fn paint_format(&mut self, slide: usize, ids: &[ElementId], brush: &Brush) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            for (key, value) in brush.0.iter().filter(|(key, _)| Brush::fits(element.kind, key)) {
                match value {
                    Some(value) => fields.put(key, value.clone()),
                    None => fields.remove(key),
                }
            }
            if element.holds_text() { even_out(fields, &element.text()) } else { Ok(()) }
        })
    }
}
