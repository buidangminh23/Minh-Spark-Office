use super::checks::Checks;
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{self, Do, Rule};
use crate::{Act, PaneRow, PaneTool, Popup, PopupRow};
use chrono::{Local, TimeZone};
use office_doc::{Change, ChangeKind, Comment, Guard};
use slint::VecModel;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

const LONGEST_SHOWN: usize = 160;
const COMMENTS: &[Line] = &[
    Do("Bình luận mới… (Ctrl+Alt+M)", Act::DocReview, "comment-new"),
    Do("Ngăn bình luận", Act::DocReview, "comments"),
    Rule,
    Do("Bình luận trước", Act::DocReview, "comment-back"),
    Do("Bình luận sau", Act::DocReview, "comment-next"),
    Rule,
    Do("Xoá bình luận này", Act::DocReview, "comment-remove"),
    Do("Xoá mọi bình luận trong tài liệu", Act::DocReview, "comment-clear"),
];
const ON_OPEN: &[Line] = &[Do("Trả lời…", Act::DocReview, "picked-reply"), Do("Đánh dấu đã giải quyết", Act::DocReview, "picked-done"), Rule, Do("Xoá bình luận", Act::DocReview, "picked-remove")];
const ON_DONE: &[Line] = &[Do("Mở lại", Act::DocReview, "picked-open"), Rule, Do("Xoá bình luận", Act::DocReview, "picked-remove")];
const ON_CHANGE: &[Line] = &[Do("Chấp nhận", Act::DocReview, "accept-picked"), Do("Từ chối", Act::DocReview, "reject-picked")];
const ACCEPTS: &[Line] = &[
    Do("Chấp nhận và chuyển tiếp", Act::DocReview, "accept-next"),
    Do("Chấp nhận thay đổi này", Act::DocReview, "accept-here"),
    Do("Chấp nhận mọi thay đổi", Act::DocReview, "accept-all"),
    Do("Chấp nhận mọi thay đổi và ngừng theo dõi", Act::DocReview, "accept-stop"),
];
const REJECTS: &[Line] = &[
    Do("Từ chối và chuyển tiếp", Act::DocReview, "reject-next"),
    Do("Từ chối thay đổi này", Act::DocReview, "reject-here"),
    Do("Từ chối mọi thay đổi", Act::DocReview, "reject-all"),
    Do("Từ chối mọi thay đổi và ngừng theo dõi", Act::DocReview, "reject-stop"),
];
const CHANGE_MOVES: &[Line] = &[Rule, Do("Ngăn thay đổi", Act::DocReview, "changes"), Do("Thay đổi trước", Act::DocReview, "change-back"), Do("Thay đổi sau", Act::DocReview, "change-next")];
const PARAGRAPHS: &[Line] = &[Rule, Do("Khoá các đoạn đang chọn", Act::DocReview, "lock"), Do("Mở khoá các đoạn đang chọn", Act::DocReview, "unlock")];

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub(super) enum Side {
    #[default]
    Nothing,
    Comments,
    Changes,
    Faults,
    Barriers,
    Compared,
    People,
    Books,
    Found,
    Troubles,
    Drafts,
}

impl Side {
    fn is_merge(self) -> bool {
        matches!(self, Self::People | Self::Books | Self::Found | Self::Troubles | Self::Drafts)
    }
}

#[derive(Default)]
pub(super) struct Pane {
    side: Cell<Side>,
    pub picked: RefCell<String>,
    pub rows: Rc<VecModel<PaneRow>>,
    pub tools: Rc<VecModel<PaneTool>>,
    pub checks: Checks,
}

#[derive(Default)]
pub(super) struct Shown {
    pub title: String,
    pub empty: String,
    pub tools: Vec<(&'static str, &'static str)>,
    pub rows: Vec<PaneRow>,
}

fn moment(milliseconds: f64) -> String {
    Local.timestamp_millis_opt(milliseconds as i64).single().filter(|_| milliseconds > 0.0).map(|time| time.format("%d/%m/%Y %H:%M").to_string()).unwrap_or_default()
}

fn byline(author: &str, milliseconds: f64) -> String {
    [author.to_owned(), moment(milliseconds)].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ")
}

