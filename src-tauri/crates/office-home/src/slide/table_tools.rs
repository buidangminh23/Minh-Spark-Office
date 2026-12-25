use super::forms::typed;
use super::format::next_size;
use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::sheet::color;
use crate::{Act, FormField, Popup, PopupRow};
use office_paint::Color;
use office_slide::{CellChange, CellLook, Kind, TableChange, TextAlign, VerticalAlign};

const MOST_COLUMNS: f64 = 30.0;
const MOST_ROWS: f64 = 60.0;
const SIZES: [(usize, usize); 8] = [(2, 2), (3, 2), (3, 3), (4, 3), (4, 4), (5, 4), (5, 5), (6, 6)];
const STYLES: [(&str, &str); 4] = [("Xanh", "#0078D4"), ("Cam", "#D83B01"), ("Lục", "#107C41"), ("Đen", "#0F172A")];
const STYLE_INK: &str = "#FFFFFF";
const ROWS: &[Line] = &[
    tool("Chèn hàng phía trên", "row:above"),
    tool("Chèn hàng phía dưới", "row:below"),
    tool("Chèn cột bên trái", "column:left"),
    tool("Chèn cột bên phải", "column:right"),
    Line::Rule,
    tool("Xóa hàng", "row:delete"),
    tool("Xóa cột", "column:delete"),
    Line::Rule,
    tool("Gộp ô", "cells:merge"),
    tool("Tách ô…", "cells:split"),
];

fn change_of(name: &str, given: &str) -> Option<TableChange> {
    Some(match (name, given) {
        ("row", "above") => TableChange::RowAbove,
        ("row", "below") => TableChange::RowBelow,
        ("row", "delete") => TableChange::DeleteRows,
        ("column", "left") => TableChange::ColumnLeft,
        ("column", "right") => TableChange::ColumnRight,
        ("column", "delete") => TableChange::DeleteColumns,
        ("cells", "merge") => TableChange::Merge,
        _ => return None,
    })
}

fn cell_change(act: Act, value: &str, look: &CellLook) -> Option<CellChange> {
    Some(match act {
        Act::Fill => CellChange::Fill(Color::parse(value).unwrap_or(Color::BLACK.with_alpha(0))),
        Act::Ink => CellChange::Ink(Color::parse(value)?),
        Act::Bold => CellChange::Bold(!look.bold),
        Act::Size => CellChange::Size(value.parse().ok()?),
        Act::Bigger => CellChange::Size(next_size(look.size, true)),
        Act::Smaller => CellChange::Size(next_size(look.size, false)),
        Act::Font => CellChange::Font(value.to_owned()),
        Act::Left => CellChange::Align(TextAlign::Left),
        Act::Center => CellChange::Align(TextAlign::Center),
        Act::Right => CellChange::Align(TextAlign::Right),
        Act::Top => CellChange::Vertical(VerticalAlign::Top),
        Act::Middle => CellChange::Vertical(VerticalAlign::Middle),
        Act::Bottom => CellChange::Vertical(VerticalAlign::Bottom),
        _ => return None,
    })
}

fn sizes(fields: &[FormField]) -> Option<(usize, usize)> {
    let counted = |field: &FormField, most: f64| typed(&field.value).filter(|count| count.fract() == 0.0 && (1.0..=most).contains(count));
    let [columns, rows] = fields else { return None };
    Some((counted(columns, MOST_COLUMNS)? as usize, counted(rows, MOST_ROWS)? as usize))
}

impl App {
    pub(super) fn table_tool(&self, name: &str, given: &str) -> bool {
        match (name, given) {
            ("cells", "split") => self.ask_split_cells(),
            ("row" | "column" | "cells", _) => {
                if let Some(change) = change_of(name, given) {
                    self.reshape(change);
                }
            }
            ("table", "") => self.ask_table(),
            ("table", _) => {
                if let Some((columns, rows)) = given.split_once('x').and_then(|(columns, rows)| Some((columns.parse().ok()?, rows.parse().ok()?))) {
                    self.add_part(|deck| deck.document.add_table(deck.view.slide(), rows, columns));
                }
            }
            ("table-header", _) => {
                let shown = self.has_table_header();
                self.on_picked(|deck, slide, ids| deck.document.set_table_header(slide, ids, !shown));
            }
            ("table-style", _) => self.on_picked(|deck, slide, ids| deck.document.set_table_colors(slide, ids, (given, STYLE_INK))),
            _ => return false,
        }
        true
    }

    fn has_table_header(&self) -> bool {
        self.with_deck(|deck| deck.picked().first().is_some_and(|element| element.fields.flag("tableHeaderRow"))).unwrap_or_default()
    }

    fn reshape(&self, change: TableChange) {
        let refused = if change == TableChange::Merge { "Kéo chọn từ hai ô trở lên để gộp." } else { "Chọn một bảng trên trang chiếu trước." };
        let mut changed = false;
        self.change_deck(|deck, fonts| {
            changed = deck.view.change_table(&mut deck.document, fonts, change)?;
            Ok(())
        });
        if !changed {
            self.tell(refused);
        }
    }

    pub(super) fn table_menu_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::SlideTable => {
                let sized = SIZES.iter().map(|(columns, rows)| tool_row(&self.text.fill("Bảng {0}x{1}", &[&columns.to_string(), &rows.to_string()]), &format!("table:{columns}x{rows}"), false));
                sized.chain(self.lines(&[Line::Rule, tool("Chèn bảng…", "table")])).collect()
            }
            Popup::SlideRows => self.lines(ROWS),
            Popup::SlideTableStyle => {
                let header = [tool_row(&self.text.t("Dòng tiêu đề"), "table-header", self.has_table_header()), heading(self.text.t("Kiểu bảng"))];
                header.into_iter().chain(STYLES.iter().map(|(label, fill)| PopupRow { back: color(fill), ink: color(STYLE_INK), strong: true, ..tool_row(&self.text.t(label), &format!("table-style:{fill}"), false) })).collect()
            }
            _ => Vec::new(),
        }
    }

    pub(super) fn table_cell_act(&self, act: Act, value: &str) -> bool {
        let look = self.with_deck(|deck| deck.picked().first().filter(|element| element.kind == Kind::Table).and_then(|_| deck.view.cell_look(&deck.document))).flatten();
        let Some(change) = look.and_then(|look| cell_change(act, value, &look)) else { return false };
        self.change_deck(|deck, _| deck.view.change_cells(&mut deck.document, &change).map(|_| ()));
        true
    }

    fn ask_sizes(&self, (title, agree): (&'static str, &'static str), (columns, rows): (&str, &str), done: impl Fn(&App, usize, usize) + Copy + 'static) {
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree,
            fields: vec![text_field("Số cột", columns), text_field("Số hàng", rows)],
            submit: Box::new(move |app, fields| {
                let Some((columns, rows)) = sizes(fields) else { return Err(app.text.t("Nhập số cột từ 1 đến 30 và số hàng từ 1 đến 60.")) };
                Ok(Box::new(move |app| done(app, columns, rows)))
            }),
        });
    }

    fn ask_table(&self) {
        self.ask_sizes(("Chèn bảng", "Chèn"), ("4", "3"), |app, columns, rows| app.add_part(|deck| deck.document.add_table(deck.view.slide(), rows, columns)));
    }

    fn ask_split_cells(&self) {
        self.ask_sizes(("Tách ô", "Tách ô"), ("2", "1"), |app, columns, rows| app.reshape(TableChange::Split { rows, columns }));
    }
}
