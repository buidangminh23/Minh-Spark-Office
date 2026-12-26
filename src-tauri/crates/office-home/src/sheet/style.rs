use super::cells::{data_area, within_used};
use super::show::{font_size, DEFAULT_SIZE};
use crate::app::App;
use crate::Act;
use office_sheet::{flag, set_flag, with_decimals, Area, Axis, Document, Picked, SheetError, SheetId, Style, Value};
use serde_json::{json, Value as Json};

pub(super) const FONT_SIZES: [&str; 15] = ["8", "9", "10", "11", "12", "13", "14", "16", "18", "20", "24", "28", "36", "48", "72"];
const SIZE_STEP: f64 = 10.0;
const LEAST_SIZE: f64 = 6.0;
const LINE_COLOR: &str = "#0f172a";
const WRAPPED: u8 = 3;
const MOST_STYLED: u64 = 10_000;

pub(super) struct Preset {
    pub name: &'static str,
    pub back: &'static str,
    pub ink: &'static str,
    pub bold: bool,
    italic: bool,
    border: &'static str,
    pattern: &'static str,
}

const fn preset(name: &'static str, back: &'static str, ink: &'static str, bold: bool, border: &'static str) -> Preset {
    Preset { name, back, ink, bold, italic: false, border, pattern: "" }
}

pub(super) const PRESETS: [Preset; 10] = [
    preset("Bình thường (Normal)", "#ffffff", "#0f172a", false, ""),
    preset("Đạt (Good)", "#dcfce7", "#166534", true, ""),
    preset("Cảnh báo (Bad)", "#fee2e2", "#991b1b", true, ""),
    preset("Trung tính (Neutral)", "#fef9c3", "#854d0e", false, ""),
    preset("Công thức (Calculation)", "#f1f5f9", "#c2410c", true, "#94a3b8"),
    Preset { pattern: "#,##0", ..preset("Tổng cộng (Total)", "#ecfdf5", "#065f46", true, "#107c41") },
    preset("Tiêu đề Xanh", "#107c41", "#ffffff", true, ""),
    preset("Tiêu đề Dương", "#1d4ed8", "#ffffff", true, ""),
    preset("Tiêu đề Tím", "#4338ca", "#ffffff", true, ""),
    Preset { italic: true, ..preset("Điểm nhấn (Accent)", "#fffbeb", "#92400e", false, "#f59e0b") },
];

pub(super) struct TableLook {
    pub name: &'static str,
    pub head: &'static str,
    stripe: &'static str,
    total: &'static str,
    border: &'static str,
}

const fn table(name: &'static str, head: &'static str, stripe: &'static str, total: &'static str, border: &'static str) -> TableLook {
    TableLook { name, head, stripe, total, border }
}

pub(super) const TABLES: [TableLook; 6] = [
    table("Excel Emerald", "#107c41", "#f0fdf4", "#dcfce7", "#86efac"),
    table("Ocean Corporate", "#1d4ed8", "#eff6ff", "#dbeafe", "#93c5fd"),
    table("Executive Indigo", "#3730a3", "#eef2ff", "#e0e7ff", "#a5b4fc"),
    table("Accounting Teal", "#0f766e", "#f0fdfa", "#ccfbf1", "#5eead4"),
    table("Inventory Amber", "#b45309", "#fffbeb", "#fef3c7", "#fcd34d"),
    table("Minimal Slate", "#1e293b", "#f8fafc", "#e2e8f0", "#cbd5e1"),
];

#[derive(Clone, Copy)]
enum Stroke {
    Thin = 1,
    Dashed = 4,
    Double = 7,
    Medium = 8,
}

#[derive(Clone, Copy, Default)]
struct Sides {
    top: Option<Stroke>,
    bottom: Option<Stroke>,
    left: Option<Stroke>,
    right: Option<Stroke>,
    inner: Option<Stroke>,
}

impl Sides {
    fn around(stroke: Stroke) -> Self {
        let side = Some(stroke);
        Self { top: side, bottom: side, left: side, right: side, inner: None }
    }

    fn all(stroke: Stroke) -> Self {
        Self { inner: Some(stroke), ..Self::around(stroke) }
    }
}

fn paint(style: &mut Style, key: &str, color: &str) {
    style.insert(key.to_owned(), if color.is_empty() { Json::Null } else { json!({ "rgb": color }) });
}