pub(super) fn cut(text: &str) -> String {
    let short: String = text.chars().take(LONGEST_SHOWN).collect();
    if short.len() < text.len() { format!("{short}…") } else { short }
}

impl App {
    pub(super) fn doc_side(&self) -> Side {
        self.doc_screen.pane.side.get()
    }

    pub(super) fn open_doc_pane(&self, side: Side) {
        self.doc_screen.pane.side.set(side);
        if side != Side::Faults {
            self.doc_screen.pane.checks.rest();
        }
        self.docs().set_pane_shown(side != Side::Nothing);
        self.show_writing();
    }

    pub(super) fn toggle_doc_pane(&self, side: Side) {
        self.open_doc_pane(if self.doc_screen.pane.side.get() == side { Side::Nothing } else { side });
    }

    pub(super) fn show_doc_pane(&self) {
        let shown = match self.doc_screen.pane.side.get() {
            Side::Nothing => return,
            Side::Comments => self.comments_shown(),
            Side::Changes => self.changes_shown(),
            Side::Faults => self.faults_shown(),
            Side::Barriers => self.barriers_shown(),
            Side::Compared => self.compared_shown(),
            side => self.merge_shown(side),
        };
        let (docs, pane) = (self.docs(), &self.doc_screen.pane);
        docs.set_pane_title(shown.title.into());
        docs.set_pane_empty(shown.empty.into());
        crate::desk::sync(&pane.tools, shown.tools.iter().map(|(label, value)| PaneTool { label: self.text.t(label).into(), value: (*value).into() }).collect());
        crate::desk::sync(&pane.rows, shown.rows);
    }

    pub(super) fn doc_pane_tool(&self, value: &str) {
        if value == "close" {
            return self.open_doc_pane(Side::Nothing);
        }
        self.act(if self.doc_side().is_merge() { Act::DocMail } else { Act::DocReview }, value);
    }

    pub(super) fn doc_pane_pick(&self, value: &str, (x, y): (f32, f32)) {
        self.doc_screen.pane.picked.replace(value.to_owned());
        if self.doc_side().is_merge() {
            return self.pick_in_merge(value, (x, y));
        }
        self.go_to_picked();
        let popup = match self.doc_screen.pane.side.get() {
            Side::Comments => Popup::OnComment,
            Side::Changes => Popup::OnChange,
            Side::Faults => Popup::OnFault,
            _ => return,
        };
        self.show_popup(popup, x, y);
    }

    pub(super) fn doc_comments(&self) -> Vec<Comment> {
        self.with_writing(|writing| writing.document.comments()).unwrap_or_default()
    }

    pub(super) fn picked_index(&self) -> Option<usize> {
        self.doc_screen.pane.picked.borrow().parse().ok()
    }

    pub(super) fn picked_change(&self) -> Option<Change> {
        let index = self.picked_index()?;
        self.with_writing(|writing| writing.document.changes().into_iter().nth(index)).flatten()
    }

    fn thread(&self, comment: &Comment) -> Vec<PaneRow> {
        let picked = *self.doc_screen.pane.picked.borrow() == comment.id;
        let row = |label: &str, detail: String, depth: i32| PaneRow { label: label.into(), detail: detail.into(), value: comment.id.as_str().into(), on: picked && depth == 0, faded: comment.resolved, depth, ..PaneRow::default() };
        let mut detail = byline(&comment.author, comment.created);
        if !comment.quote.is_empty() {
            detail = format!("{detail}\n“{}”", cut(&comment.quote));
        }
        std::iter::once(row(&comment.text, detail, 0)).chain(comment.replies.iter().map(|reply| row(&reply.text, reply.author.clone(), 1))).collect()
    }

    fn comments_shown(&self) -> Shown {
        let (done, open): (Vec<Comment>, Vec<Comment>) = self.doc_comments().into_iter().partition(|comment| comment.resolved);
        let part = |title: &str, comments: &[Comment]| {
            let title = PaneRow { title: true, label: self.text.fill(title, &[&comments.len().to_string()]).into(), ..PaneRow::default() };
            let rows: Vec<PaneRow> = comments.iter().flat_map(|comment| self.thread(comment)).collect();
            if rows.is_empty() { rows } else { std::iter::once(title).chain(rows).collect() }
        };
        Shown {
            title: self.text.t("Bình luận"),
            empty: self.text.t("Chưa có bình luận nào."),
            tools: vec![("Bình luận mới", "comment-new")],
            rows: [part("Đang mở ({0})", &open), part("Đã xong ({0})", &done)].concat(),
        }
    }

