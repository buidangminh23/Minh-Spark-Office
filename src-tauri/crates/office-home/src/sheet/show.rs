use super::entry::Typing;
use super::menus::number_label;
use super::Book;
use crate::app::App;
use crate::{SaveState, SheetTab, Spot, Stats, Tools};
use office_sheet::{cell_name, flag, Area, SheetId, Style, Value, GENERAL_PATTERN};
use slint::{Color, Model, ModelRc, SharedString, VecModel};
use std::time::Duration;

const COUNT_DELAY: Duration = Duration::from_millis(60);
const DEFAULT_FONT: &str = "Arial";
const DEFAULT_SIZE: f64 = 11.0;
const PIXELS_PER_POINT: f32 = 4.0 / 3.0;
const TOP: u64 = 1;
const MIDDLE: u64 = 2;
const LEFT: u64 = 1;
const CENTER: u64 = 2;
const RIGHT: u64 = 3;
const WRAPPED: u64 = 3;

fn sync<T: Clone + PartialEq + 'static>(model: &VecModel<T>, rows: Vec<T>) {
    if model.row_count() == rows.len() {
        for (index, row) in rows.into_iter().enumerate() {
            if model.row_data(index).as_ref() != Some(&row) {
                model.set_row_data(index, row);
            }
        }
    } else {
        model.set_vec(rows);
    }
}

pub(super) fn color(text: &str) -> Color {
    let painted = office_paint::Color::parse(text);
    painted.map_or(Color::default(), |color| Color::from_rgb_u8(color.red, color.green, color.blue))
}

fn number_of(style: Option<&Style>, key: &str) -> u64 {
    style.and_then(|style| style.get(key)).and_then(serde_json::Value::as_u64).unwrap_or_default()
}

pub(super) fn font_size(style: Option<&Style>) -> f64 {
    style.and_then(|style| style.get("fs")).and_then(serde_json::Value::as_f64).unwrap_or(DEFAULT_SIZE)
}

pub(super) fn font_name(style: Option<&Style>) -> &str {
    style.and_then(|style| style.get("ff")).and_then(serde_json::Value::as_str).unwrap_or(DEFAULT_FONT)
}

pub(super) fn grouped(number: f64, vietnamese: bool) -> String {
    let rounded = format!("{:.2}", number.abs());
    let (whole, fraction) = rounded.split_once('.').unwrap_or((&rounded, ""));
    let (group, point) = if vietnamese { ('.', ',') } else { (',', '.') };
    let mut text = String::new();
    for (index, digit) in whole.chars().enumerate() {
        if index > 0 && (whole.len() - index).is_multiple_of(3) {
            text.push(group);
        }
        text.push(digit);
    }
    let fraction = fraction.trim_end_matches('0');
    if !fraction.is_empty() {
        text.push(point);
        text.push_str(fraction);
    }
    if number < 0.0 && text.contains(|digit: char| ('1'..='9').contains(&digit)) { format!("-{text}") } else { text }
}

impl Book {
    pub(super) fn active_area(&self) -> Area {
        let (row, column) = self.view.picked.active;
        let merged = self.document.sheet(&self.view.sheet).ok().and_then(|sheet| sheet.merge_at(row, column));
        merged.unwrap_or(Area::cell(row, column))
    }

    pub(super) fn active_style(&self) -> Option<&Style> {
        let (row, column) = self.view.picked.active;
        self.document.style_of(self.document.sheet(&self.view.sheet).ok()?.cell(row, column))
    }

    fn tools(&self) -> Tools {
        let style = self.active_style();
        let (row, column) = self.view.picked.active;
        let sheet = self.document.sheet(&self.view.sheet).ok();
        let pattern = sheet.and_then(|sheet| self.document.pattern_of(sheet.cell(row, column)));
        let (vertical, horizontal) = (number_of(style, "vt"), number_of(style, "ht"));
        Tools {
            bold: flag(style, "bl"),
            italic: flag(style, "it"),
            underline: flag(style, "ul"),
            strike: flag(style, "st"),
            wrap: number_of(style, "tb") == WRAPPED,
            merged: sheet.is_some_and(|sheet| sheet.merge_at(row, column).is_some()),
            painter: false,
            top: vertical == TOP,
            middle: vertical == MIDDLE,
            bottom: vertical > MIDDLE,
            left: horizontal == LEFT,
            center: horizontal == CENTER,
            right: horizontal == RIGHT,
            gridlines: sheet.is_none_or(|sheet| sheet.gridlines),
            frozen: sheet.is_some_and(|sheet| sheet.frozen() != (0, 0)),
            font: font_name(style).into(),
            size: slint::format!("{}", font_size(style)),
            number: number_label(pattern.unwrap_or(GENERAL_PATTERN)).into(),
        }
    }

    fn spot(&self, typing: Option<&Typing>) -> Spot {
        let area = typing.map_or_else(|| self.active_area(), |typing| typing.area);
        let here = typing.is_none_or(|typing| typing.sheet == self.view.sheet);
        let (rect, style) = (self.view.rect_of(area), self.active_style());
        Spot {
            x: rect.x,
            y: rect.y,
            width: rect.width.max(1.0),
            height: rect.height.max(1.0),
            shown: here,
            size: font_size(style) as f32 * PIXELS_PER_POINT * self.view.zoom(),
            bold: flag(style, "bl"),
            italic: flag(style, "it"),
            font: font_name(style).into(),
        }
    }

    fn sheet_tabs(&self) -> Vec<SheetTab> {
        let shown = self.document.sheets().filter(|sheet| !sheet.hidden);
        shown.map(|sheet| SheetTab { id: (&*sheet.id).into(), name: (&*sheet.name).into(), active: sheet.id == self.view.sheet, color: sheet.tab_color.as_deref().map_or(Color::default(), color) }).collect()
    }