fn draw_borders(style: &mut Style, (row, column): (u32, u32), area: Area, sides: Sides, color: &str) {
    let mut borders = style.get("bd").and_then(Json::as_object).cloned().unwrap_or_default();
    let edges = [("t", row == area.top, sides.top), ("b", row == area.bottom, sides.bottom), ("l", column == area.left, sides.left), ("r", column == area.right, sides.right)];
    for (key, outer, stroke) in edges {
        if let Some(stroke) = if outer { stroke } else { sides.inner } {
            borders.insert(key.to_owned(), json!({ "s": stroke as u8, "cl": { "rgb": color } }));
        }
    }
    style.insert("bd".to_owned(), Json::Object(borders));
}

fn next_size(size: f64, up: bool) -> f64 {
    let mut sizes = FONT_SIZES.iter().filter_map(|size| size.parse::<f64>().ok());
    if up {
        sizes.find(|next| *next > size).unwrap_or(size + SIZE_STEP)
    } else {
        sizes.rfind(|next| *next < size).unwrap_or((size - 1.0).max(LEAST_SIZE))
    }
}

fn restyle(document: &mut Document, sheet: &SheetId, area: Area, change: impl Fn(u32, u32, &mut Style)) -> Result<(), SheetError> {
    let whole = u64::from(area.rows()) * u64::from(area.columns()) <= MOST_STYLED;
    let area = if whole { area } else { within_used(document, sheet, area)? };
    document.restyle(sheet, area, change)
}

fn is_total(document: &Document, sheet: &SheetId, area: Area) -> bool {
    let first = (area.left..=area.right).map(|column| document.value_at(sheet, area.bottom, column)).find(|value| !value.is_empty());
    matches!(first, Some(Value::Text(text)) if ["tổng", "total"].iter().any(|word| text.trim().to_lowercase().starts_with(word)))
}

fn merge_lanes(document: &mut Document, sheet: &SheetId, area: Area, axis: Axis) -> Result<(), SheetError> {
    let area = within_used(document, sheet, area)?;
    document.as_one(|document| {
        let (first, last) = super::cells::span(area, axis);
        (first..=last).try_for_each(|line| document.merge(sheet, if axis == Axis::Rows { Area { top: line, bottom: line, ..area } } else { Area { left: line, right: line, ..area } }, false))
    })
}

impl App {
    fn restyle(&self, change: impl Fn(u32, u32, &mut Style)) {
        self.edit(|document, sheet, picked| restyle(document, sheet, picked.area, change));
    }

    fn set_style(&self, key: &str, value: &Json) {
        self.restyle(|_, _, style| {
            style.insert(key.to_owned(), value.clone());
        });
    }

    fn toggle_flag(&self, key: &str) {
        let on = self.with_book(|book| !flag(Some(&book.active_style()), key)).unwrap_or(true);
        self.restyle(|_, _, style| set_flag(style, key, on));
    }

    fn change_size(&self, up: bool) {
        let usual = self.with_book(|book| font_size(Some(&book.document.base_style(&book.view.sheet)))).unwrap_or(DEFAULT_SIZE);
        self.restyle(|_, _, style| {
            let size = if style.contains_key("fs") { font_size(Some(style)) } else { usual };
            let next = next_size(size, up);
            style.insert("fs".to_owned(), json!(next));
        });
    }

    fn draw(&self, name: &str) {
        let (thin, medium) = (Some(Stroke::Thin), Stroke::Medium);
        let sides = match name {
            "all" => Sides::all(Stroke::Thin),
            "outside" => Sides::around(Stroke::Thin),
            "thick" => Sides::around(medium),
            "bottom" => Sides { bottom: thin, ..Sides::default() },
            "accounting" => Sides { top: thin, bottom: Some(Stroke::Double), ..Sides::default() },
            "dashed" => Sides::all(Stroke::Dashed),
            _ => return self.set_style("bd", &Json::Null),
        };
        self.edit(|document, sheet, picked| {
            let area = within_used(document, sheet, picked.area)?;
            document.restyle(sheet, area, |row, column, style| draw_borders(style, (row, column), area, sides, LINE_COLOR))
        });
    }

    fn change_decimals(&self, delta: i32) {
        let next = self.with_book(|book| {
            let (row, column) = book.view.picked.active;
            let sheet = book.document.sheet(&book.view.sheet).ok()?;
            with_decimals(book.document.pattern_of(sheet.cell(row, column)), delta)
        });
        if let Some(Some(pattern)) = next {
            self.set_style("n", &json!({ "pattern": pattern }));
        }
    }

