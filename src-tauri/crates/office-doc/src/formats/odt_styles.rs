use super::frame::{CellPlan, TablePlan};
use super::paint::{first_font, hex, in_points, Ink, Registry};
use super::xml::escaped;
use crate::format::TextAlign;
use crate::look::{BlockLook, Script};
use crate::markers::{Bullet, ListPlace};
use crate::node::{Kind, Node};
use crate::sheet::Sheet;
use office_paint::Color;

const PER_CENTIMETRE: f32 = 37.795_277;
const SIDES: [&str; 4] = ["top", "right", "bottom", "left"];
const LIST_STEP: f32 = 24.0;
const LEVELS: usize = 10;
const FORMATS: [(&str, &str); 6] = [("lower-alpha", "a"), ("lower-latin", "a"), ("upper-alpha", "A"), ("upper-latin", "A"), ("lower-roman", "i"), ("upper-roman", "I")];

#[derive(Default)]
pub(super) struct Styles {
    pub paragraphs: Registry,
    pub texts: Registry,
    pub lists: Registry,
    pub tables: Registry,
    pub columns: Registry,
    pub cells: Registry,
}

pub(super) fn cm(size: f32) -> String {
    format!("{:.3}cm", size / PER_CENTIMETRE)
}

fn face((font, size, color): (&str, f32, Color), flags: [(bool, &str); 5]) -> String {
    let font = escaped(font);
    let mut made = format!(" style:font-name=\"{font}\" fo:font-family=\"{font}\" fo:font-size=\"{size}pt\" fo:color=\"#{}\"", hex(color));
    made.extend(flags.iter().filter(|(on, _)| *on).map(|(_, words)| *words));
    made
}

pub(super) fn block_text(look: &BlockLook) -> String {
    let text = &look.text;
    let flags = [(true, if text.bold { " fo:font-weight=\"bold\"" } else { " fo:font-weight=\"normal\"" }), (true, if text.italic { " fo:font-style=\"italic\"" } else { " fo:font-style=\"normal\"" }), (text.underline, " style:text-underline-style=\"solid\""), (look.caps, " fo:text-transform=\"uppercase\""), (false, "")];
    format!("<style:text-properties{}/>", face((&first_font(&text.family), in_points(text.size), text.color), flags))
}

pub(super) fn block_shape(look: &BlockLook, (left, extra): (f32, &str)) -> String {
    let align = match look.align {
        TextAlign::Left => "start",
        TextAlign::Center => "center",
        TextAlign::Right => "end",
        TextAlign::Justify => "justify",
    };
    let mut made = format!("<style:paragraph-properties fo:margin-top=\"{}\" fo:margin-bottom=\"{}\" fo:margin-left=\"{}\" fo:margin-right=\"{}\" fo:text-indent=\"{}\" fo:text-align=\"{align}\" fo:line-height=\"{}%\"{extra}", cm(look.before), cm(look.after), cm(look.left + left), cm(look.right), cm(look.first), (look.line * 100.0).round());
    if let Some(fill) = look.fill {
        made += &format!(" fo:background-color=\"#{}\"", hex(fill));
    }
    if let Some(frame) = &look.border {
        let line = if frame.dashed { "dashed" } else { "solid" };
        made.extend(SIDES.iter().zip(frame.sides).filter(|(_, on)| *on).map(|(side, _)| format!(" fo:border-{side}=\"{}pt {line} #{}\"", frame.width, hex(frame.color))));
        made += &format!(" fo:padding=\"{}\"", cm(look.pad.1));
    }
    made + "/>"
}

fn list_position(depth: usize) -> String {
    let left = cm(LIST_STEP * (depth + 1) as f32);
    format!("<style:list-level-properties text:list-level-position-and-space-mode=\"label-alignment\"><style:list-level-label-alignment text:label-followed-by=\"listtab\" text:list-tab-stop-position=\"{left}\" fo:text-indent=\"-{}\" fo:margin-left=\"{left}\"/></style:list-level-properties>", cm(LIST_STEP))
}

pub(super) fn is_counted(place: &ListPlace) -> bool {
    place.kind == Kind::OrderedList && (matches!(place.style.as_str(), "decimal" | "decimal-leading-zero") || FORMATS.iter().any(|entry| entry.0 == place.style))
}

impl Styles {
    pub fn paragraph(&mut self, node: &Node, (shape, text): (&str, &str)) -> String {
        let parent = if node.kind == Kind::Heading { format!("Heading_20_{}", node.level().clamp(1, 6)) } else { "Standard".to_owned() };
        let master = if shape.contains("style:page-number") { " style:master-page-name=\"Standard\"" } else { "" };
        format!("P{}", self.paragraphs.number(format!(" style:parent-style-name=\"{parent}\"{master}>{shape}{text}")))
    }

