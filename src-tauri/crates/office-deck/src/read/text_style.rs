use crate::js;
use crate::theme::{Fill, Palette};
use crate::xml::Node;

const PERCENT: f64 = 100_000.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Spacing {
    Points(f64),
    Share(f64),
}

#[derive(Clone, Debug, PartialEq)]
pub enum Marker {
    None,
    Character(String),
    Number { start: f64, kind: String },
}

#[derive(Clone, Debug, Default)]
pub struct TextStyle {
    pub size: Option<f64>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: Option<bool>,
    pub strike: Option<bool>,
    pub color: Option<String>,
    pub gradient: Option<String>,
    pub font: Option<String>,
    pub align: Option<String>,
    pub marker: Option<Marker>,
    pub marker_font: Option<String>,
    pub space_before: Option<Spacing>,
    pub space_after: Option<Spacing>,
    pub rtl: Option<bool>,
    pub outline: Option<String>,
    pub glow: Option<String>,
    pub highlight: Option<String>,
    pub baseline: Option<f64>,
    pub caps: Option<String>,
    pub spacing: Option<f64>,
    pub line_height: Option<f64>,
}

macro_rules! inherit {
    ($own:ident, $base:ident, $($field:ident),+) => {
        Self { $($field: $own.$field.or_else(|| $base.$field.clone())),+ }
    };
}

impl TextStyle {
    pub fn over(self, base: &Self) -> Self {
        inherit!(
            self, base, size, bold, italic, underline, strike, color, gradient, font, align, marker, marker_font, space_before, space_after, rtl,
            outline, glow, highlight, baseline, caps, spacing, line_height
        )
    }

    pub fn run(node: Option<&Node>, palette: &Palette) -> Self {
        let Some(node) = node else { return Self::default() };
        let color = |path: &[&str]| palette.color_in(node.path(path));
        let flag = |name: &str| node.attr(name).map(|value| matches!(value, "1" | "true"));
        let mut style = Self {
            size: node.attr("sz").and_then(js::parse_int).map(|size| size / 100.0),
            bold: flag("b"),
            italic: flag("i"),
            underline: node.attr("u").map(|kind| kind != "none"),
            strike: node.attr("strike").map(|kind| kind != "noStrike"),
            font: node.child("a:latin").and_then(|font| font.attr("typeface")).filter(|face| !face.is_empty()).map(|face| theme_font(face, palette)),
            outline: color(&["a:ln", "a:solidFill"]).map(|color| color.css()),
            glow: color(&["a:effectLst", "a:glow"]).map(|color| format!("#{}", color.hex())),
            highlight: color(&["a:highlight"]).map(|color| color.css()),
            baseline: node.attr("baseline").map(baseline),
            caps: node.attr("cap").filter(|caps| matches!(*caps, "all" | "small" | "none")).map(str::to_owned),
            spacing: node.attr("spc").and_then(js::to_number).filter(|spacing| *spacing != 0.0).map(|spacing| spacing / 100.0),
            ..Self::default()
        };
        style.paint(node, palette);
        style
    }

    fn paint(&mut self, node: &Node, palette: &Palette) {
        if let Some(color) = palette.color_in(node.child("a:solidFill")) {
            self.color = Some(color.css());
            self.gradient = Some(String::new());
        }
        let Some(gradient) = node.child("a:gradFill") else { return };
        if let Some(Fill::Gradient(css)) = palette.fill(Some(node)) {
            self.gradient = Some(css);
            let first = gradient.child("a:gsLst").into_iter().flat_map(|list| list.named("a:gs")).find_map(|stop| palette.color_in(Some(stop)));
            self.color = first.map(|color| color.css()).or(self.color.take());
        }
    }

