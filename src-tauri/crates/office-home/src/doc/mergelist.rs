use super::reviewpane::Side;
use crate::app::App;
use crate::desk::lists::{is_workbook, text_rows, ListError, Rows, Workbook};
use crate::desk::{choice_field, text_field, Form};
use crate::FormField;
use office_core::{Core, FileKind};
use office_doc::{Comparison, Condition, Recipients, Trouble};
use std::rc::Rc;
use std::sync::Arc;

const LIST_ENDINGS: [&str; 5] = ["csv", "tsv", "txt", "xlsx", "xlsm"];
pub(super) const NO_LIST: &str = "Hãy chọn danh sách người nhận trước";
const FIELDS_AT_ONCE: usize = 6;

pub(super) struct Draft {
    pub to: String,
    pub subject: String,
    pub link: String,
    pub opened: bool,
}

#[derive(Default)]
pub(super) struct Merge {
    pub list: Option<Recipients>,
    pub books: Vec<(String, String)>,
    pub shown: Option<usize>,
    pub lit: bool,
    pub page: usize,
    pub found: Vec<usize>,
    pub troubles: Vec<Trouble>,
    pub drafts: Vec<Draft>,
}

#[derive(Clone, Copy)]
pub(super) struct Inquiry {
    pub title: &'static str,
    pub agree: &'static str,
    pub extra: &'static [&'static str],
}

type Settle = Rc<dyn Fn(&App, &Condition, &[String])>;

struct Source {
    name: String,
    bytes: Vec<u8>,
    is_own: bool,
}

enum Reading {
    Rows(Rows),
    Sheets(Vec<String>),
}

impl Source {
    fn book(&self) -> Workbook<'_> {
        if self.is_own { Workbook::Own(&self.bytes) } else { Workbook::Excel(&self.bytes) }
    }

    fn read(&self) -> Result<Reading, ListError> {
        if !self.is_own && !is_workbook(&self.bytes) {
            return text_rows(&self.name, &self.bytes).map(Reading::Rows);
        }
        let sheets = self.book().sheets()?;
        if sheets.len() > 1 { Ok(Reading::Sheets(sheets)) } else { self.book().rows(0).map(Reading::Rows) }
    }
}

pub(super) fn at(field: &FormField) -> usize {
    usize::try_from(field.picked).unwrap_or_default()
}

impl App {
    pub(super) fn with_merge<T>(&self, work: impl FnOnce(&mut Merge) -> T) -> Option<T> {
        self.with_writing(|writing| work(&mut writing.merge))
    }

    pub(super) fn with_list<T>(&self, work: impl FnOnce(&mut Recipients) -> T) -> Option<T> {
        let done = self.with_merge(|merge| merge.list.as_mut().map(work)).flatten();
        if done.is_none() {
            self.fail(NO_LIST);
        }
        done
    }

    pub(super) fn merge_headers(&self) -> Option<Vec<String>> {
        self.with_list(|list| list.headers.clone())
    }

