use super::mergelist::{at, Draft};
use super::reviewpane::Side;
use super::{told, Writing, FACTS};
use crate::app::App;
use crate::desk::render::doc_pdf;
use crate::desk::{choice_field, text_field, Form, Paper, EDIT_FAILED};
use crate::messages::ACTION_FAILED;
use crate::FormField;
use office_doc::{filled, mail_link, Answers, Document, MergeKind, MergedCopy, Opened, Plain, Recipients};
use office_paint::Fonts;
use serde_json::json;
use slint::winit_030::WinitWindowAccessor;
use slint::ComponentHandle;
use std::io::{ErrorKind, Write};
use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::Arc;

const MOST_FILES: usize = 300;
const MOST_BYTES: usize = 256 * 1024 * 1024;
const MOST_TWINS: usize = 100;
const LONGEST_LABEL: usize = 60;
const QUESTIONS_AT_ONCE: usize = 6;
const NOT_IN_NAMES: &str = "\\/:*?\"<>|";
const NOBODY_LEFT: &str = "Không còn bản ghi nào sau khi áp dụng quy tắc và bộ lọc";
const TOO_BIG: &str = "Bản trộn quá lớn. Hãy lọc bớt danh sách rồi trộn từng phần.";

#[derive(Clone)]
pub(super) struct Mail {
    to: usize,
    copy: String,
    subject: String,
    span: Range<usize>,
}

#[derive(Clone)]
pub(super) enum Goal {
    New,
    Print,
    Files,
    Mail(Mail),
}

pub(super) enum Failed {
    Empty,
    TooBig,
    Broken(String),
}

impl Failed {
    fn text(&self) -> &'static str {
        match self {
            Self::Empty => NOBODY_LEFT,
            Self::TooBig => TOO_BIG,
            Self::Broken(_) => ACTION_FAILED,
        }
    }
}

fn broken(error: impl ToString) -> Failed {
    Failed::Broken(error.to_string())
}

pub(super) struct Batch {
    content: Vec<u8>,
    list: Recipients,
    answers: Answers,
    title: String,
    breaks: bool,
}

impl Batch {
    fn copies(&self) -> Result<(Document, Vec<MergedCopy>), Failed> {
        let Opened::Ready(document) = Document::open(&self.content).map_err(broken)? else { return Err(broken(EDIT_FAILED)) };
        let copies = document.merge_copies(&self.list, &self.answers);
        if copies.is_empty() { Err(Failed::Empty) } else { Ok((*document, copies)) }
    }

    fn whole(&self) -> Result<(Vec<u8>, usize), Failed> {
        if self.content.len().saturating_mul(self.list.active().len()) > MOST_BYTES {
            return Err(Failed::TooBig);
        }
        let (document, copies) = self.copies()?;
        let count = copies.len();
        Ok((document.merged_file(copies, self.breaks).map_err(broken)?, count))
    }

    fn pdf(&self) -> Result<Vec<u8>, Failed> {
        doc_pdf(&self.whole()?.0, &self.title).map_err(broken)
    }

    fn file_name(&self, index: usize, copy: &MergedCopy) -> String {
        let first = self.list.rows.get(copy.first).and_then(|row| row.first()).map_or("", String::as_str);
        let safe: String = first.chars().map(|letter| if NOT_IN_NAMES.contains(letter) || letter.is_control() { '_' } else { letter }).take(LONGEST_LABEL).collect();
        format!("{:03} - {}", index + 1, if safe.trim().is_empty() { "ban-ghi" } else { safe.trim() })
    }

    pub fn write_into(&self, folder: &Path) -> Result<(usize, usize), Failed> {
        let (document, copies) = self.copies()?;
        for (index, copy) in copies.iter().take(MOST_FILES).enumerate() {
            let content = document.copy_document(copy).bytes().map_err(broken)?;
            let file = office_word::write(&content, &self.title, None).map_err(broken)?;
            write_new(folder, &self.file_name(index, copy), &file).map_err(broken)?;
        }
        Ok((copies.len().min(MOST_FILES), copies.len()))
    }

    fn drafts(&self, mail: &Mail) -> Result<Vec<Draft>, Failed> {
        let (document, copies) = self.copies()?;
        let (active, mut fonts) = (self.list.active(), Fonts::new());
        let wanted = active.get(mail.span.start..mail.span.end.min(active.len())).unwrap_or_default();
        let mut drafts = Vec::new();
        for copy in copies.iter().filter(|copy| wanted.contains(&copy.first)) {
            let row = Some(copy.first);
            let to = self.list.rows[copy.first].get(mail.to).map_or("", |address| address.trim());
            if to.is_empty() {
                continue;
            }
            let body = Plain::Text.write(&document.copy_document(copy), &mut fonts, &self.title);
            let (carbon, subject) = (filled(&mail.copy, &self.list, row), filled(&mail.subject, &self.list, row));
            drafts.push(Draft { to: to.to_owned(), link: mail_link((to, carbon.trim()), &subject, body.trim()), subject, opened: false });
        }
        Ok(drafts)
    }
}