    pub fn paragraph(node: Option<&Node>, palette: &Palette) -> Self {
        let Some(node) = node else { return Self::default() };
        Self {
            align: node.attr("algn").filter(|align| !align.is_empty()).map(str::to_owned),
            marker: marker(node),
            marker_font: node.child("a:buFont").and_then(|font| font.attr("typeface")).filter(|face| !face.is_empty()).map(str::to_owned),
            space_before: spacing(node.child("a:spcBef")),
            space_after: spacing(node.child("a:spcAft")),
            rtl: node.attr("rtl").map(|value| matches!(value, "1" | "true")),
            line_height: node.path(&["a:lnSpc", "a:spcPct"]).and_then(|line| line.attr("val")).and_then(js::parse_int).map(|value| value / PERCENT),
            ..Self::run(node.child("a:defRPr"), palette)
        }
    }

    pub fn level(container: Option<&Node>, level: usize, palette: &Palette) -> Self {
        Self::paragraph(container.and_then(|node| node.child(&format!("a:lvl{}pPr", level + 1))), palette)
    }
}

fn theme_font(face: &str, palette: &Palette) -> String {
    if face.starts_with("+mj") {
        return palette.theme.major_font.clone();
    }
    if face.starts_with("+mn") {
        return palette.theme.minor_font.clone();
    }
    face.to_owned()
}

fn baseline(value: &str) -> f64 {
    js::parse_float(value).unwrap_or(0.0) / if value.ends_with('%') { 1.0 } else { 1000.0 }
}

fn marker(node: &Node) -> Option<Marker> {
    if node.child("a:buNone").is_some() {
        return Some(Marker::None);
    }
    if let Some(number) = node.child("a:buAutoNum") {
        let start = number.attr("startAt").and_then(js::parse_int).unwrap_or(1.0).max(1.0);
        return Some(Marker::Number { start, kind: number.attr("type").unwrap_or("arabicPeriod").to_owned() });
    }
    let character = node.child("a:buChar").map(|item| item.attr("char").unwrap_or("•"));
    character.or(node.child("a:buBlip").map(|_| "•")).map(|character| Marker::Character(character.to_owned()))
}

fn spacing(node: Option<&Node>) -> Option<Spacing> {
    let node = node?;
    if let Some(points) = node.child("a:spcPts").and_then(|item| item.attr("val")) {
        return Some(Spacing::Points(js::parse_int(points).unwrap_or(0.0) / 100.0));
    }
    let share = node.child("a:spcPct")?.attr("val")?;
    Some(Spacing::Share(js::parse_float(share).unwrap_or(0.0) / if share.ends_with('%') { 100.0 } else { PERCENT }))
}

pub fn number_label(value: usize, kind: &str) -> String {
    let plain = if kind.starts_with("alpha") {
        letters(value)
    } else if kind.starts_with("roman") {
        roman(value)
    } else {
        value.to_string()
    };
    let cased = if kind.starts_with("alphaUc") || kind.starts_with("romanUc") { plain.to_uppercase() } else { plain };
    match kind {
        _ if kind.ends_with("ParenBoth") => format!("({cased})"),
        _ if kind.ends_with("ParenR") => format!("{cased})"),
        _ if kind.ends_with("Plain") => cased,
        _ => format!("{cased}."),
    }
}

fn letters(value: usize) -> String {
    const ALPHABET: usize = 26;
    let index = value.saturating_sub(1);
    char::from(b'a' + (index % ALPHABET) as u8).to_string().repeat(index / ALPHABET + 1)
}

fn roman(value: usize) -> String {
    const SIGNS: [(usize, &str); 13] = [
        (1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i"),
    ];
    let mut left = value;
    SIGNS.iter().map(|(size, sign)| {
        let count = left / size;
        left %= size;
        sign.repeat(count)
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::number_label;

    #[test]
    fn labels_match_powerpoint() {
        assert_eq!(number_label(4, "romanUcPeriod"), "IV.");
        assert_eq!(number_label(28, "alphaLcParenR"), "bb)");
        assert_eq!(number_label(3, "arabicParenBoth"), "(3)");
        assert_eq!(number_label(3, "arabicPlain"), "3");
    }
}