    fn change_name(&self, change: &Change) -> String {
        match change.kind {
            ChangeKind::Inserted => self.text.t("Đã chèn"),
            ChangeKind::Deleted => self.text.t("Đã xoá"),
            ChangeKind::Formatted if change.formats.is_empty() => self.text.t("Định dạng"),
            ChangeKind::Formatted => self.text.fill("Định dạng: {0}", &[&change.formats.iter().map(|name| self.text.t(name)).collect::<Vec<_>>().join(", ")]),
        }
    }

    fn changes_shown(&self) -> Shown {
        let changes = self.with_writing(|writing| writing.document.changes()).unwrap_or_default();
        let picked = self.doc_screen.pane.picked.borrow();
        let row = |(index, change): (usize, &Change)| {
            let value = index.to_string();
            PaneRow { label: cut(&change.text).into(), detail: format!("{} · {}", self.change_name(change), byline(&change.author, change.date)).into(), on: *picked == value, value: value.into(), ..PaneRow::default() }
        };
        Shown {
            title: self.text.fill("Thay đổi ({0})", &[&changes.len().to_string()]),
            empty: self.text.t("Không có thay đổi nào."),
            tools: if changes.is_empty() { Vec::new() } else { vec![("Nhận tất cả", "accept-all"), ("Từ chối tất cả", "reject-all")] },
            rows: changes.iter().enumerate().map(row).collect(),
        }
    }

    fn track_rows(&self) -> Vec<PopupRow> {
        let (all, on, locked) = self.with_writing(|writing| (writing.document.is_tracked_by_all(), writing.is_tracked(), writing.document.is_tracking_locked())).unwrap_or_default();
        let row = |label: &str, value: &str, on: bool| choice(&self.text.t(label), Act::DocReview, value, on);
        let lock = if locked { row("Mở khoá theo dõi…", "track-unlock", false) } else { row("Khoá theo dõi…", "track-lock", false) };
        let rule = PopupRow { line: true, ..PopupRow::default() };
        let scopes = [row("Cho mọi người", "track-all", all), row("Chỉ riêng tôi", "track-me", on && !all), row("Tắt theo dõi", "track-off", !on), rule, lock];
        scopes.into_iter().chain(self.doc_lines(CHANGE_MOVES)).collect()
    }

    fn guard_rows(&self) -> Vec<PopupRow> {
        let (guard, locked) = self.with_writing(|writing| (writing.document.guard(), writing.document.locked_paragraphs())).unwrap_or((Guard::Open, 0));
        let row = |label: String, value: &str| choice(&label, Act::DocReview, value, false);
        let first = if guard == Guard::Open { row(self.text.t("Hạn chế chỉnh sửa…"), "guard") } else { row(self.text.t("Bỏ hạn chế…"), "guard-off") };
        let last = (locked > 0).then(|| row(self.text.fill("Mở khoá toàn bộ ({0} đoạn)", &[&locked.to_string()]), "unlock-all"));
        std::iter::once(first).chain(self.doc_lines(PARAGRAPHS)).chain(last).collect()
    }

    pub(super) fn review_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::Comments => self.doc_lines(COMMENTS),
            Popup::Tracking => self.track_rows(),
            Popup::Accepting => self.doc_lines(ACCEPTS),
            Popup::Rejecting => self.doc_lines(REJECTS),
            Popup::Guarding => self.guard_rows(),
            Popup::OnFault => self.fault_rows(),
            Popup::OnChange => self.doc_lines(ON_CHANGE),
            _ => {
                let picked = self.doc_screen.pane.picked.borrow().clone();
                let comment = self.doc_comments().into_iter().find(|comment| comment.id == picked);
                comment.map(|comment| self.doc_lines(if comment.resolved { ON_DONE } else { ON_OPEN })).unwrap_or_default()
            }
        }
    }
}
