use crate::look::{color, pixels, Script, POINT};
use crate::marks::{MarkKind, Marks};
use office_paint::Color;

const CODE_FONT: &str = "Consolas";
pub(super) const LINK: Color = Color::rgb(0x05, 0x63, 0xc1);
const USUAL_WASH: Color = Color::rgb(0xff, 0xf5, 0x9d);
const SCHEMES: [&str; 4] = ["https://", "http://", "mailto:", "tel:"];
const UNSAFE_IN_NAMES: [char; 9] = ['"', '\'', ';', '{', '}', '<', '>', '\\', '&'];

pub(super) struct Ink {
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strike: bool,
    pub script: Script,
    pub font: Option<String>,
    pub size: Option<f32>,
    pub color: Option<Color>,
    pub wash: Option<Color>,
    pub link: Option<String>,
    pub is_code: bool,
}

pub(super) fn is_drawable(letter: char) -> bool {
    matches!(letter, '\t' | '\n' | '\r') || (letter >= ' ' && !matches!(letter, '\u{fffe}' | '\u{ffff}'))
}

pub(super) fn first_font(names: &str) -> String {
    let first = names.split(',').next().unwrap_or_default();
    first.chars().filter(|letter| !letter.is_control() && !UNSAFE_IN_NAMES.contains(letter)).collect::<String>().trim().to_owned()
}

pub(super) fn hex(color: Color) -> String {
    format!("{:02x}{:02x}{:02x}", color.red, color.green, color.blue)
}

pub(super) fn in_points(size: f32) -> f32 {
    (size / POINT * 100.0).round() / 100.0
}

pub(super) fn safe_link(address: &str) -> Option<String> {
    let address = address.trim();
    let lower = address.to_ascii_lowercase();
    let known = SCHEMES.iter().any(|scheme| lower.starts_with(scheme) && address.len() > scheme.len());
    (known && !address.chars().any(char::is_control)).then(|| address.replace(' ', "%20"))
}

impl Ink {
    pub fn of(marks: &Marks, around: f32) -> Self {
        let styled = |key: &str| marks.attr(MarkKind::TextStyle, key);
        let wash = || marks.attr(MarkKind::Highlight, "color").and_then(|text| color(&text)).unwrap_or(USUAL_WASH);
        let is_code = marks.has(MarkKind::Code);
        let script = match () {
            () if marks.has(MarkKind::Superscript) => Script::Raised,
            () if marks.has(MarkKind::Subscript) => Script::Lowered,
            () => Script::Plain,
        };
        Self {
            bold: marks.has(MarkKind::Bold),
            italic: marks.has(MarkKind::Italic),
            underline: marks.has(MarkKind::Underline),
            strike: marks.has(MarkKind::Strike),
            script,
            font: styled("fontFamily").map(|names| first_font(&names)).filter(|name| !name.is_empty()).or_else(|| is_code.then(|| CODE_FONT.to_owned())),
            size: styled("fontSize").and_then(|size| pixels(&size, around)).map(in_points),
            color: styled("color").and_then(|text| color(&text)),
            wash: if marks.has(MarkKind::Highlight) { Some(wash()) } else { styled("backgroundColor").and_then(|text| color(&text)) },
            link: marks.attr(MarkKind::Link, "href").and_then(|address| safe_link(&address)),
            is_code,
        }
    }
}

#[derive(Default)]
pub(super) struct Registry {
    pub entries: Vec<String>,
}

impl Registry {
    pub fn number(&mut self, entry: String) -> usize {
        let found = self.entries.iter().position(|known| *known == entry);
        found.unwrap_or_else(|| {
            self.entries.push(entry);
            self.entries.len() - 1
        }) + 1
    }
}
