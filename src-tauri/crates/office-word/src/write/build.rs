use crate::units::TWIPS_PER_PX;
use crate::xml::Element;

const TAB: char = '\t';
const LINE: char = '\n';
const FIXED_HYPHEN: char = '\u{2011}';
const SOFT_HYPHEN: char = '\u{ad}';

pub fn valued(name: &str, value: impl AsRef<str>) -> Element {
    Element::new(name).with("w:val", value)
}

pub fn counted(name: &str, value: i64) -> Element {
    valued(name, value.to_string())
}

pub fn twips(px: f64) -> i64 {
    (px * TWIPS_PER_PX).round() as i64
}

pub fn shaded(fill: &str) -> Element {
    valued("w:shd", "clear").with("w:color", "auto").with("w:fill", fill)
}

pub fn edge(name: &str, style: &str, size: i64, color: &str) -> Element {
    valued(name, style).with("w:sz", size.to_string()).with("w:space", "0").with("w:color", color)
}

fn written(text: &str, deleted: bool) -> Element {
    Element::new(if deleted { "w:delText" } else { "w:t" }).with("xml:space", "preserve").saying(text)
}

pub fn pieces(text: &str, deleted: bool) -> Vec<Element> {
    let mut out = Vec::new();
    let mut from = 0;
    let special = |letter: char| match letter {
        TAB => Some("w:tab"),
        LINE => Some("w:br"),
        FIXED_HYPHEN => Some("w:noBreakHyphen"),
        SOFT_HYPHEN => Some("w:softHyphen"),
        _ => None,
    };
    for (at, letter) in text.char_indices() {
        let Some(name) = special(letter) else { continue };
        if from < at {
            out.push(written(&text[from..at], deleted));
        }
        out.push(Element::new(name));
        from = at + letter.len_utf8();
    }
    if from < text.len() {
        out.push(written(&text[from..], deleted));
    }
    out
}

pub fn run(look: Option<Element>, parts: impl IntoIterator<Item = Element>) -> Element {
    Element::new("w:r").holding_all(look).holding_all(parts)
}

pub fn plain_run(text: &str) -> Element {
    run(None, pieces(text, false))
}

pub fn field(instruction: &str, shown: &str, look: Option<&Element>) -> Vec<Element> {
    let mark = |kind: &str| run(look.cloned(), [Element::new("w:fldChar").with("w:fldCharType", kind)]);
    let code = Element::new("w:instrText").with("xml:space", "preserve").saying(&format!(" {instruction} "));
    vec![mark("begin"), run(look.cloned(), [code]), mark("separate"), run(look.cloned(), pieces(shown, false)), mark("end")]
}

pub fn stale(mut field: Vec<Element>) -> Vec<Element> {
    if let Some(begin) = field.first_mut().and_then(|run| run.children.last_mut()) {
        if let crate::xml::Node::Element(mark) = begin {
            mark.set("w:dirty", "true");
        }
    }
    field
}

pub fn paragraph(look: Element, parts: impl IntoIterator<Item = Element>) -> Element {
    let look = (!look.children.is_empty()).then_some(look);
    Element::new("w:p").holding_all(look).holding_all(parts)
}
