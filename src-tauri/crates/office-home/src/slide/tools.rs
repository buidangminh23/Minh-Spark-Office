use crate::app::App;
use crate::desk::menus::{choice, Line};
use crate::{Act, Popup, PopupRow};

pub(super) const fn tool(label: &'static str, value: &'static str) -> Line {
    Line::Do(label, Act::SlideTool, value)
}

pub(super) fn tool_row(label: &str, value: &str, on: bool) -> PopupRow {
    choice(label, Act::SlideTool, value, on)
}

pub(super) fn heading(label: String) -> PopupRow {
    PopupRow { title: true, label: label.into(), ..PopupRow::default() }
}

impl App {
    pub(super) fn tool_act(&self, act: Act, value: &str) -> bool {
        if act == Act::Painter {
            self.take_brush();
            return true;
        }
        let (name, given) = value.split_once(':').unwrap_or((value, ""));
        act == Act::SlideTool && (self.word_tool(name, given) || self.drawing_tool(name, given) || self.table_tool(name, given) || self.design_tool(name, given) || self.picture_tool(name, given) || self.deck_tool(name, given) || self.comment_tool(name, given) || self.effect_tool(name, given) || self.timing_tool(name, given) || self.setup_tool(name, given) || self.pen_tool(name, given) || self.review_tool(name, given) || self.compare_tool(name, given) || self.idea_tool(name) || self.list_tool(name) || self.view_tool(name, given))
    }

    pub(super) fn tool_rows(&self, popup: Popup) -> Vec<PopupRow> {
        [self.word_rows(popup), self.drawing_rows(popup), self.table_menu_rows(popup), self.design_rows(popup), self.picture_rows(popup), self.deck_rows(popup), self.comment_rows(popup), self.effect_rows(popup), self.timing_rows(popup), self.setup_rows(popup), self.pen_rows(popup), self.compare_rows(popup), self.view_rows(popup)].concat()
    }
}
