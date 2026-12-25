use super::reviewpane::Side;
use super::Writing;
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::Act;
use office_doc::{Change, Document, Guard, Position, Selection};

const USUAL_AUTHOR: &str = "Người dùng";

impl Writing {
    pub fn is_tracked(&self) -> bool {
        self.tracked || self.document.is_tracking_forced() || self.document.is_tracked_by_all()
    }
}

fn beside(places: Vec<Selection>, head: &Position, next: bool) -> Option<Selection> {
    let found = if next { places.iter().find(|place| place.anchor > *head).or(places.first()) } else { places.iter().rev().find(|place| place.head < *head).or(places.last()) };
    found.cloned()
}

impl App {
    pub(super) fn doc_review_act(&self, act: Act, value: &str) -> bool {
        if act != Act::DocReview {
            return false;
        }
        let (verb, rest) = value.split_once('-').unwrap_or((value, ""));
        match verb {
            "comments" => self.toggle_doc_pane(Side::Comments),
            "changes" => self.toggle_doc_pane(Side::Changes),
            "comment" => self.act_on_comments(rest),
            "picked" => self.act_on_picked(rest),
            "track" => self.track(rest),
            "accept" | "reject" => self.settle_changes(rest, verb == "accept"),
            "change" => self.go_to_change(rest == "next"),
            "faults" | "fault" => self.act_on_faults(rest),
            "barriers" => self.toggle_doc_pane(Side::Barriers),
            "compare" => self.ask_compared_file(),
            "aloud" => self.toggle_reading_aloud(),
            "password" => self.toggle_protection(),
            "lock" | "unlock" => self.lock_paragraphs(verb == "lock", rest == "all"),
            _ if rest == "off" => self.ask_to_unprotect(),
            _ => self.ask_to_protect(),
        }
        true
    }

    pub(super) fn doc_author(&self) -> String {
        let name = self.core.session().map(|session| session.display_name).unwrap_or_default();
        if name.is_empty() { self.text.t(USUAL_AUTHOR) } else { name }
    }

    fn go_to_selection(&self, place: Selection) {
        self.look_at_doc(|writing, fonts| {
            writing.document.select(place);
            writing.view.reveal(&writing.document, fonts);
        });
    }

    pub(super) fn go_to_picked(&self) {
        if matches!(self.doc_side(), Side::Faults | Side::Barriers | Side::Compared) {
            return match self.checked_place() {
                Some(place) => self.go_to_selection(place),
                None => self.show_writing(),
            };
        }
        let picked = self.doc_screen.pane.picked.borrow().clone();
        let comment = self.with_writing(|writing| writing.document.comment_places().into_iter().find(|place| place.0 == picked)).flatten();
        match comment.map(|place| place.1).or_else(|| self.picked_change().map(|change| change.selection())) {
            Some(place) => self.go_to_selection(place),
            None => self.show_writing(),
        }
    }

    fn act_on_comments(&self, verb: &str) {
        match verb {
            "new" => self.ask_comment_words(),
            "remove" => match self.with_writing(|writing| writing.document.comment_here()).flatten() {
                Some(id) => self.change_doc(|document| document.remove_comments(&[id])),
                None => self.fail("Đặt con trỏ vào đoạn có bình luận để xoá"),
            },
            "clear" => self.ask_to_clear_comments(),
            _ => self.go_to_comment(verb == "next"),
        }
    }

    fn go_to_comment(&self, next: bool) {
        let open: Vec<String> = self.doc_comments().into_iter().filter(|comment| !comment.resolved).map(|comment| comment.id).collect();
        let found = self.with_writing(|writing| {
            let places = writing.document.comment_places().into_iter().filter(|place| open.contains(&place.0)).map(|place| place.1).collect();
            beside(places, &writing.document.selection().ordered().0.clone(), next)
        });
        match found.flatten() {
            Some(place) => self.go_to_selection(place),
            None => self.fail("Không có bình luận nào đang mở"),
        }
    }

    fn act_on_picked(&self, verb: &str) {
        let id = self.doc_screen.pane.picked.borrow().clone();
        match verb {
            "reply" => self.ask_doc_words(("Trả lời bình luận", "Gửi trả lời"), String::new(), move |app, words| {
                let author = app.doc_author();
                app.change_doc(|document| document.reply_comment(&id, &author, words));
            }),
            "remove" => self.change_doc(|document| document.remove_comments(&[id])),
            _ => self.change_doc(|document| document.resolve_comment(&id, verb == "done")),
        }
    }

    fn ask_doc_words(&self, (title, agree): (&'static str, &'static str), text: String, done: impl Fn(&App, &str) + Clone + 'static) {
        self.ask_form(Form {
            title: title.into(),
            text,
            agree,
            fields: vec![text_field("Nội dung bình luận", "")],
            submit: Box::new(move |app, fields| {
                let words = fields[0].value.trim().to_owned();
                if words.is_empty() {
                    return Err(app.text.t("Hãy nhập nội dung."));
                }
                let done = done.clone();
                Ok(Box::new(move |app| done(app, &words)))
            }),
        });
    }

