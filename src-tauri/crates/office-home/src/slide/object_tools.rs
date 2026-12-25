use super::design_tools::swatch;
use super::menus::LAYOUTS;
use super::pane::{Shown, Side};
use super::tools::{heading, tool, tool_row};
use crate::app::App;
use crate::desk::menus::{choice, Line};
use crate::desk::{choice_field, Form};
use crate::{sheet, Act, PaneRow, Popup, PopupRow};
use office_paint::Color;
use office_slide::{ElementId, ObjectRow, Order, ShapeMerge, SmartKind, TextChange, NUMBERINGS};
use slint::SharedString;

const MORE_FONTS: [&str; 6] = ["Be Vietnam Pro", "Calibri Light", "Cambria", "Georgia", "Montserrat", "Playfair Display"];
const GLOWS: [(&str, &str); 5] = [("Xanh ngọc", "#22D3EE"), ("Hồng", "#F472B6"), ("Vàng", "#FACC15"), ("Xanh lá", "#4ADE80"), ("Tím", "#A78BFA")];
const DARK_INK: &str = "#0F172A";
const ON_ROW: &[Line] = &[tool("Đổi tên…", "object:rename"), tool("Đưa lên một lớp", "object:up"), tool("Đưa xuống một lớp", "object:down"), Line::Rule];
const PICK_FIRST: &str = "Chọn một đối tượng trên trang chiếu trước.";

pub(super) fn font_names() -> Vec<&'static str> {
    let mut names: Vec<&str> = sheet::FONTS.into_iter().chain(MORE_FONTS).collect();
    names.sort_unstable();
    names
}

fn row_label(row: &ObjectRow, app: &App) -> String {
    row.named.clone().unwrap_or_else(|| app.text.t(row.kind))
}

impl App {
    pub(super) fn object_tool(&self, name: &str, given: &str) -> bool {
        match (name, given) {
            ("layout", _) => self.change_layout(given),
            ("objects", "") => self.toggle_pane(Side::Objects),
            ("objects", _) => self.change_deck(|deck, _| deck.document.hide_objects(deck.view.slide(), None, given == "hide")),
            ("object", _) => self.change_object(given),
            ("merge-shape", _) => ShapeMerge::read(given).into_iter().for_each(|merge| self.merge_shape(merge)),
            ("swap-font", _) => self.ask_font_swap(),
            ("numbering", _) => self.number_words(given),
            ("glow", _) => self.change_words(&TextChange::Glow(Color::parse(given))),
            ("animation-brush", _) => self.take_animation(),
            _ => return false,
        }
        true
    }

    fn change_layout(&self, given: &str) {
        if let Some((layout, _)) = given.parse::<usize>().ok().and_then(|index| LAYOUTS.get(index)) {
            self.restyle_deck(|deck, slide| {
                deck.document.change_layout(slide, *layout)?;
                deck.view.select(Vec::new());
                Ok(())
            });
        }
    }

    pub(super) fn layout_rows(&self) -> Vec<PopupRow> {
        let now = self.with_deck(|deck| deck.document.layout_of(deck.view.slide())).flatten();
        let rows = LAYOUTS.iter().enumerate().map(|(index, (layout, label))| tool_row(&self.text.t(label), &format!("layout:{index}"), Some(*layout) == now));
        std::iter::once(heading(self.text.t("Đổi bố cục trang:"))).chain(rows).collect()
    }

    fn number_words(&self, given: &str) {
        match NUMBERINGS.iter().find(|(format, _)| *format == given) {
            Some((format, _)) => self.change_words(&TextChange::Numbering(format)),
            None => self.change_words(&TextChange::Bullets(None)),
        }
    }

    fn numbering_rows(&self) -> Vec<PopupRow> {
        let now = self.with_deck(|deck| deck.picked().first().filter(|element| element.fields.text("bulletStyle").as_deref() == Some("number")).and_then(|element| element.fields.text("fieldFormat"))).flatten();
        let formats = NUMBERINGS.iter().map(|(format, label)| tool_row(label, &format!("numbering:{format}"), now.as_deref() == Some(*format)));
        formats.chain(self.lines(&[Line::Rule, tool("Không có", "numbering:none")])).collect()
    }