    pub(super) fn work_on<T: Send + 'static>(&self, busy: &str, job: impl FnOnce(&Core) -> T + Send + 'static, done: impl FnOnce(&Self, T) + Send + 'static) {
        self.commit_entry();
        self.editor().set_busy(busy.into());
        self.in_background(job, move |app, made| {
            app.editor().set_busy("".into());
            app.open_waiting();
            done(app, made);
        });
    }

    pub(super) fn merge_list_act(&self, verb: &str, rest: &str) -> bool {
        match (verb, rest) {
            ("list", "own") => self.show_books(),
            ("list", _) => self.pick_then("CSV, Excel", &LIST_ENDINGS, false, |app, files| {
                for (name, bytes) in files {
                    app.take_list(name, bytes, false);
                }
            }),
            ("all", rest) => self.change_list(|list| list.include_all(rest == "on")),
            ("repeated", _) => self.change_list(Recipients::exclude_repeated),
            ("filter", _) => self.ask_filter(),
            ("sort", _) => self.ask_list_sort(),
            ("person", "new") => self.ask_person(None, 0),
            _ => return false,
        }
        true
    }

    fn show_books(&self) {
        self.in_background(
            |core| {
                let mut files = core.list_files(&core.active_scope())?;
                files.retain(|file| file.kind == FileKind::Sheet && file.deleted_at.is_none());
                files.sort_by(|left, right| right.updated_at.total_cmp(&left.updated_at));
                Ok::<_, office_core::CoreError>(files.into_iter().map(|file| (file.id, file.name)).collect())
            },
            |app, books| match books {
                Ok(books) => {
                    app.with_merge(|merge| merge.books = books);
                    app.open_doc_pane(Side::Books);
                }
                Err(_) => app.fail("Chưa đọc được danh sách bảng tính của bạn. Hãy thử lại."),
            },
        );
    }

    pub(super) fn take_book(&self, index: usize) {
        let Some((id, name)) = self.with_merge(|merge| merge.books.get(index).cloned()).flatten() else { return };
        self.in_background(
            move |core| core.load_content(&core.active_scope(), &id),
            move |app, content| match content {
                Ok(Some(bytes)) => app.take_list(name, bytes, true),
                Ok(None) | Err(_) => app.fail(ListError::Unreadable.text()),
            },
        );
    }

    pub(super) fn take_list(&self, name: String, bytes: Vec<u8>, is_own: bool) {
        let source = Arc::new(Source { name, bytes, is_own });
        let read = source.clone();
        self.work_on(&self.text.t("Đang đọc danh sách…"), move |_| read.read(), move |app, reading| match reading {
            Ok(Reading::Rows(rows)) => app.use_list(&source.name, rows),
            Ok(Reading::Sheets(sheets)) => app.ask_sheet(source, sheets),
            Err(error) => app.fail(error.text()),
        });
    }

    fn ask_sheet(&self, source: Arc<Source>, sheets: Vec<String>) {
        self.ask_form(Form {
            title: "Chọn trang tính chứa danh sách".into(),
            text: String::new(),
            agree: "Dùng danh sách",
            fields: vec![choice_field("Trang tính", sheets.into_iter().map(Into::into).collect())],
            submit: Box::new(move |_, fields| {
                let (source, sheet) = (source.clone(), at(&fields[0]));
                Ok(Box::new(move |app| {
                    let read = source.clone();
                    app.work_on(&app.text.t("Đang đọc danh sách…"), move |_| read.book().rows(sheet), move |app, rows| match rows {
                        Ok(rows) => app.use_list(&source.name, rows),
                        Err(error) => app.fail(error.text()),
                    });
                }))
            }),
        });
    }

    fn use_list(&self, source: &str, rows: Rows) {
        let list = Recipients::new(rows);
        if list.rows.is_empty() {
            return self.fail("Danh sách chưa có người nhận nào. Dòng đầu là tên cột, mỗi dòng sau là một người.");
        }
        let (people, fields) = (list.rows.len().to_string(), list.headers.len().to_string());
        self.with_merge(|merge| *merge = Merge { list: Some(list), lit: merge.lit, ..Merge::default() });
        self.tell(&self.text.fill("{0} — {1} bản ghi, {2} trường", &[source, &people, &fields]));
        self.open_doc_pane(Side::People);
    }

    pub(super) fn change_list(&self, work: impl FnOnce(&mut Recipients)) {
        let Some((picked, all)) = self.with_list(|list| {
            work(list);
            (list.active().len(), list.rows.len())
        }) else {
            return;
        };
        self.with_merge(|merge| {
            merge.shown = merge.shown.map(|_| 0);
            merge.found.clear();
            merge.troubles.clear();
        });
        self.tell(&self.text.fill("Đã chọn {0}/{1} người nhận", &[&picked.to_string(), &all.to_string()]));
        self.show_writing();
    }

    fn ask_filter(&self) {
        self.ask_condition(Inquiry { title: "Lọc: chỉ chọn bản ghi có", agree: "Áp dụng lọc", extra: &[] }, Rc::new(|app, condition, _| app.change_list(|list| list.keep_only(condition))));
    }

    pub(super) fn ask_condition(&self, inquiry: Inquiry, done: Settle) {
        let Some(headers) = self.merge_headers() else { return };
        let compared = Comparison::ALL.iter().map(|entry| self.text.t(entry.2).into()).collect();
        self.ask_form(Form {
            title: inquiry.title.into(),
            text: String::new(),
            agree: "Tiếp tục",
            fields: vec![choice_field("Trường", headers.iter().map(Into::into).collect()), choice_field("Phép so sánh", compared)],
            submit: Box::new(move |_, fields| {
                let op = Comparison::ALL.get(at(&fields[1])).map_or_else(Comparison::default, |entry| entry.0);
                let condition = Condition { field: headers.get(at(&fields[0])).cloned().unwrap_or_default(), op, value: String::new() };
                let done = done.clone();
                Ok(Box::new(move |app| app.ask_compared(inquiry, condition, done)))
            }),
        });
    }

    fn ask_compared(&self, inquiry: Inquiry, condition: Condition, done: Settle) {
        let needs_value = !matches!(condition.op, Comparison::Empty | Comparison::Filled);
        let labels = needs_value.then_some(&"Giá trị so sánh").into_iter().chain(inquiry.extra);
        let fields: Vec<FormField> = labels.map(|label| text_field(label, "")).collect();
        if fields.is_empty() {
            return done(self, &condition, &[]);
        }
        self.ask_form(Form {
            title: inquiry.title.into(),
            text: String::new(),
            agree: inquiry.agree,
            fields,
            submit: Box::new(move |_, fields| {
                let (mut condition, done) = (condition.clone(), done.clone());
                let mut typed: Vec<String> = fields.iter().map(|field| field.value.to_string()).collect();
                if needs_value {
                    condition.value = typed.remove(0);
                }
                Ok(Box::new(move |app| done(app, &condition, &typed)))
            }),
        });
    }

    fn ask_list_sort(&self) {
        let Some(headers) = self.merge_headers() else { return };
        self.ask_form(Form {
            title: "Sắp xếp danh sách".into(),
            text: String::new(),
            agree: "Sắp xếp",
            fields: vec![choice_field("Sắp xếp theo", headers.iter().map(Into::into).collect())],
            submit: Box::new(|_, fields| {
                let column = at(&fields[0]);
                Ok(Box::new(move |app| app.change_list(|list| list.sort_by(column))))
            }),
        });
    }

    pub(super) fn ask_person(&self, row: Option<usize>, start: usize) {
        let Some((headers, values)) = self.with_list(|list| (list.headers.clone(), row.and_then(|row| list.rows.get(row).cloned()).unwrap_or_default())) else { return };
        let end = (start + FIELDS_AT_ONCE).min(headers.len());
        let more = end < headers.len();
        self.ask_form(Form {
            title: if row.is_none() { "Thêm người nhận" } else { "Sửa người nhận" }.into(),
            text: String::new(),
            agree: if more { "Tiếp tục" } else { "Lưu" },
            fields: (start..end).map(|at| text_field(&headers[at], values.get(at).map_or("", String::as_str))).collect(),
            submit: Box::new(move |app, fields| {
                if row.is_none() && fields.iter().all(|field| field.value.trim().is_empty()) {
                    return Err(app.text.t("Nhập ít nhất một ô."));
                }
                let typed: Vec<String> = fields.iter().map(|field| field.value.to_string()).collect();
                Ok(Box::new(move |app| {
                    let row = app.put_person(row, start, &typed);
                    if more { app.ask_person(row, end) } else { app.show_writing() }
                }))
            }),
        });
    }

    fn put_person(&self, row: Option<usize>, start: usize, typed: &[String]) -> Option<usize> {
        self.with_list(|list| {
            let row = row.unwrap_or_else(|| list.add_row());
            typed.iter().enumerate().for_each(|(index, value)| list.put((row, start + index), value));
            row
        })
    }
}
