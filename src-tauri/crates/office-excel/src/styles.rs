use crate::color::{self, Theme};
use crate::json::{number, Style};
use crate::xml::{is_on, Element};
use serde_json::{json, Value as Json};
use std::collections::HashMap;

const DEFAULT_FONT: &str = "Calibri";
const DEFAULT_SIZE: f64 = 11.0;
const DOUBLE_UNDERLINE: u32 = 10;
const CELL_PADDING: f64 = 2.0;
const INDENT_PIXELS: f64 = 9.0;
const VERTICAL_TEXT: i64 = 255;
const GENERAL: &str = "General";
const LONG_DATE: &str = "dd mmmm yyyy";
const LONG_TIME: &str = "h:mm:ss AM/PM";
const SHORT_DATE: &str = "dd/mm/yyyy";
const BORDER_LINES: [(&str, u32); 13] = [
    ("thin", 1), ("hair", 2), ("dotted", 3), ("dashed", 4), ("dashDot", 5), ("dashDotDot", 6), ("double", 7), ("medium", 8), ("mediumDashed", 9), ("mediumDashDot", 10),
    ("mediumDashDotDot", 11), ("slantDashDot", 12), ("thick", 13),
];

#[derive(Clone, Debug, Default)]
pub struct Font(Element);

#[derive(Debug, Default)]
struct Format {
    number: usize,
    font: usize,
    fill: usize,
    border: usize,
    alignment: Option<Element>,
    protection: Option<Element>,
    quoted: bool,
}

#[derive(Debug, Default)]
pub struct Families {
    pub major: Option<String>,
    pub minor: Option<String>,
}

#[derive(Debug, Default)]
struct Tables {
    fonts: Vec<Font>,
    fills: Vec<Element>,
    borders: Vec<Element>,
    formats: Vec<Format>,
    codes: HashMap<usize, String>,
}

pub struct Styles {
    tables: Tables,
    normal: Font,
    theme: Theme,
    families: Families,
}

#[derive(Clone, Copy, Default)]
struct Parts<'a> {
    number: Option<usize>,
    font: Option<&'a Font>,
    fill: Option<&'a Element>,
    border: Option<&'a Element>,
    alignment: Option<&'a Element>,
    protection: Option<&'a Element>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Lock {
    pub unlocked: bool,
    pub hidden: bool,
}

fn system_pattern(id: usize) -> Option<&'static str> {
    Some(match id {
        5 => "#,##0 \"₫\";-#,##0 \"₫\"",
        6 => "#,##0 \"₫\";[Red]-#,##0 \"₫\"",
        7 => "#,##0.00 \"₫\";-#,##0.00 \"₫\"",
        8 => "#,##0.00 \"₫\";[Red]-#,##0.00 \"₫\"",
        14 | 27..=31 | 36 | 50..=58 => SHORT_DATE,
        15 => "dd-mmm-yy",
        16 => "dd-mmm",
        22 => "dd/mm/yyyy h:mm",
        32..=35 => "h:mm:ss",
        37 => "#,##0;-#,##0",
        38 => "#,##0;[Red]-#,##0",
        39 => "#,##0.00;-#,##0.00",
        40 => "#,##0.00;[Red]-#,##0.00",
        41 => "_-* #,##0_-;-* #,##0_-;_-* \"-\"_-;_-@_-",
        42 => "_-* #,##0 \"₫\"_-;-* #,##0 \"₫\"_-;_-* \"-\" \"₫\"_-;_-@_-",
        43 => "_-* #,##0.00_-;-* #,##0.00_-;_-* \"-\"??_-;_-@_-",
        44 => "_-* #,##0.00 \"₫\"_-;-* #,##0.00 \"₫\"_-;_-* \"-\"?? \"₫\"_-;_-@_-",
        47 => "mm:ss.0",
        _ => return None,
    })
}