fn write_new(folder: &Path, stem: &str, bytes: &[u8]) -> std::io::Result<()> {
    for twin in 1..=MOST_TWINS {
        let name = if twin == 1 { format!("{stem}{}", FACTS.ending) } else { format!("{stem} ({twin}){}", FACTS.ending) };
        match std::fs::OpenOptions::new().write(true).create_new(true).open(folder.join(name)) {
            Ok(mut file) => return file.write_all(bytes),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            Err(error) => return Err(error),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

fn span_of(text: &str, count: usize) -> Option<Range<usize>> {
    let read = |text: &str| text.trim().parse::<usize>().ok().filter(|value| (1..=count).contains(value));
    let (first, last) = text.split_once(['-', '–']).unwrap_or((text, text));
    let (first, last) = (read(first)?, read(last)?);
    (first <= last).then_some(first - 1..last)
}

impl App {
    pub(super) fn merge_finish_act(&self, verb: &str, rest: &str) -> bool {
        match (verb, rest) {
            ("finish", "new") => self.finish_merge(Goal::New),
            ("finish", "print") => self.finish_merge(Goal::Print),
            ("finish", "files") => self.finish_merge(Goal::Files),
            ("finish", "mail") => self.ask_mail_drafts(),
            ("mail", "next") => {
                let next = self.with_merge(|merge| merge.drafts.iter().position(|draft| !draft.opened)).flatten();
                if let Some(next) = next {
                    self.open_draft(next);
                }
            }
            _ => return false,
        }
        true
    }

    fn finish_merge(&self, goal: Goal) {
        let Some(count) = self.with_list(|list| list.active().len()) else { return };
        if count == 0 {
            return self.fail("Không có người nhận nào được chọn");
        }
        if self.with_writing(|writing| writing.document.has_merge_content()) == Some(true) {
            return self.start_questions(goal);
        }
        self.ask_form(Form {
            title: "Chưa có trường trộn nào".into(),
            text: "Tài liệu chưa chèn «trường» nào nên mọi bản sẽ giống hệt nhau. Vẫn tiếp tục?".into(),
            agree: "Tiếp tục",
            fields: Vec::new(),
            submit: Box::new(move |_, _| {
                let goal = goal.clone();
                Ok(Box::new(move |app| app.start_questions(goal)))
            }),
        });
    }

    fn start_questions(&self, goal: Goal) {
        let questions = self.with_writing(|writing| writing.document.merge_questions()).unwrap_or_default();
        self.ask_answers(goal, Answers::default(), questions);
    }

    fn ask_answers(&self, goal: Goal, answers: Answers, mut asked: Vec<(String, String)>) {
        if asked.is_empty() {
            return self.run_merge(goal, answers);
        }
        let later = asked.split_off(asked.len().min(QUESTIONS_AT_ONCE));
        self.ask_form(Form {
            title: "Điền thông tin khi trộn".into(),
            text: String::new(),
            agree: "Tiếp tục",
            fields: asked.iter().map(|(prompt, value)| text_field(prompt, value)).collect(),
            submit: Box::new(move |_, fields| {
                let (goal, later, mut answers) = (goal.clone(), later.clone(), answers.clone());
                answers.extend(asked.iter().zip(fields).map(|(question, field)| (question.0.clone(), field.value.to_string())));
                Ok(Box::new(move |app| app.ask_answers(goal, answers, later)))
            }),
        });
    }

    pub(super) fn merge_batch(&self, answers: Answers) -> Option<Batch> {
        let breaks = MergeKind::parse(&self.page_text("mergeType", "")) != MergeKind::Directory;
        let title = self.stem();
        let made = self.with_writing(|writing| Some((writing.document.bytes(), writing.merge.list.clone()?))).flatten()?;
        match made {
            (Ok(content), list) => Some(Batch { content, list, answers, title, breaks }),
            (Err(error), _) => {
                eprintln!("merge: {}", told(error));
                self.fail(ACTION_FAILED);
                None
            }
        }
    }

    fn run_merge(&self, goal: Goal, answers: Answers) {
        let Some(batch) = self.merge_batch(answers) else { return };
        let busy = self.text.fill("Đang trộn {0} bản…", &[&batch.list.active().len().to_string()]);
        match goal {
            Goal::New => self.work_on(&busy, move |_| batch.whole(), |app, made| app.settled(made, Self::open_merged)),
            Goal::Print => self.work_on(&busy, move |_| batch.pdf(), |app, made| app.settled(made, |app, file| app.print_file(Arc::new(file)))),
            Goal::Mail(mail) => self.work_on(&busy, move |_| batch.drafts(&mail), |app, made| app.settled(made, Self::show_mail_drafts)),
            Goal::Files => self.pick_folder(batch, busy),
        }
    }

    fn settled<T>(&self, made: Result<T, Failed>, then: impl FnOnce(&Self, T)) {
        match made {
            Ok(made) => then(self, made),
            Err(failed) => {
                if let Failed::Broken(error) = &failed {
                    eprintln!("merge: {error}");
                }
                self.fail(failed.text());
            }
        }
    }

    fn open_merged(&self, (content, count): (Vec<u8>, usize)) {
        let Ok(Some(writing)) = Writing::open(&content) else { return self.fail(EDIT_FAILED) };
        let name = format!("{}{}", self.text.fill("{0} - đã trộn ({1})", &[&self.stem(), &count.to_string()]), FACTS.ending);
        self.tell(&self.text.fill("Đã tạo “{0}”", &[&name]));
        self.add_document(name, Paper::Doc(Box::new(writing)));
    }

    fn pick_folder(&self, batch: Batch, busy: String) {
        let picker = || rfd::AsyncFileDialog::new();
        let picker = self.home.window().with_winit_window(|window| picker().set_parent(window)).unwrap_or_else(picker);
        let started = slint::spawn_local(async move {
            let Some(folder) = picker.pick_folder().await else { return };
            let folder = folder.path().to_owned();
            Self::with_current(|app| app.save_copies(batch, folder, &busy));
        });
        if started.is_err() {
            self.fail(ACTION_FAILED);
        }
    }

    pub(super) fn save_copies(&self, batch: Batch, folder: PathBuf, busy: &str) {
        self.work_on(busy, move |_| batch.write_into(&folder), |app, made| match made {
            Err(Failed::Broken(error)) => {
                eprintln!("merge: {error}");
                app.fail("Chưa ghi được đủ các tệp. Hãy chọn thư mục khác rồi thử lại.");
            }
            made => app.settled(made, |app, (written, all)| {
                let (written, all) = (written.to_string(), all.to_string());
                app.tell(&if written == all { app.text.fill("Đã lưu {0} tệp .docx", &[&written]) } else { app.text.fill("Đã lưu {0} tệp .docx đầu tiên trong {1} bản", &[&written, &all]) });
            }),
        });
    }

    fn ask_mail_drafts(&self) {
        let Some((headers, count)) = self.with_list(|list| (list.headers.clone(), list.active().len())) else { return };
        let saved = self.page_setting("mergeEmail");
        let words = |key: &str, plain: &str| saved[key].as_str().unwrap_or(plain).to_owned();
        let columns = std::iter::once(self.text.t("(chọn cột)")).chain(headers.iter().cloned()).map(Into::into).collect();
        let column = self.mail_column().map_or(0, |column| column as i32 + 1);
        self.ask_form(Form {
            title: "Soạn thư trong ứng dụng email".into(),
            text: String::new(),
            agree: "Soạn thư",
            fields: vec![
                FormField { picked: column, ..choice_field("Gửi tới (cột chứa email)", columns) },
                text_field("Đồng gửi (CC), có thể dùng «Tên cột»", &words("cc", "")),
                text_field("Tiêu đề, có thể dùng «Tên cột»", &words("subject", &self.stem())),
                text_field("Bản ghi (vd 1-20)", &format!("1-{}", count.min(MOST_FILES))),
            ],
            submit: Box::new(move |app, fields| {
                let Some(to) = at(&fields[0]).checked_sub(1) else { return Err(app.text.t("Chọn cột chứa email.")) };
                let Some(span) = span_of(&fields[3].value, count) else { return Err(app.text.fill("Nhập bản ghi từ 1 đến {0}.", &[&count.to_string()])) };
                if span.len() > MOST_FILES {
                    return Err(app.text.fill("Mỗi lần soạn tối đa {0} thư.", &[&MOST_FILES.to_string()]));
                }
                let mail = Mail { to, copy: fields[1].value.to_string(), subject: fields[2].value.to_string(), span };
                let column = headers[to].clone();
                Ok(Box::new(move |app| app.keep_mail(&column, mail)))
            }),
        });
    }

    fn keep_mail(&self, column: &str, mail: Mail) {
        let mut saved = self.page_setting("mergeEmail");
        if !saved.is_object() {
            saved = json!({ "format": "text" });
        }
        (saved["to"], saved["cc"], saved["subject"]) = (column.into(), mail.copy.as_str().into(), mail.subject.as_str().into());
        self.change_doc(|document| document.set_page("mergeEmail", &saved));
        self.finish_merge(Goal::Mail(mail));
    }

    fn show_mail_drafts(&self, drafts: Vec<Draft>) {
        if drafts.is_empty() {
            return self.fail("Không có thư nào có địa chỉ email trong phạm vi đã chọn");
        }
        self.with_merge(|merge| merge.drafts = drafts);
        self.open_doc_pane(Side::Drafts);
    }

    pub(super) fn open_draft(&self, index: usize) {
        let Some(link) = self.with_merge(|merge| merge.drafts.get(index).map(|draft| draft.link.clone())).flatten() else { return };
        self.in_background(
            move |_| open::that_detached(link).is_ok(),
            move |app, opened| {
                if !opened {
                    return app.fail("Chưa mở được ứng dụng email trên máy này.");
                }
                app.with_merge(|merge| {
                    if let Some(draft) = merge.drafts.get_mut(index) {
                        draft.opened = true;
                    }
                });
                app.show_writing();
            },
        );
    }
}