    fn apply_preset(&self, preset: &Preset) {
        self.edit(|document, sheet, picked| {
            let area = within_used(document, sheet, picked.area)?;
            document.restyle(sheet, area, |row, column, style| {
                paint(style, "bg", preset.back);
                paint(style, "cl", preset.ink);
                set_flag(style, "bl", preset.bold);
                set_flag(style, "it", preset.italic);
                if !preset.border.is_empty() {
                    draw_borders(style, (row, column), area, Sides::around(Stroke::Thin), preset.border);
                }
                if !preset.pattern.is_empty() {
                    style.insert("n".to_owned(), json!({ "pattern": preset.pattern }));
                }
            })
        });
    }

    fn format_table(&self, look: &TableLook) {
        let Some(area) = self.edit(|document, sheet, picked: Picked| {
            let area = data_area(document, sheet, picked.area)?;
            let total = area.rows() > 1 && is_total(document, sheet, area);
            document.restyle(sheet, area, |row, column, style| {
                draw_borders(style, (row, column), area, Sides::all(Stroke::Thin), look.border);
                let (back, ink, strong) = if row == area.top {
                    style.insert("ht".to_owned(), json!(2));
                    style.insert("vt".to_owned(), json!(2));
                    (look.head, "#ffffff", true)
                } else if total && row == area.bottom {
                    (look.total, LINE_COLOR, true)
                } else {
                    (if (row - area.top).is_multiple_of(2) { look.stripe } else { "#ffffff" }, LINE_COLOR, false)
                };
                paint(style, "bg", back);
                paint(style, "cl", ink);
                if strong {
                    set_flag(style, "bl", true);
                }
            })?;
            Ok(area)
        }) else {
            return;
        };
        self.tell(&self.text.fill("Đã định dạng Bảng chuyên nghiệp ({0}) cho vùng {1}", &[look.name, &area.label()]));
    }

    fn merge(&self) {
        self.edit(|document, sheet, picked| {
            let merged = document.sheet(sheet)?.merges.contains(&picked.area);
            if merged { document.unmerge(sheet, picked.area) } else { document.merge(sheet, picked.area, true) }
        });
    }

    pub(super) fn font_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::Font => self.set_style("ff", &json!(value)),
            Act::Size => self.set_style("fs", &json!(value.parse::<f64>().unwrap_or(11.0))),
            Act::Bigger => self.change_size(true),
            Act::Smaller => self.change_size(false),
            Act::Bold => self.toggle_flag("bl"),
            Act::Italic => self.toggle_flag("it"),
            Act::Underline => self.toggle_flag("ul"),
            Act::Strike => self.toggle_flag("st"),
            Act::Border => self.draw(value),
            Act::Fill => self.restyle(|_, _, style| paint(style, "bg", value)),
            Act::Ink => self.restyle(|_, _, style| paint(style, "cl", value)),
            _ => return false,
        }
        true
    }

    pub(super) fn layout_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::Top => self.set_style("vt", &json!(1)),
            Act::Middle => self.set_style("vt", &json!(2)),
            Act::Bottom => self.set_style("vt", &json!(3)),
            Act::Left => self.set_style("ht", &json!(1)),
            Act::Center => self.set_style("ht", &json!(2)),
            Act::Right => self.set_style("ht", &json!(3)),
            Act::Wrap => self.set_style("tb", &if self.editor().get_tools().wrap { Json::Null } else { json!(WRAPPED) }),
            Act::Merge => self.merge(),
            Act::MergeAcross => drop(self.edit(|document, sheet, picked| merge_lanes(document, sheet, picked.area, Axis::Rows))),
            Act::MergeDown => drop(self.edit(|document, sheet, picked| merge_lanes(document, sheet, picked.area, Axis::Columns))),
            Act::Unmerge => drop(self.edit(|document, sheet, picked| document.unmerge(sheet, picked.area))),
            Act::Number => self.set_style("n", &json!({ "pattern": value })),
            Act::MoreDecimals => self.change_decimals(1),
            Act::FewerDecimals => self.change_decimals(-1),
            Act::Style => value.parse().ok().and_then(|index: usize| PRESETS.get(index)).into_iter().for_each(|preset| self.apply_preset(preset)),
            Act::Table => value.parse().ok().and_then(|index: usize| TABLES.get(index)).into_iter().for_each(|look| self.format_table(look)),
            _ => return false,
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes_step_through_the_list_and_past_its_ends() {
        assert_eq!((next_size(11.0, true), next_size(11.0, false)), (12.0, 10.0));
        assert_eq!((next_size(72.0, true), next_size(6.0, false)), (82.0, 6.0));
    }
}
