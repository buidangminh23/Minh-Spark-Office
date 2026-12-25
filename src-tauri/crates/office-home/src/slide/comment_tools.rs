use super::pane::{Shown, Side};
use super::tools::tool;
use crate::app::App;
use crate::desk::menus::Line;
use crate::desk::{text_field, Form};
use crate::{PaneRow, Popup, PopupRow};
use office_slide::{Comment, CommentChange, Remark, SlideError};

const ON_COMMENT: &[Line] = &[tool("Trả lời", "comment:reply"), tool("Sửa nhận xét", "comment:edit"), tool("Giải quyết", "comment:close"), Line::Rule, tool("Xóa", "comment:remove")];
const ON_CLOSED: &[Line] = &[tool("Mở lại", "comment:open"), Line::Rule, tool("Xóa", "comment:remove")];
const ON_REPLY: &[Line] = &[tool("Sửa trả lời", "comment:edit"), Line::Rule, tool("Xóa", "comment:remove")];

fn find<'a>(comments: &'a [Comment], id: &str) -> Option<(&'a Comment, &'a Remark)> {
    comments.iter().find_map(|comment| std::iter::once(&comment.remark).chain(&comment.replies).find(|remark| remark.id == id).map(|remark| (comment, remark)))
}

impl App {
    pub(super) fn comment_tool(&self, name: &str, given: &str) -> bool {
        match (name, given) {
            ("comments", _) => self.toggle_pane(Side::Comments),
            ("comment", "add") => self.ask_comment(),
            ("comment", "reply") => self.ask_reply(),
            ("comment", "edit") => self.ask_edit(),
            ("comment", "close") => self.change_comment(&CommentChange::Done(true)),
            ("comment", "open") => self.change_comment(&CommentChange::Done(false)),
            ("comment", "remove") => self.change_comment(&CommentChange::Remove),
            _ => return false,
        }
        true
    }

    fn slide_comments(&self) -> Vec<Comment> {
        self.with_deck(|deck| deck.document.comments(deck.view.slide())).unwrap_or_default()
    }

    fn change_comment(&self, change: &CommentChange) {
        let id = self.slides_screen.pane.picked.borrow().clone();
        self.change_deck(|deck, _| deck.document.change_comment(deck.view.slide(), &id, change));
    }

    pub(super) fn comment_rows(&self, popup: Popup) -> Vec<PopupRow> {
        if popup != Popup::SlideComments {
            return Vec::new();
        }
        let comments = self.slide_comments();
        let id = self.slides_screen.pane.picked.borrow().clone();
        match find(&comments, &id) {
            Some((comment, remark)) if comment.remark.id == remark.id => self.lines(if comment.is_done { ON_CLOSED } else { ON_COMMENT }),
            Some(_) => self.lines(ON_REPLY),
            None => Vec::new(),
        }
    }

    pub(super) fn comment_pane(&self) -> Shown {
        let slide = self.with_deck(|deck| deck.view.slide() + 1).unwrap_or(1);
        let picked = self.slides_screen.pane.picked.borrow();
        let row = |comment: &Comment, remark: &Remark, depth: i32| {
            let mut detail = format!("{} · {}", remark.author, remark.at);
            if depth == 0 && comment.is_done {
                detail = format!("{detail} · {}", self.text.t("Đã giải quyết"));
            }
            PaneRow { label: remark.text.as_str().into(), detail: detail.into(), value: remark.id.as_str().into(), title: false, on: *picked == remark.id, faded: comment.is_done, depth, ..PaneRow::default() }
        };
        let thread = |comment: &Comment| std::iter::once(row(comment, &comment.remark, 0)).chain(comment.replies.iter().map(|reply| row(comment, reply, 1))).collect::<Vec<_>>();
        Shown {
            title: self.text.fill("Nhận xét · Trang {0}", &[&slide.to_string()]),
            empty: self.text.t("Trang này chưa có nhận xét."),
            tools: vec![("Nhận xét mới", "comment:add")],
            rows: self.slide_comments().iter().flat_map(thread).collect(),
        }
    }

    fn author(&self) -> String {
        let name = self.core.session().map(|session| session.display_name).unwrap_or_default();
        if name.is_empty() { self.text.t("Tôi") } else { name }
    }

    pub(super) fn ask_words(&self, (title, agree): (&'static str, &'static str), now: &str, done: impl Fn(&App, &str) + Clone + 'static) {
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree,
            fields: vec![text_field("", now)],
            submit: Box::new(move |app, fields| {
                let words = fields.first().map(|field| field.value.trim().to_owned()).unwrap_or_default();
                if words.is_empty() {
                    return Err(app.text.t("Nhập nội dung trước."));
                }
                let done = done.clone();
                Ok(Box::new(move |app| done(app, &words)))
            }),
        });
    }

    pub(super) fn ask_name(&self, title: &'static str, now: &str, done: impl Fn(&mut super::Deck, &str) -> Result<(), SlideError> + Clone + 'static) {
        self.ask_words((title, "Lưu"), now, move |app, words| app.change_deck(|deck, _| done(deck, words)));
    }

    fn ask_comment(&self) {
        let on_object = self.with_deck(|deck| !deck.view.selection().is_empty()).unwrap_or_default();
        let title = if on_object { "Nhận xét về đối tượng đang chọn" } else { "Nhận xét về trang này" };
        self.ask_words((title, "Đăng"), "", |app, words| {
            let author = app.author();
            app.change_deck(|deck, _| {
                let target = deck.view.selection().first().cloned();
                deck.document.add_comment(deck.view.slide(), target.as_ref(), (&author, words))
            });
            app.open_pane(Side::Comments);
        });
    }

    fn ask_reply(&self) {
        self.ask_words(("Trả lời", "Gửi"), "", |app, words| {
            app.change_comment(&CommentChange::Reply { author: app.author(), text: words.to_owned() });
        });
    }

    fn ask_edit(&self) {
        let id = self.slides_screen.pane.picked.borrow().clone();
        let comments = self.slide_comments();
        let Some((comment, remark)) = find(&comments, &id) else { return };
        let title = if comment.remark.id == remark.id { "Sửa nhận xét" } else { "Sửa trả lời" };
        self.ask_words((title, "Lưu"), &remark.text, |app, words| {
            app.change_comment(&CommentChange::Text(words.to_owned()));
        });
    }
}
