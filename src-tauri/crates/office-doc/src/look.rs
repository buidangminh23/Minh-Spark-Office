use crate::dropcap::DropCap;
use crate::effects::{length, shadows, LineStyle, Shadow};
use crate::fields::Fields;
use crate::format::TextAlign;
use crate::marks::{Mark, MarkKind, Marks};
use crate::node::{Kind, Node};
use crate::sheet::Sheet;
use office_paint::{Color, TextStyle};
use serde_json::Value as Json;

pub const POINT: f32 = 4.0 / 3.0;
pub const INK: Color = Color::rgb(0x1f, 0x24, 0x30);
const LINK: Color = Color::rgb(0x1a, 0x5f, 0xb4);
const CAPTION: Color = Color::rgb(0x47, 0x55, 0x69);
const CODE_WASH: Color = Color::rgb(0xf1, 0xf3, 0xf5);
const MARK_WASH: Color = Color::rgb(0xff, 0xff, 0x00);
const CODE_FONT: &str = "Consolas, Menlo, Courier New";
const CODE_SCALE: f32 = 0.92;
const BLOCK_CODE_SCALE: f32 = 0.9;
const CAPTION_SCALE: f32 = 0.92;
pub const SCRIPT_SCALE: f32 = 1.0 / 1.2;
pub const SMALL_CAPS: f32 = 0.7;
const INDENT_STEP: f32 = 48.0;
const BODY_LINE: f32 = 1.5;
const PLAIN_AFTER: f32 = 8.0;

const COLOR_NAMES: [(&str, Color); 16] = [
    ("black", Color::BLACK),
    ("white", Color::WHITE),
    ("red", Color::rgb(255, 0, 0)),
    ("green", Color::rgb(0, 128, 0)),
    ("lime", Color::rgb(0, 255, 0)),
    ("blue", Color::rgb(0, 0, 255)),
    ("navy", Color::rgb(0, 0, 128)),
    ("yellow", MARK_WASH),
    ("orange", Color::rgb(255, 165, 0)),
    ("purple", Color::rgb(128, 0, 128)),
    ("pink", Color::rgb(255, 192, 203)),
    ("brown", Color::rgb(165, 42, 42)),
    ("gray", Color::rgb(128, 128, 128)),
    ("grey", Color::rgb(128, 128, 128)),
    ("cyan", Color::rgb(0, 255, 255)),
    ("magenta", Color::rgb(255, 0, 255)),
];

pub fn color(text: &str) -> Option<Color> {
    let text = text.trim();
    COLOR_NAMES.iter().find(|entry| entry.0.eq_ignore_ascii_case(text)).map(|entry| entry.1).or_else(|| Color::parse(text))
}

pub fn pixels(text: &str, around: f32) -> Option<f32> {
    let text = text.trim();
    let digits = text.trim_end_matches(|letter: char| letter.is_ascii_alphabetic() || letter == '%');
    let number: f32 = digits.trim().parse().ok()?;
    let size = match &text[digits.len()..] {
        "pt" => number * POINT,
        "em" | "rem" => number * around,
        "%" => number * around / 100.0,
        _ => number,
    };
    (size.is_finite() && size > 0.0).then_some(size)
}

pub fn points(text: &str) -> Option<f64> {
    pixels(text, 16.0).map(|size| (f64::from(size / POINT) * 100.0).round() / 100.0)
}

#[derive(Clone, Debug, Default)]
pub struct StyleDef {
    pub font: Option<String>,
    pub size: Option<f32>,
    pub color: Option<Color>,
    pub bold: Option<bool>,
    pub italic: Option<bool>,
    pub underline: bool,
    pub caps: bool,
    pub align: Option<TextAlign>,
    pub before: Option<f32>,
    pub after: Option<f32>,
    pub line: Option<f32>,
}