fn fixed_pattern(id: usize) -> Option<&'static str> {
    Some(match id {
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

fn system_code(code: &str) -> Option<&'static str> {
    let lower = code.get(..code.len().min(16)).unwrap_or(code).to_ascii_lowercase();
    let starts = |marks: [&str; 2]| marks.iter().any(|mark| lower.starts_with(mark));
    if starts(["[$-f800]", "[$-x-sysdate]"]) {
        Some(LONG_DATE)
    } else {
        starts(["[$-f400]", "[$-x-systime]"]).then_some(LONG_TIME)
    }
}

fn font_family(name: &str) -> &str {
    let is_segoe = name.get(..8).is_some_and(|start| start.eq_ignore_ascii_case("segoe ui")) && name[8..].chars().next().is_none_or(char::is_whitespace);
    if is_segoe { "Arial" } else { name }
}

fn whole(element: &Element, name: &str) -> Option<i64> {
    element.number(name).map(|value| value.trunc() as i64)
}

impl Font {
    pub fn new(element: Element) -> Self {
        Self(element)
    }

    fn value(&self, child: &str) -> Option<&str> {
        self.0.child(child)?.get("val")
    }

    fn is_set(&self, child: &str) -> bool {
        self.0.child(child).is_some_and(|element| !matches!(element.get("val"), Some("0" | "false")))
    }

    fn name(&self) -> Option<&str> {
        self.value("name").or_else(|| self.value("rFont"))
    }

    fn size(&self) -> Option<f64> {
        self.0.child("sz")?.number("val").filter(|size| *size > 0.0)
    }

    fn underline(&self) -> Option<&str> {
        let line = self.0.child("u")?.get("val").unwrap_or("single");
        (line != "none").then_some(line)
    }

    fn model(&self) -> Json {
        let mut model = Style::new();
        for (key, value) in [("name", self.name()), ("scheme", self.value("scheme")), ("vertAlign", self.value("vertAlign"))] {
            model.extend(value.map(|value| (key.to_owned(), Json::from(value))));
        }
        for (key, child) in [("bold", "b"), ("italic", "i"), ("strike", "strike"), ("outline", "outline")] {
            model.extend(self.is_set(child).then(|| (key.to_owned(), Json::Bool(true))));
        }
        for (key, child) in [("size", "sz"), ("family", "family"), ("charset", "charset")] {
            model.extend(self.0.child(child).and_then(|element| element.number("val")).map(|value| (key.to_owned(), number(value))));
        }
        model.extend(self.underline().map(|line| ("underline".to_owned(), if line == "single" { Json::Bool(true) } else { Json::from(line) })));
        model.extend(color::model(self.0.child("color")).map(|color| ("color".to_owned(), color)));
        Json::Object(model)
    }
}

impl Format {
    fn read(element: &Element) -> Self {
        let index = |name: &str| element.index(name).unwrap_or_default();
        Self {
            number: index("numFmtId"),
            font: index("fontId"),
            fill: index("fillId"),
            border: index("borderId"),
            alignment: element.child("alignment").cloned(),
            protection: element.child("protection").cloned(),
            quoted: element.is_on("quotePrefix"),
        }
    }
}

fn normal_font(root: &Element, fonts: &[Font]) -> Option<Font> {
    let named = || root.child("cellStyles").into_iter().flat_map(|styles| styles.children("cellStyle"));
    let normal = named().find(|style| style.get("builtinId") == Some("0")).or_else(|| named().find(|style| style.get("name") == Some("Normal")));
    let format = root.child("cellStyleXfs").and_then(|formats| formats.children("xf").nth(normal.and_then(|style| style.index("xfId")).unwrap_or_default()));
    fonts.get(format.and_then(|format| format.index("fontId")).unwrap_or_default()).cloned()
}

fn border_side(border: &Element, side: &str) -> Option<Json> {
    let edge = border.child(side)?;
    let mut model = Style::new();
    model.extend(edge.get("style").filter(|line| !line.is_empty()).map(|line| ("style".to_owned(), Json::from(line))));
    model.extend(color::model(edge.child("color")).map(|color| ("color".to_owned(), color)));
    (!model.is_empty()).then_some(Json::Object(model))
}

fn border_model(border: &Element) -> Json {
    let mut model = Style::new();
    for side in ["left", "right", "top", "bottom", "diagonal"] {
        let Some(mut edge) = border_side(border, side) else { continue };
        if side == "diagonal" {
            edge["up"] = Json::Bool(border.is_on("diagonalUp"));
            edge["down"] = Json::Bool(border.is_on("diagonalDown"));
        }
        model.insert(side.to_owned(), edge);
    }
    Json::Object(model)
}

fn fill_model(fill: &Element) -> Option<Json> {
    let pattern = fill.child("patternFill")?;
    let mut model = json!({ "type": "pattern", "pattern": pattern.get("patternType").unwrap_or("none") });
    for side in ["fgColor", "bgColor"] {
        if let Some(color) = color::model(pattern.child(side)) {
            model[side] = color;
        }
    }
    Some(model)
}

fn rotation(alignment: &Element) -> Option<i64> {
    whole(alignment, "textRotation").filter(|turn| (0..=180).contains(turn)).map(|turn| if turn > 90 { 90 - turn } else { turn })
}

fn alignment_model(alignment: &Element) -> Json {
    let mut model = Style::new();
    model.extend(alignment.get("horizontal").map(|value| ("horizontal".to_owned(), Json::from(value))));
    model.extend(alignment.get("vertical").map(|value| ("vertical".to_owned(), Json::from(if value == "center" { "middle" } else { value }))));
    for flag in ["wrapText", "shrinkToFit"] {
        model.extend(alignment.is_on(flag).then(|| (flag.to_owned(), Json::Bool(true))));
    }
    model.extend(whole(alignment, "indent").filter(|indent| *indent > 0).map(|indent| ("indent".to_owned(), Json::from(indent))));
    let turn = if whole(alignment, "textRotation") == Some(VERTICAL_TEXT) { Some(Json::from("vertical")) } else { rotation(alignment).map(Json::from) };
    model.extend(turn.map(|turn| ("textRotation".to_owned(), turn)));
    model.extend(alignment.get("readingOrder").map(|order| ("readingOrder".to_owned(), Json::from(if order == "2" { "rtl" } else { "ltr" }))));
    Json::Object(model)
}

fn lock_of(protection: Option<&Element>) -> Lock {
    protection.map_or_else(Lock::default, |protection| Lock { unlocked: matches!(protection.get("locked"), Some("0" | "false")), hidden: protection.get("hidden").is_some_and(is_on) })
}

pub fn plain_value(key: &str) -> Option<Json> {
    Some(match key {
        "bl" | "it" | "ht" | "vt" | "tb" | "stf" => json!(0),
        "ul" | "st" => json!({ "s": 0 }),
        "va" => json!(1),
        "cl" => json!({ "rgb": "#000000" }),
        "bg" => json!({ "rgb": "" }),
        "tr" => json!({ "a": 0 }),
        "pd" => json!({ "t": 0, "b": 2, "l": 2, "r": 2 }),
        "n" => json!({ "pattern": GENERAL }),
        "bd" => Json::Null,
        _ => return None,
    })
}

impl Styles {
    pub fn read(root: Option<&Element>, theme: Theme, families: Families) -> Self {
        let list = |group: &'static str, item: &'static str| root.and_then(|root| root.child(group)).into_iter().flat_map(move |group| group.children(item));
        let fonts: Vec<Font> = list("fonts", "font").cloned().map(Font::new).collect();
        let normal = root.and_then(|root| normal_font(root, &fonts)).unwrap_or_default();
        let tables = Tables {
            fills: list("fills", "fill").cloned().collect(),
            borders: list("borders", "border").cloned().collect(),
            formats: list("cellXfs", "xf").map(Format::read).collect(),
            codes: list("numFmts", "numFmt").filter_map(|format| Some((format.index("numFmtId")?, format.get("formatCode")?.to_owned()))).collect(),
            fonts,
        };
        Self { tables, normal, theme, families }
    }

    pub fn theme(&self) -> &Theme {
        &self.theme
    }

    pub fn normal_name(&self) -> &str {
        self.family(&self.normal).unwrap_or(DEFAULT_FONT)
    }

    pub fn normal_size(&self) -> f64 {
        self.normal.size().unwrap_or(DEFAULT_SIZE)
    }

    pub fn default_style(&self) -> Style {
        let mut style = Style::new();
        style.insert("ff".to_owned(), font_family(self.normal_name()).into());
        style.insert("fs".to_owned(), number(self.normal_size()));
        style.extend(self.normal.is_set("b").then(|| ("bl".to_owned(), json!(1))));
        style.extend(self.normal.is_set("i").then(|| ("it".to_owned(), json!(1))));
        style
    }

    fn family<'a>(&'a self, font: &'a Font) -> Option<&'a str> {
        let themed = match font.value("scheme") {
            Some("major") => self.families.major.as_deref(),
            Some("minor") => self.families.minor.as_deref(),
            _ => None,
        };
        themed.or_else(|| font.name()).filter(|name| !name.is_empty())
    }

    pub fn font_style(&self, font: &Font) -> Style {
        let mut style = Style::new();
        let mut set = |key: &str, value: Option<Json>| style.extend(value.map(|value| (key.to_owned(), value)));
        set("ff", self.family(font).map(|family| font_family(family).into()));
        set("fs", font.size().map(number));
        for (key, child) in [("bl", "b"), ("it", "i")] {
            let on = font.is_set(child);
            set(key, (on || self.normal.is_set(child)).then(|| u8::from(on).into()));
        }
        set("ul", font.underline().map(|line| if line.starts_with("double") { json!({ "s": 1, "t": DOUBLE_UNDERLINE }) } else { json!({ "s": 1 }) }));
        set("st", font.is_set("strike").then(|| json!({ "s": 1 })));
        set("va", font.value("vertAlign").and_then(|place| match place {
            "superscript" => Some(json!(3)),
            "subscript" => Some(json!(2)),
            _ => None,
        }));
        set("cl", self.theme.css(font.0.child("color")).filter(|color| color != "#000000").map(|color| json!({ "rgb": color })));
        style
    }

    pub fn cell_font(&self, format: usize) -> Style {
        self.parts(format).font.map(|font| self.font_style(font)).unwrap_or_default()
    }

    fn code(&self, id: usize) -> Option<&str> {
        if id == 0 {
            return None;
        }
        self.tables.codes.get(&id).map(String::as_str).or_else(|| system_pattern(id)).or_else(|| fixed_pattern(id)).filter(|code| *code != GENERAL)
    }

    fn is_system(&self, id: usize) -> bool {
        !self.tables.codes.contains_key(&id) && system_pattern(id).is_some()
    }

    fn number_format(&self, id: usize) -> Option<Json> {
        let code = self.code(id)?;
        if self.is_system(id) {
            return Some(json!({ "pattern": code, "excel": id }));
        }
        Some(system_code(code).map_or_else(|| json!({ "pattern": code }), |pattern| json!({ "pattern": pattern, "excel": code })))
    }

    fn parts(&self, index: usize) -> Parts<'_> {
        let Some(format) = self.tables.formats.get(index).filter(|_| index > 0) else { return Parts::default() };
        Parts {
            number: self.code(format.number).map(|_| format.number),
            font: self.tables.fonts.get(format.font),
            fill: self.tables.fills.get(format.fill),
            border: self.tables.borders.get(format.border),
            alignment: format.alignment.as_ref(),
            protection: format.protection.as_ref(),
        }
    }

    fn inherited(&self, row: usize, column: usize) -> Parts<'_> {
        let (row, column) = (self.parts(row), self.parts(column));
        Parts {
            number: row.number.or(column.number),
            font: row.font.or(column.font),
            fill: row.fill.or(column.fill),
            border: row.border.or(column.border),
            alignment: row.alignment.or(column.alignment),
            protection: row.protection.or(column.protection),
        }
    }

    pub fn cell_look(&self, format: usize) -> Style {
        self.look(self.parts(format))
    }

    pub fn empty_look(&self, row: usize, column: usize) -> Style {
        self.look(self.inherited(row, column))
    }

    pub fn is_quoted(&self, format: usize) -> bool {
        self.tables.formats.get(format).is_some_and(|format| format.quoted)
    }

    pub fn lock(&self, format: usize) -> Lock {
        lock_of(self.parts(format).protection)
    }

    pub fn empty_lock(&self, row: usize, column: usize) -> Lock {
        lock_of(self.inherited(row, column).protection)
    }

    pub fn spreads_center(&self, format: usize) -> bool {
        spreads(self.parts(format))
    }

    pub fn empty_spreads_center(&self, row: usize, column: usize) -> bool {
        spreads(self.inherited(row, column))
    }

    fn background(&self, fill: &Element) -> Option<String> {
        let pattern = fill.child("patternFill")?;
        let kind = pattern.get("patternType").filter(|kind| *kind != "none")?;
        let back = || if kind == "solid" { None } else { self.theme.fill_css(pattern.child("bgColor")) };
        self.theme.fill_css(pattern.child("fgColor")).or_else(back)
    }

    fn border(&self, border: &Element) -> Option<Json> {
        let line = |side: &str| {
            let edge = border.child(side)?;
            let kind = edge.get("style").filter(|kind| !kind.is_empty() && *kind != "none")?;
            let code = BORDER_LINES.iter().find(|(name, _)| *name == kind).map_or(1, |(_, code)| *code);
            Some(json!({ "s": code, "cl": { "rgb": self.theme.css(edge.child("color")).unwrap_or_else(|| "#000000".to_owned()) } }))
        };
        let mut sides = Style::new();
        for (side, key) in [("top", "t"), ("bottom", "b"), ("left", "l"), ("right", "r")] {
            sides.extend(line(side).map(|line| (key.to_owned(), line)));
        }
        for (flag, key) in [("diagonalDown", "tl_br"), ("diagonalUp", "bl_tr")] {
            sides.extend(line("diagonal").filter(|_| border.is_on(flag)).map(|line| (key.to_owned(), line)));
        }
        (!sides.is_empty()).then_some(Json::Object(sides))
    }

    fn look(&self, parts: Parts<'_>) -> Style {
        let mut style = parts.font.map(|font| self.font_style(font)).unwrap_or_default();
        let mut set = |key: &str, value: Option<Json>| style.extend(value.map(|value| (key.to_owned(), value)));
        set("bg", parts.fill.and_then(|fill| self.background(fill)).map(|color| json!({ "rgb": color })));
        if let Some(alignment) = parts.alignment {
            let horizontal = alignment.get("horizontal");
            set("ht", horizontal.and_then(|place| Some(json!(match place {
                "left" | "fill" => 1,
                "center" | "centerContinuous" => 2,
                "right" => 3,
                "justify" => 4,
                "distributed" => 6,
                _ => return None,
            }))));
            set("vt", alignment.get("vertical").and_then(|place| Some(json!(match place {
                "top" => 1,
                "center" | "justify" | "distributed" => 2,
                "bottom" => 3,
                _ => return None,
            }))));
            set("tb", alignment.is_on("wrapText").then(|| json!(3)));
            set("stf", alignment.is_on("shrinkToFit").then(|| json!(1)));
            let turned = rotation(alignment).filter(|turn| *turn != 0).map(|turn| json!({ "a": -turn }));
            set("tr", if whole(alignment, "textRotation") == Some(VERTICAL_TEXT) { Some(json!({ "a": 0, "v": 1 })) } else { turned });
            let indent = whole(alignment, "indent").filter(|indent| *indent > 0);
            set("pd", indent.map(|indent| {
                let mut padding = json!({ "t": 0, "b": 2, "l": 2, "r": 2 });
                padding[if horizontal == Some("right") { "r" } else { "l" }] = number(CELL_PADDING + indent as f64 * INDENT_PIXELS);
                padding
            }));
        }
        set("bd", parts.border.and_then(|border| self.border(border)));
        set("n", parts.number.and_then(|id| self.number_format(id)));
        style
    }

    pub fn line_model(&self, format: usize) -> Option<Json> {
        let parts = self.parts(format);
        let mut model = Style::new();
        let mut set = |key: &str, value: Option<Json>| model.extend(value.map(|value| (key.to_owned(), value)));
        set("numFmt", parts.number.and_then(|id| Some(Json::from(if self.is_system(id) { format!("[office23:{id}]{}", self.code(id)?) } else { self.code(id)?.to_owned() }))));
        set("font", parts.font.map(Font::model));
        set("border", parts.border.map(border_model));
        set("fill", parts.fill.and_then(fill_model));
        set("alignment", parts.alignment.map(alignment_model));
        let lock = lock_of(parts.protection);
        set("protection", (lock != Lock::default()).then(|| json!({ "locked": !lock.unlocked, "hidden": lock.hidden })));
        (!model.is_empty()).then_some(Json::Object(model))
    }

    pub fn column_look(&self, format: usize, normal: &Style) -> Option<Style> {
        let differs = |key: &str, value: &Json| value.is_object() || normal.get(key).cloned().or_else(|| plain_value(key)).as_ref() != Some(value);
        let look: Style = self.cell_look(format).into_iter().filter(|(key, value)| differs(key, value)).collect();
        (!look.is_empty()).then_some(look)
    }
}

fn spreads(parts: Parts<'_>) -> bool {
    parts.alignment.and_then(|alignment| alignment.get("horizontal")) == Some("centerContinuous")
}

pub fn own_style(mut style: Style, column: Option<&Style>, normal: &Style) -> Style {
    for key in column.into_iter().flat_map(Style::keys) {
        if !style.contains_key(key) {
            style.extend(normal.get(key).cloned().or_else(|| plain_value(key)).map(|value| (key.clone(), value)));
        }
    }
    style
}
