use crate::numbers::{css_format, number_text};
use crate::symbols::symbol;
use crate::units::{LIST_STEP, TWIPS_PER_PX};
use crate::xml::Element;
use std::collections::BTreeMap;

pub const MAX_LEVELS: usize = 9;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub left: f64,
    pub first: f64,
    pub standard: bool,
    pub given: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Level {
    pub format: String,
    pub text: String,
    pub start: i64,
    pub font: Option<String>,
    pub legal: bool,
    pub restart: Option<usize>,
    pub place: Option<Place>,
}

pub type Levels = BTreeMap<usize, Level>;

fn place_of(level: &Element, index: usize) -> Place {
    let indent = level.child("pPr").and_then(|properties| properties.child("ind"));
    let px = |names: [&str; 2]| names.iter().find_map(|name| indent?.number(name)).unwrap_or(0.0) / TWIPS_PER_PX;
    let left = px(["left", "start"]);
    let ahead = px(["firstLine", "firstLine"]);
    let first = if ahead != 0.0 { ahead } else { -px(["hanging", "hanging"]) };
    let standard = left == LIST_STEP * (index + 1) as f64 && first == -LIST_STEP / 2.0;
    Place { left, first, standard, given: indent.is_some() }
}

pub fn read_level(element: &Element, index: usize) -> Level {
    let value = |name: &str| element.child_attr(name, "val");
    let whole = |name: &str| element.child(name).and_then(|child| child.number("val")).map(|number| number as i64);
    let bulleted = value("numFmt") == Some("custom") || element.child("lvlPicBulletId").is_some();
    Level {
        format: if bulleted { "bullet".to_owned() } else { value("numFmt").unwrap_or("decimal").to_owned() },
        text: value("lvlText").unwrap_or_default().to_owned(),
        start: whole("start").unwrap_or(1),
        font: element.child("rPr").and_then(|run| run.child_attr("rFonts", "ascii")).map(str::to_owned),
        legal: element.flag("isLgl") == Some(true),
        restart: whole("lvlRestart").and_then(|level| usize::try_from(level).ok()),
        place: Some(place_of(element, index)),
    }
}

pub fn substitute(text: &str, mut value: impl FnMut(usize) -> String) -> String {
    let mut out = String::new();
    let mut letters = text.chars().peekable();
    while let Some(letter) = letters.next() {
        match letters.peek().and_then(|next| next.to_digit(10)).filter(|_| letter == '%') {
            Some(digit) => {
                letters.next();
                out.push_str(&value(digit as usize));
            }
            None => out.push(letter),
        }
    }
    out
}

pub fn holds_reference(text: &str) -> bool {
    text.as_bytes().windows(2).any(|pair| pair[0] == b'%' && pair[1].is_ascii_digit())
}

pub fn level_label(levels: &Levels, index: usize, counters: &dyn Fn(usize) -> Option<i64>) -> String {
    let Some(level) = levels.get(&index).filter(|level| level.format != "bullet") else { return String::new() };
    substitute(&level.text, |digit| {
        let Some(at) = digit.checked_sub(1) else { return String::from("1") };
        let own = levels.get(&at);
        let format = if level.legal { "decimal" } else { css_format(own.map_or("decimal", |own| &own.format)) };
        number_text(format, counters(at).unwrap_or_else(|| own.map_or(1, |own| own.start)))
    })
}

pub fn legal_path(from: usize, to: usize) -> String {
    (from..=to).map(|level| format!("%{}", level + 1)).collect::<Vec<_>>().join(".")
}

fn is_legal(levels: &Levels, index: usize, from: usize) -> bool {
    levels.get(&index).is_some_and(|level| level.format == "decimal" && level.text == format!("{}.", legal_path(from, index)))
}

fn legal_root(levels: &Levels, index: usize) -> Option<usize> {
    (0..=index).find(|from| (*from..=index.max(from + 1)).all(|at| is_legal(levels, at, *from)))
}

pub fn ordered_style(levels: &Levels, index: usize) -> String {
    let Some(level) = levels.get(&index) else { return String::new() };
    if let Some(root) = legal_root(levels, index) {
        return if root == index { "multi-legal".to_owned() } else { String::new() };
    }
    let plain = if index > 0 && legal_root(levels, index - 1).is_some() { "decimal" } else { "" };
    let format = if level.legal { "decimal" } else { css_format(&level.format) };
    let shown = || if format == "decimal" { plain.to_owned() } else { format.to_owned() };
    let own = format!("%{}", index + 1);
    if level.text == format!("{own}.") || (level.text.is_empty() && format != "none") {
        return shown();
    }
    let mut first = index;
    while first > 0 && levels.get(&(first - 1)).is_some_and(|level| level.format != "bullet") {
        first -= 1;
    }
    let text = if first < index { level.text.replacen(&legal_path(first, index), "%L", 1) } else { level.text.clone() };
    let text = text.replace(&own, "%N");
    if holds_reference(&text) { shown() } else { format!("label:{format}:{text}") }
}

pub fn bullet_style(level: Option<&Level>) -> String {
    let font = level.and_then(|level| level.font.as_deref()).unwrap_or_default();
    let lower = font.to_ascii_lowercase();
    let legacy = lower.starts_with("symbol") || lower.starts_with("wingdings");
    let private = |letter: &char| matches!(letter, '\u{e000}'..='\u{f8ff}');
    let shown = level.map(|level| level.text.as_str()).unwrap_or_default().chars().filter_map(|letter| if legacy || private(&letter) { symbol(font, letter as u32) } else { Some(letter) });
    let text: String = shown.filter(|letter| !private(letter)).collect();
    match text.trim() {
        "" | "o" | "·" | "•" | "●" | "○" => String::new(),
        "■" | "▪" => "square".to_owned(),
        text => text.to_owned(),
    }
}