    pub(super) fn object_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::SlideRelayout => self.layout_rows(),
            Popup::SlideNumbering => self.numbering_rows(),
            Popup::SlideTextOutline => vec![choice(&self.text.t("Không viền"), Act::SlideTextOutline, "", false)],
            Popup::SlideGlow => {
                let glows = GLOWS.iter().map(|(label, color)| swatch(tool_row(&self.text.t(label), &format!("glow:{color}"), false), color, DARK_INK));
                std::iter::once(tool_row(&self.text.t("Không phát sáng"), "glow:", false)).chain(glows).collect()
            }
            Popup::SlideToSmart => SmartKind::ALL.iter().map(|(_, id, label)| tool_row(&self.text.t(label), &format!("smart-kind:{id}"), false)).collect(),
            Popup::SlideMerge => ShapeMerge::ALL.iter().map(|(_, id, label)| tool_row(&self.text.t(label), &format!("merge-shape:{id}"), false)).collect(),
            Popup::SlideObjects => {
                let is_hidden = self.pane_object().is_some_and(|row| row.is_hidden);
                self.lines(ON_ROW).into_iter().chain([tool_row(&self.text.t(if is_hidden { "Hiện" } else { "Ẩn" }), "object:toggle", false)]).collect()
            }
            _ => Vec::new(),
        }
    }

    pub(super) fn object_pane(&self) -> Shown {
        let (rows, picked) = self.with_deck(|deck| (deck.document.object_rows(deck.view.slide()), deck.picked_ids())).unwrap_or_default();
        let line = |row: &ObjectRow| PaneRow {
            label: row_label(row, self).into(),
            detail: if row.named.is_some() { self.text.t(row.kind).into() } else { SharedString::default() },
            value: row.id.as_ref().into(),
            on: picked.contains(&row.id),
            faded: row.is_hidden,
            ..PaneRow::default()
        };
        Shown {
            title: self.text.t("Ngăn chọn"),
            empty: self.text.t("Trang này chưa có đối tượng nào."),
            tools: vec![("Hiện tất cả", "objects:show"), ("Ẩn tất cả", "objects:hide")],
            rows: rows.iter().map(line).collect(),
        }
    }

    pub(super) fn select_object(&self, value: &str) {
        self.end_text();
        self.look_at_deck(|deck, _| {
            let found = deck.document.object_rows(deck.view.slide()).into_iter().find(|row| row.id.as_ref() == value);
            deck.view.select(found.into_iter().map(|row| row.id).collect());
            Ok(())
        });
    }

    fn pane_object(&self) -> Option<ObjectRow> {
        let id = self.slides_screen.pane.picked.borrow().clone();
        self.with_deck(|deck| deck.document.object_rows(deck.view.slide())).unwrap_or_default().into_iter().find(|row| row.id.as_ref() == id)
    }

    fn change_object(&self, what: &str) {
        let Some(row) = self.pane_object() else { return };
        let id: ElementId = row.id.clone();
        match what {
            "rename" => self.ask_name("Đổi tên đối tượng", &row_label(&row, self), move |deck, name| deck.document.rename_object(deck.view.slide(), &id, name)),
            "toggle" => self.change_deck(|deck, _| deck.document.hide_objects(deck.view.slide(), Some(&id), !row.is_hidden)),
            _ => {
                let order = if what == "up" { Order::Forward } else { Order::Backward };
                self.change_deck(|deck, _| deck.document.reorder(deck.view.slide(), std::slice::from_ref(&id), order));
            }
        }
    }

    fn merge_shape(&self, merge: ShapeMerge) {
        self.on_picked(|deck, slide, ids| match ids.first() {
            Some(id) => deck.document.merge_shape(slide, id, merge),
            None => Ok(()),
        });
    }

    fn ask_font_swap(&self) {
        self.end_text();
        let used = self.with_deck(|deck| deck.document.used_fonts()).unwrap_or_default();
        if used.is_empty() {
            return self.tell("Bài thuyết trình chưa có chữ nào.");
        }
        let names = font_names();
        self.ask_form(Form {
            title: "Thay phông chữ".into(),
            text: String::new(),
            agree: "Thay thế",
            fields: vec![choice_field("Thay phông", used.iter().map(SharedString::from).collect()), choice_field("Bằng phông", names.iter().map(|name| (*name).into()).collect())],
            submit: Box::new(move |_, fields| {
                let picked = |index: usize| usize::try_from(fields[index].picked).unwrap_or_default();
                let (from, to) = (used[picked(0)].clone(), names[picked(1)]);
                Ok(Box::new(move |app| app.swap_font(&from, to)))
            }),
        });
    }

    fn swap_font(&self, from: &str, to: &str) {
        let mut count = 0;
        self.restyle_deck(|deck, slide| {
            count = deck.document.replace_font(slide, from, to)?;
            Ok(())
        });
        self.tell(&self.text.fill("Đã thay phông {0} bằng {1} ({2} đối tượng)", &[from, to, &count.to_string()]));
    }

    fn take_animation(&self) {
        if self.slides_screen.motion.take().is_some() {
            return self.tell("Đã tắt sao chép hoạt hình");
        }
        let picked = self.with_deck(|deck| deck.view.selection().first().map(|id| deck.document.animation_brush(deck.view.slide(), id))).flatten();
        match picked {
            None => self.tell(PICK_FIRST),
            Some(None) => self.tell("Đối tượng này chưa có hoạt hình để sao chép"),
            Some(brush) => {
                self.slides_screen.motion.replace(brush);
                self.tell("Đã sao chép hoạt hình. Hãy bấm vào đối tượng khác để áp dụng");
            }
        }
    }

    pub(super) fn apply_animation(&self) {
        let has_target = self.with_deck(|deck| !deck.view.selection().is_empty()).unwrap_or_default();
        let Some(brush) = self.slides_screen.motion.borrow().clone().filter(|_| has_target) else { return };
        let mut is_done = false;
        self.on_picked(|deck, slide, ids| {
            is_done = deck.document.paint_animation(slide, ids, &brush)?;
            Ok(())
        });
        if is_done {
            self.slides_screen.motion.take();
        }
    }
}
