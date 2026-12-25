use crate::app::App;
use crate::sheet::color;
use crate::{Act, Popup, PopupRow, Swatch};
use office_core::FileKind;
use slint::{ComponentHandle, Model};

const LINE_HEIGHT: f32 = 30.0;

pub(crate) const COLORS: [&str; 40] = [
    "#000000", "#1e293b", "#334155", "#64748b", "#94a3b8", "#cbd5e1", "#e2e8f0", "#f8fafc", "#ffffff", "#dc2626", "#ea580c", "#d97706", "#ca8a04", "#16a34a", "#107c41", "#0d9488", "#0284c7", "#2563eb", "#4f46e5", "#7c3aed", "#db2777",
    "#fee2e2", "#ffedd5", "#fef3c7", "#fef9c3", "#dcfce7", "#d1fae5", "#ccfbf1", "#e0f2fe", "#dbeafe", "#e0e7ff", "#ede9fe", "#fce7f3", "#991b1b", "#9a3412", "#166534", "#065f46", "#1e40af", "#3730a3", "#5b21b6",
];

pub(crate) enum Line {
    Title(&'static str),
    Rule,
    Do(&'static str, Act, &'static str),
}

pub(crate) struct Menu {
    pub rows: Vec<PopupRow>,
    pub colors: Option<(String, Act, &'static [&'static str])>,
}

pub(crate) fn choice(label: &str, act: Act, value: &str, on: bool) -> PopupRow {
    PopupRow { label: label.into(), act, value: value.into(), on, ..PopupRow::default() }
}

impl App {
    pub(crate) fn line_row(&self, line: &Line, range: &str) -> PopupRow {
        match line {
            Line::Title(text) => PopupRow { title: true, label: self.text.fill(text, &[range]).into(), ..PopupRow::default() },
            Line::Rule => PopupRow { line: true, ..PopupRow::default() },
            Line::Do(label, act, value) => choice(&self.text.t(label), *act, value, false),
        }
    }

    fn menu(&self, popup: Popup) -> Menu {
        match self.kind() {
            Some(FileKind::Slide) => self.slide_menu(popup),
            Some(FileKind::Doc) => self.doc_menu(popup),
            _ => self.sheet_menu(popup),
        }
    }

    pub(crate) fn fill_popup(&self, popup: Popup) {
        let editor = self.editor();
        let menu = self.menu(popup);
        let (title, act, shown) = menu.colors.unwrap_or_default();
        self.desk.swatches.set_vec(shown.iter().map(|value| Swatch { value: (*value).into(), color: color(value) }).collect::<Vec<_>>());
        self.desk.rows.set_vec(menu.rows);
        editor.set_popup_title(title.into());
        editor.set_swatch_act(act);
        editor.set_tip("".into());
        editor.set_popup(popup);
    }

    pub(crate) fn show_popup(&self, popup: Popup, x: f32, y: f32) {
        if popup != Popup::Total || !self.is_typing() {
            self.commit_entry();
        }
        self.fill_popup(popup);
        let editor = self.editor();
        let window = self.home.window();
        let bottom = window.size().to_logical(window.scale_factor()).height;
        let height = self.desk.rows.row_count() as f32 * LINE_HEIGHT;
        editor.set_popup_x(x);
        editor.set_popup_y(if popup == Popup::Sheets { (bottom - height - LINE_HEIGHT * 2.0).min(y) } else { y });
    }
}
