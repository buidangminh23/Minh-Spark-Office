use super::cells::span;
use super::save::Goal;
use super::{Recovery, EDIT_FAILED};
use crate::app::App;
use crate::Ask;
use office_sheet::{Axis, Document, NameProblem, SheetId};
use std::path::{Path, PathBuf};

const LARGEST_LINE: f64 = 2000.0;

pub(super) enum Pending {
    Leave { id: String, goal: Goal, given_up: Vec<String> },
    Recover { id: String, document: Box<Document>, path: PathBuf },
    Web,
    SheetName(SheetId),
    Size(Axis),
}

fn name_problem(problem: NameProblem) -> &'static str {
    match problem {
        NameProblem::Empty => "Tên trang tính không được để trống.",
        NameProblem::TooLong => "Tên trang tính dài tối đa 31 ký tự.",
        NameProblem::Letters => "Tên trang tính không được chứa các ký tự : \\ / ? * [ ] hoặc dấu nháy đơn ở đầu, cuối.",
        NameProblem::Taken => "Đã có trang tính dùng tên này.",
    }
}

impl App {
    pub(super) fn question(&self, kind: Ask, pending: Pending, title: &str, text: &str) {
        let sheets = self.sheets();
        self.desk.pending.replace(Some(pending));
        sheets.set_ask_title(self.text.t(title).into());
        sheets.set_ask_text(self.text.t(text).into());
        sheets.set_ask_error("".into());
        sheets.set_ask(kind);
    }

    pub(super) fn ask_to_leave(&self, id: &str, goal: Goal, given_up: Vec<String>) {
        if *self.desk.current.borrow() != id || !self.sheets().get_open() {
            self.pick_document(id);
        }
        let name = self.with_book_of(id, |book| book.meta.name.clone()).unwrap_or_default();
        let title = self.text.fill("Lưu thay đổi trong “{0}”?", &[&name]);
        self.question(Ask::Leave, Pending::Leave { id: id.to_owned(), goal, given_up }, &title, "Nếu không lưu, những thay đổi từ lần lưu trước sẽ mất.");
    }

    pub(super) fn offer_web(&self, feature: &str) {
        self.commit_entry();
        let title = if feature.is_empty() { self.text.t("Tính năng này cần trình soạn thảo đầy đủ") } else { self.text.fill("“{0}” cần trình soạn thảo đầy đủ", &[feature]) };
        self.question(Ask::Web, Pending::Web, &title, "Office 23 sẽ lưu bảng tính rồi mở lại trong trình soạn thảo đầy đủ để bạn dùng tính năng này.");
    }

    pub(super) fn ask_sheet_name(&self, id: &str) {
        self.commit_entry();
        let found = self.with_book(|book| {
            let wanted = if id.is_empty() { &*book.view.sheet } else { id };
            book.document.sheet(wanted).ok().map(|sheet| (sheet.id.clone(), sheet.name.to_string()))
        });
        let Some(Some((sheet, name))) = found else { return };
        self.sheets().set_ask_value(name.into());
        self.question(Ask::RenameSheet, Pending::SheetName(sheet), "Tên trang tính", "");
    }

    pub(super) fn ask_size(&self, axis: Axis) {
        self.commit_entry();
        let size = self.with_book(|book| book.view.line_size(axis, span(book.view.picked.area, axis).0)).unwrap_or_default();
        self.sheets().set_ask_value(size.round().to_string().into());
        let (kind, title) = if axis == Axis::Rows { (Ask::RowHeight, "Chiều cao dòng (px)") } else { (Ask::ColumnWidth, "Độ rộng cột (px)") };
        self.question(kind, Pending::Size(axis), title, "");
    }

    fn close_ask(&self) -> Option<Pending> {
        let sheets = self.sheets();
        sheets.set_ask(Ask::None);
        sheets.set_focus_turn(sheets.get_focus_turn().wrapping_add(1));
        self.desk.pending.take()
    }

    pub(super) fn cancel_ask(&self) {
        self.close_ask();
    }

    fn refuse(&self, reason: &str) {
        self.sheets().set_ask_error(self.text.t(reason).into());
    }

    pub(super) fn answer(&self, agreed: bool) {
        if agreed && !self.is_answer_valid() {
            return;
        }
        let value = self.sheets().get_ask_value();
        match (self.close_ask(), agreed) {
            (Some(Pending::Leave { id, goal, given_up }), true) => self.save_then(&id, goal, given_up),
            (Some(Pending::Leave { id, goal, mut given_up }), false) => {
                given_up.push(id);
                self.reach_without(goal, given_up);
            }
            (Some(Pending::Recover { id, document, path }), true) => self.recover(&id, *document, &path),
            (Some(Pending::Recover { path, .. }), false) => Recovery::forget(&path),
            (Some(Pending::Web), true) => self.open_in_web(),
            (Some(Pending::SheetName(sheet)), true) => {
                self.edit(|document, _, _| document.rename_sheet(&sheet, value.trim()));
            }
            (Some(Pending::Size(axis)), true) => self.resize_lines(axis, value.trim().parse().ok()),
            _ => {}
        }
    }

    fn is_answer_valid(&self) -> bool {
        let value = self.sheets().get_ask_value();
        let problem = match self.desk.pending.borrow().as_ref() {
            Some(Pending::SheetName(sheet)) => self.with_book(|book| book.document.check_name(Some(sheet), value.trim()).err()).flatten().map(name_problem),
            Some(Pending::Size(_)) => {
                let fits = value.trim().parse::<f64>().is_ok_and(|size| (1.0..=LARGEST_LINE).contains(&size));
                (!fits).then_some("Hãy nhập một số từ 1 đến 2000.")
            }
            _ => None,
        };
        if let Some(problem) = problem {
            self.refuse(problem);
        }
        problem.is_none()
    }

    fn resize_lines(&self, axis: Axis, size: Option<f64>) {
        self.edit(|document, sheet, picked| {
            let (first, last) = span(picked.area, axis);
            document.set_size(sheet, axis, first..=last, size)
        });
    }

    fn recover(&self, id: &str, mut document: Document, path: &Path) {
        document.mark_unsaved();
        self.desk.clip.take();
        let swapped = self.with_book_of(id, |book| {
            book.recovered = true;
            book.swap(document)
        });
        if let Some(Err(error)) = swapped {
            eprintln!("recovery: {error}");
            return self.fail(EDIT_FAILED);
        }
        if self.keep_copy(id) {
            Recovery::forget(path);
        }
        self.show_book();
        self.store_soon();
    }

    fn open_in_web(&self) {
        let id = self.desk.current.borrow().clone();
        let requests = vec![format!("{}{id}", super::OPEN_PREFIX)];
        if self.with_book(|book| book.document.is_changed()) == Some(true) {
            self.save(&id, Box::new(move |app, saved| if saved { app.hand_over(requests) } else { app.fail("Chưa lưu được tài liệu. Nội dung đang soạn vẫn được giữ nguyên, hãy thử lại.") }));
        } else {
            self.hand_over(requests);
        }
    }
}