    fn ask_comment_words(&self) {
        let (guard, quote) = self.with_writing(|writing| (writing.document.guard(), writing.document.selected_text())).unwrap_or((Guard::Open, String::new()));
        if guard == Guard::ReadOnly {
            return self.fail("Tài liệu chỉ cho xem");
        }
        let quote = quote.split_whitespace().collect::<Vec<_>>().join(" ");
        let short: String = quote.chars().take(120).collect();
        let text = if quote.is_empty() { self.text.t("Chưa chọn đoạn văn nào — bình luận sẽ gắn vào toàn tài liệu.") } else { self.text.fill("Gắn vào: “{0}”", &[&short]) };
        self.ask_doc_words(("Bình luận mới", "Đăng"), text, |app, words| {
            let author = app.doc_author();
            app.change_doc(|document| {
                document.add_comment(&author, words);
            });
            app.open_doc_pane(Side::Comments);
        });
    }

    fn ask_to_clear_comments(&self) {
        let ids: Vec<String> = self.doc_comments().into_iter().map(|comment| comment.id).collect();
        if ids.is_empty() {
            return self.fail("Không có bình luận nào để xoá");
        }
        self.ask_form(Form {
            title: "Xoá mọi bình luận?".into(),
            text: String::new(),
            agree: "Xoá bình luận",
            fields: Vec::new(),
            submit: Box::new(move |_, _| {
                let ids = ids.clone();
                Ok(Box::new(move |app| {
                    app.change_doc(|document| document.remove_comments(&ids));
                    app.tell(&app.text.fill("Đã xoá {0} bình luận", &[&ids.len().to_string()]));
                }))
            }),
        });
    }

    fn track(&self, verb: &str) {
        let Some((forced, on, all)) = self.with_writing(|writing| (writing.document.is_tracking_forced(), writing.is_tracked(), writing.document.is_tracked_by_all())) else { return };
        match verb {
            "lock" => return self.ask_to_lock_tracking(),
            "unlock" => return self.ask_to_unlock_tracking(),
            _ if forced => return self.fail("Theo dõi đang bị khoá. Mở khoá trước khi đổi."),
            _ => {}
        }
        let wanted = match verb {
            "all" => (true, false),
            "me" => (false, true),
            "toggle" => (false, !on),
            _ => (false, false),
        };
        self.with_writing(|writing| writing.tracked = wanted.1);
        if wanted.0 != all {
            return self.change_doc(|document| document.track_for_all(wanted.0));
        }
        self.show_writing();
    }

    fn settle_changes(&self, scope: &str, accept: bool) {
        let changes: Vec<Change> = match scope {
            "picked" => self.picked_change().into_iter().collect(),
            "all" | "stop" => self.with_writing(|writing| writing.document.changes()).unwrap_or_default(),
            _ => self.with_writing(|writing| writing.document.changes_here()).unwrap_or_default(),
        };
        if changes.is_empty() {
            self.fail(if matches!(scope, "all" | "stop") { "Không còn thay đổi nào cần duyệt" } else { "Đặt con trỏ vào một thay đổi trước" });
        } else {
            self.change_doc(|document| document.resolve(&changes, accept));
            let told = if accept { "Đã chấp nhận {0} thay đổi" } else { "Đã từ chối {0} thay đổi" };
            self.tell(&self.text.fill(told, &[&changes.len().to_string()]));
        }
        match scope {
            "stop" => self.track("off"),
            "next" => self.go_to_change(true),
            _ => {}
        }
    }

    fn go_to_change(&self, next: bool) {
        let found = self.with_writing(|writing| {
            let places = writing.document.changes().iter().map(Change::selection).collect();
            beside(places, &writing.document.selection().ordered().0.clone(), next)
        });
        match found.flatten() {
            Some(place) => self.go_to_selection(place),
            None => self.fail("Không còn thay đổi nào cần duyệt"),
        }
    }

    fn lock_paragraphs(&self, locking: bool, all: bool) {
        let author = locking.then(|| self.doc_author());
        let mut count = 0;
        self.change_doc(|document: &mut Document| count = document.lock_paragraphs(author.as_deref(), all));
        match (count, locking) {
            (0, true) => self.fail("Các đoạn đang chọn đã khoá sẵn"),
            (0, false) => self.fail("Không có đoạn nào cần mở khoá"),
            _ => self.tell(&self.text.fill(if locking { "Đã khoá {0} đoạn" } else { "Đã mở khoá {0} đoạn" }, &[&count.to_string()])),
        }
    }
}