impl StyleDef {
    pub fn read(json: &Json) -> Self {
        let number = |key: &str| json[key].as_f64().or_else(|| json[key].as_str()?.parse().ok()).map(|number| number as f32);
        let on = |key: &str| json[key].as_bool().unwrap_or(false);
        Self {
            font: json["font"].as_str().filter(|font| !font.is_empty()).map(str::to_owned),
            size: number("size").filter(|size| *size > 0.0),
            color: json["color"].as_str().and_then(color),
            bold: json["bold"].as_bool(),
            italic: json["italic"].as_bool(),
            underline: on("underline"),
            caps: on("caps"),
            align: json["align"].as_str().and_then(TextAlign::parse),
            before: number("before"),
            after: number("after"),
            line: number("line").filter(|line| *line > 0.0),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Surroundings {
    pub quoted: bool,
    pub compact: bool,
    pub bold: bool,
    pub color: Option<Color>,
    pub align: Option<TextAlign>,
}

#[derive(Clone, Debug)]
pub struct BlockLook {
    pub text: TextStyle,
    pub line: f32,
    pub align: TextAlign,
    pub before: f32,
    pub after: f32,
    pub left: f32,
    pub right: f32,
    pub first: f32,
    pub caps: bool,
    pub fill: Option<Color>,
    pub border: Option<Border>,
    pub pad: (f32, f32),
    pub label: Option<String>,
    pub drop: Option<DropCap>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Border {
    pub color: Color,
    pub width: i32,
    pub sides: [bool; 4],
    pub dashed: bool,
}

struct Fallback {
    scale: f32,
    before: f32,
    after: f32,
    line: f32,
    color: Option<Color>,
}

fn fallback(node: &Node) -> Fallback {
    let heading = |scale, before, after, line, color| Fallback { scale, before, after, line, color: Some(color) };
    let (navy, blue) = (Color::rgb(0x1f, 0x38, 0x64), Color::rgb(0x2b, 0x57, 0x9a));
    match (node.kind, node.level()) {
        (Kind::Heading, 1) => heading(2.0, 24.0, 12.0, 1.2, navy),
        (Kind::Heading, 2) => heading(1.5, 24.0, 8.0, 1.25, blue),
        (Kind::Heading, 3) => heading(1.25, 16.0, 8.0, 1.3, navy),
        (Kind::Heading, 4) => heading(1.1, 16.0, 4.0, BODY_LINE, blue),
        (Kind::Heading, 5) => heading(1.05, 4.0, 12.0, BODY_LINE, Color::rgb(0x5a, 0x64, 0x78)),
        (Kind::Heading, _) => heading(1.0, 12.0, 4.0, BODY_LINE, Color::rgb(0x58, 0x60, 0x71)),
        _ => Fallback { scale: 1.0, before: 0.0, after: PLAIN_AFTER, line: BODY_LINE, color: None },
    }
}

fn border(node: &Node) -> Option<Border> {
    let sides = node.word("borderSides")?;
    let has = |side: &str| sides == "box" || sides.split(',').any(|part| part.trim() == side);
    Some(Border {
        color: node.word("borderColor").and_then(|text| color(&text)).unwrap_or(Color::rgb(0x33, 0x41, 0x55)),
        width: node.number("borderWidth").map_or(1, |width| width.round().clamp(1.0, 12.0) as i32),
        sides: ["top", "right", "bottom", "left"].map(has),
        dashed: node.word("borderStyle").is_some_and(|style| style == "dashed" || style == "dotted"),
    })
}

fn code_look(sheet: &Sheet) -> BlockLook {
    let line = Border { color: Color::rgb(0xe3, 0xe7, 0xee), width: 1, sides: [true; 4], dashed: false };
    BlockLook {
        text: TextStyle { family: CODE_FONT.to_owned(), size: sheet.text.size * BLOCK_CODE_SCALE, ..sheet.text.clone() },
        line: BODY_LINE,
        align: TextAlign::Left,
        before: 12.0,
        after: 12.0,
        left: 0.0,
        right: 0.0,
        first: 0.0,
        caps: false,
        fill: Some(Color::rgb(0xf6, 0xf8, 0xfa)),
        border: Some(line),
        pad: (17.0, 13.0),
        label: None,
        drop: None,
    }
}

fn text_of(node: &Node, sheet: &Sheet, def: &StyleDef, plain: &Fallback, around: &Surroundings) -> TextStyle {
    let quote = around.quoted.then(|| sheet.style("quote")).filter(|_| node.kind == Kind::Paragraph);
    let mut text = sheet.text.clone();
    let caption = node.word("captionKind").is_some();
    text.size = def.size.map_or(text.size * plain.scale, |size| size * POINT) * if caption { CAPTION_SCALE } else { 1.0 };
    if let Some(font) = &def.font {
        text.family.clone_from(font);
    }
    text.bold = def.bold.unwrap_or(node.kind == Kind::Heading || around.bold);
    text.italic = def.italic.or_else(|| quote.as_ref()?.italic).unwrap_or(node.kind == Kind::Heading && node.level() == 4);
    text.underline = def.underline;
    let quoted = quote.and_then(|quote| quote.color);
    let own = def.color.or(plain.color).or(around.color).or(quoted).unwrap_or(sheet.text.color);
    text.color = if caption { CAPTION } else { own };
    text
}

pub fn block_look(node: &Node, sheet: &Sheet, around: &Surroundings) -> BlockLook {
    if node.kind == Kind::CodeBlock {
        return code_look(sheet);
    }
    let named = node.word("styleId");
    let id = named.clone().unwrap_or_else(|| if node.kind == Kind::Heading { format!("h{}", node.level()) } else { "normal".to_owned() });
    let def = sheet.style(&id);
    let plain = fallback(node);
    let tight = around.compact && named.is_none() && node.kind == Kind::Paragraph;
    let spacing = |key: &str, styled: Option<f32>, plain: f32| node.number(key).map_or_else(|| if tight { 0.0 } else { styled.map_or(plain, |points| points * POINT) }, |points| points as f32 * POINT);
    let fill = node.word("shading").and_then(|text| color(&text));
    let border = border(node);
    BlockLook {
        text: text_of(node, sheet, &def, &plain, around),
        line: node.number("lineHeight").filter(|line| *line > 0.0).map(|line| line as f32).or(def.line).unwrap_or(plain.line),
        align: node.word("textAlign").and_then(|name| TextAlign::parse(&name)).or(def.align).or(around.align).unwrap_or(TextAlign::Left),
        before: spacing("spaceBefore", def.before, plain.before),
        after: spacing("spaceAfter", def.after, plain.after),
        left: node.number("indent").unwrap_or(0.0) as f32 * INDENT_STEP,
        right: node.number("indentRight").unwrap_or(0.0) as f32,
        first: node.number("firstLine").unwrap_or(0.0) as f32,
        caps: def.caps,
        pad: if border.is_some() { (8.0, 4.0) } else if fill.is_some() { (4.0, 2.0) } else { (0.0, 0.0) },
        fill,
        border,
        label: node.word("numberLabel").filter(|_| node.kind == Kind::Heading).map(|label| format!("{label} ")),
        drop: DropCap::of(node),
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Script {
    Plain,
    Raised,
    Lowered,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Letters {
    Typed,
    Lower,
    Title,
}

#[derive(Clone)]
pub struct RunLook {
    pub text: TextStyle,
    pub wash: Option<Color>,
    pub script: Script,
    pub caps: bool,
    pub small: bool,
    pub letters: Letters,
    pub spacing: f32,
    pub shadows: Vec<Shadow>,
    pub underline: Option<(LineStyle, Option<Color>)>,
}

fn apply_style(text: &mut TextStyle, attrs: &Fields) {
    if let Some(font) = attrs.text("fontFamily").filter(|font| !font.is_empty()) {
        text.family = font;
    }
    if let Some(size) = attrs.text("fontSize").and_then(|size| pixels(&size, text.size)) {
        text.size = size;
    }
    if let Some(color) = attrs.text("color").and_then(|text| color(&text)) {
        text.color = color;
    }
}

pub fn run_look(base: &TextStyle, marks: &Marks) -> RunLook {
    let mut look = RunLook::plain(base);
    for mark in marks.iter() {
        look.apply(mark);
    }
    if look.script != Script::Plain {
        look.text.size *= SCRIPT_SCALE;
    }
    look
}

impl RunLook {
    pub fn plain(text: &TextStyle) -> Self {
        Self { text: text.clone(), wash: None, script: Script::Plain, caps: false, small: false, letters: Letters::Typed, spacing: 0.0, shadows: Vec::new(), underline: None }
    }

    fn effects(&mut self, attrs: &Fields) {
        self.letters = match attrs.text("textTransform").as_deref() {
            Some("lowercase") => Letters::Lower,
            Some("capitalize") => Letters::Title,
            _ => Letters::Typed,
        };
        self.small = attrs.text("fontVariant").as_deref() == Some("small-caps");
        self.spacing = attrs.text("letterSpacing").and_then(|text| length(&text, self.text.size)).unwrap_or(0.0);
        self.shadows = attrs.text("textShadow").map(|text| shadows(&text)).unwrap_or_default();
        let color = attrs.text("underlineColor").and_then(|text| color(&text));
        match attrs.text("underlineStyle") {
            Some(name) if name == "solid" => self.text.underline = true,
            Some(name) => self.underline = LineStyle::parse(&name).map(|style| (style, color)),
            None => {}
        }
    }

    fn apply(&mut self, mark: &Mark) {
        let look = self;
        let attr = |key: &str| mark.attrs.as_ref().and_then(|attrs| attrs.text(key));
        match mark.kind {
            MarkKind::Bold => look.text.bold = true,
            MarkKind::Italic => look.text.italic = true,
            MarkKind::Strike => look.text.strike = true,
            MarkKind::Underline => look.text.underline = true,
            MarkKind::Link => (look.text.color, look.text.underline) = (LINK, true),
            MarkKind::Highlight => look.wash = Some(attr("color").and_then(|text| color(&text)).unwrap_or(MARK_WASH)),
            MarkKind::Subscript => look.script = Script::Lowered,
            MarkKind::Superscript => look.script = Script::Raised,
            MarkKind::Comment | MarkKind::Insertion | MarkKind::Deletion | MarkKind::FormatChange => {}
            MarkKind::Code => {
                look.text.family = CODE_FONT.to_owned();
                look.text.size *= CODE_SCALE;
                look.wash = Some(CODE_WASH);
            }
            MarkKind::TextStyle => {
                if let Some(attrs) = &mark.attrs {
                    apply_style(&mut look.text, attrs);
                    look.effects(attrs);
                }
                look.caps = attr("textTransform").as_deref() == Some("uppercase");
                look.wash = attr("backgroundColor").and_then(|text| color(&text)).or(look.wash);
            }
        }
    }
}