    fn stats(&self) -> Stats {
        let area = self.view.picked.area;
        let Ok(sheet) = self.document.sheet(&self.view.sheet) else { return Stats::default() };
        if area.is_single() {
            return Stats::default();
        }
        let vietnamese = self.document.uses_vietnamese_numbers();
        let (mut count, mut numbers, mut sum, mut least, mut most) = (0_u32, 0_u32, 0.0, f64::INFINITY, f64::NEG_INFINITY);
        for (&row, cells) in sheet.cells.range(area.top..=area.bottom) {
            for (&column, _) in cells.range(area.left..=area.right) {
                let value = self.document.value_at(&sheet.id, row, column);
                count += u32::from(!value.is_empty());
                if let Value::Number(number) = value {
                    numbers += 1;
                    sum += number;
                    least = least.min(number);
                    most = most.max(number);
                }
            }
        }
        let shown = |on: bool, number: f64| if on { grouped(number, vietnamese).into() } else { SharedString::default() };
        Stats {
            count: if count > 0 { slint::format!("{count}") } else { SharedString::default() },
            sum: shown(numbers > 0, sum),
            average: shown(numbers > 0, sum / f64::from(numbers.max(1))),
            range: if numbers > 1 { slint::format!("{} .. {}", grouped(least, vietnamese), grouped(most, vietnamese)) } else { SharedString::default() },
        }
    }
}

impl App {
    pub(crate) fn show_documents(&self) {
        let current = self.desk.current.borrow().clone();
        let books = self.desk.books.borrow();
        let tab = |book: &Book| SheetTab { id: book.meta.id.as_str().into(), name: book.meta.name.as_str().into(), active: book.meta.id == current, color: Color::default() };
        sync(&self.desk.documents, books.iter().map(tab).collect());
    }

    pub(crate) fn show_book(&self) {
        self.show_documents();
        self.show_place();
        let shown = self.with_book(|book| {
            let sheet = book.document.sheet(&book.view.sheet).map_or(SharedString::default(), |sheet| (&*sheet.name).into());
            (book.meta.name.clone(), book.sheet_tabs(), sheet, book.document.can_undo(), book.document.can_redo())
        });
        let Some((title, tabs, sheet, undo, redo)) = shown else { return };
        sync(&self.desk.tabs, tabs);
        let sheets = self.sheets();
        sheets.set_title(title.into());
        sheets.set_sheet_name(sheet);
        sheets.set_can_undo(undo);
        sheets.set_can_redo(redo);
        self.show_state();
    }

    pub(crate) fn show_state(&self) {
        let state = self.with_book(|book| if book.saving { SaveState::Saving } else if book.document.is_changed() { SaveState::Unsaved } else { SaveState::Saved });
        self.sheets().set_state(state.unwrap_or(SaveState::Saved));
        self.sheets().set_auto_save(self.desk.auto_save.get());
    }

    pub(crate) fn show_place(&self) {
        let typing = self.desk.typing.borrow();
        let shown = self.with_book(|book| {
            let (row, column) = book.view.picked.active;
            let text = if typing.is_none() { book.document.editable_at(&book.view.sheet, row, column) } else { String::new() };
            (cell_name(row, column), book.view.picked.area.label(), text, book.tools(), (book.view.zoom() * 100.0).round() as i32)
        });
        let Some((address, range, text, mut tools, zoom)) = shown else { return };
        let sheets = self.sheets();
        tools.painter = self.desk.brush.borrow().is_some();
        sheets.set_tools(tools);
        sheets.set_range(range.into());
        sheets.set_zoom(zoom);
        sheets.set_editing(typing.is_some());
        if typing.is_none() {
            sheets.set_address(address.into());
            sheets.set_entry(text.into());
            sheets.set_typed("".into());
        }
        drop(typing);
        self.show_scroll();
        self.count_soon();
    }

    pub(crate) fn show_scroll(&self) {
        let typing = self.desk.typing.borrow();
        let shown = self.with_book(|book| (book.spot(typing.as_ref()), book.view.extent(), book.view.visible(), book.view.scrolled()));
        let Some((spot, extent, visible, scrolled)) = shown else { return };
        let share = |scrolled: f64, extent: f64, visible: f64| if extent > visible { (scrolled / (extent - visible)) as f32 } else { 0.0 };
        let sheets = self.sheets();
        sheets.set_spot(spot);
        sheets.set_page_x((visible.0 / extent.0) as f32);
        sheets.set_page_y((visible.1 / extent.1) as f32);
        sheets.set_scroll_x(share(scrolled.0, extent.0, visible.0));
        sheets.set_scroll_y(share(scrolled.1, extent.1, visible.1));
        self.paint_soon();
    }

    fn count_soon(&self) {
        self.desk.counting.start(slint::TimerMode::SingleShot, COUNT_DELAY, || {
            Self::with_current(|app| {
                if let Some(stats) = app.with_book(|book| book.stats()) {
                    app.sheets().set_stats(stats);
                }
            });
        });
    }

    pub(crate) fn attach_models(&self) {
        let sheets = self.sheets();
        sheets.set_documents(ModelRc::from(self.desk.documents.clone()));
        sheets.set_tabs(ModelRc::from(self.desk.tabs.clone()));
        sheets.set_rows(ModelRc::from(self.desk.rows.clone()));
        sheets.set_swatches(ModelRc::from(self.desk.swatches.clone()));
    }

    pub(crate) fn show_sheet(&self, id: &SheetId) {
        let shown = self.with_book(|book| book.view.show(&book.document, id.clone()));
        if let Some(Err(error)) = shown {
            eprintln!("sheet: {error}");
        }
        self.show_book();
    }
}