    pub fn text(&mut self, ink: &Ink, look: &BlockLook) -> Option<String> {
        let script = match ink.script {
            Script::Raised => " style:text-position=\"super 58%\"",
            Script::Lowered => " style:text-position=\"sub 58%\"",
            Script::Plain => "",
        };
        let flags = [(ink.bold, " fo:font-weight=\"bold\""), (ink.italic, " fo:font-style=\"italic\""), (ink.underline, " style:text-underline-style=\"solid\""), (ink.strike, " style:text-line-through-style=\"solid\""), (true, script)];
        let is_plain = ink.font.is_none() && ink.size.is_none() && ink.color.is_none() && ink.wash.is_none() && script.is_empty() && flags.iter().all(|(on, words)| !on || words.is_empty());
        if is_plain {
            return None;
        }
        let family = first_font(&look.text.family);
        let font = ink.font.as_deref().unwrap_or(&family);
        let wash = ink.wash.map(|wash| format!(" fo:background-color=\"#{}\"", hex(wash))).unwrap_or_default();
        let made = face((font, ink.size.unwrap_or(in_points(look.text.size)), ink.color.unwrap_or(look.text.color)), flags);
        Some(format!("T{}", self.texts.number(format!("><style:text-properties{made}{wash}/>"))))
    }

    pub fn list(&mut self, place: &ListPlace, depth: usize) -> String {
        let level = depth.min(LEVELS - 1) + 1;
        let position = list_position(depth.min(LEVELS - 1));
        let entry = if is_counted(place) {
            let format = FORMATS.iter().find(|entry| entry.0 == place.style).map_or("1", |entry| entry.1);
            format!("<text:list-level-style-number text:level=\"{level}\" style:num-format=\"{format}\" style:num-suffix=\".\" text:start-value=\"{}\">{position}</text:list-level-style-number>", place.first)
        } else {
            let sign = match place.bullet(0) {
                Bullet::Shape(_) if place.kind != Kind::TaskList => super::bullets::label(place, 0, &Node::paragraph()),
                _ => String::new(),
            };
            match sign.is_empty() {
                true => format!("<text:list-level-style-number text:level=\"{level}\" style:num-format=\"\">{position}</text:list-level-style-number>"),
                false => format!("<text:list-level-style-bullet text:level=\"{level}\" text:bullet-char=\"{sign}\">{position}</text:list-level-style-bullet>"),
            }
        };
        format!("L{}", self.lists.number(entry))
    }

    pub fn table(&mut self, table: &Node, plan: &TablePlan) -> String {
        let align = table.word("tableAlign").filter(|align| matches!(align.as_str(), "center" | "right")).unwrap_or_else(|| "left".to_owned());
        format!("B{}", self.tables.number(format!("><style:table-properties style:width=\"{}\" table:align=\"{align}\" fo:margin-top=\"0.2cm\" fo:margin-bottom=\"0.2cm\" table:border-model=\"collapsing\"/>", cm(plan.widths.iter().sum()))))
    }

    pub fn column(&mut self, width: f32) -> String {
        format!("C{}", self.columns.number(format!("><style:table-column-properties style:column-width=\"{}\"/>", cm(width))))
    }

    pub fn cell(&mut self, plan: &CellPlan) -> String {
        let mut made = format!("><style:table-cell-properties style:vertical-align=\"{}\" fo:padding-top=\"{1}\" fo:padding-bottom=\"{1}\" fo:padding-left=\"{2}\" fo:padding-right=\"{2}\"", plan.low, cm(plan.pad.1), cm(plan.pad.0));
        if let Some(fill) = plan.look.fill {
            made += &format!(" fo:background-color=\"#{}\"", hex(fill));
        }
        for (side, line) in SIDES.iter().zip(plan.look.borders) {
            let line = line.map_or_else(|| "none".to_owned(), |(width, color)| format!("{}pt solid #{}", width as f32 * 0.75, hex(color)));
            made += &format!(" fo:border-{side}=\"{line}\"");
        }
        format!("D{}", self.cells.number(made + "/>"))
    }

    pub fn written(&self) -> String {
        let families = [("P", "paragraph", &self.paragraphs), ("T", "text", &self.texts), ("B", "table", &self.tables), ("C", "table-column", &self.columns), ("D", "table-cell", &self.cells)];
        let mut made = String::new();
        for (prefix, family, registry) in families {
            made.extend(registry.entries.iter().zip(1..).map(|(entry, number)| format!("<style:style style:name=\"{prefix}{number}\" style:family=\"{family}\"{entry}</style:style>")));
        }
        made.extend(self.lists.entries.iter().zip(1..).map(|(entry, number)| format!("<text:list-style style:name=\"L{number}\">{entry}</text:list-style>")));
        made
    }
}

pub(super) fn named(sheet: &Sheet, looks: &[(String, String)]) -> String {
    let font = escaped(&first_font(&sheet.text.family));
    let usual = format!("<style:default-style style:family=\"paragraph\"><style:text-properties style:font-name=\"{font}\" fo:font-family=\"{font}\" fo:font-size=\"{}pt\" fo:language=\"vi\" fo:country=\"VN\"/></style:default-style>", in_points(sheet.text.size));
    let entry = |(level, (shape, text)): (usize, &(String, String))| match level {
        0 => format!("<style:style style:name=\"Standard\" style:family=\"paragraph\" style:class=\"text\">{shape}{text}</style:style>"),
        _ => format!("<style:style style:name=\"Heading_20_{level}\" style:display-name=\"Heading {level}\" style:family=\"paragraph\" style:parent-style-name=\"Standard\" style:next-style-name=\"Standard\" style:default-outline-level=\"{level}\" style:class=\"text\">{shape}{text}</style:style>"),
    };
    usual + &looks.iter().enumerate().map(entry).collect::<String>()
}
