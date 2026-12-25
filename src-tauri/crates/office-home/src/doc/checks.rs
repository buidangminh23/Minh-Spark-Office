use super::reviewpane::{cut, Shown, Side};
use super::Writing;
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::text_content;
use crate::{Act, PaneRow, PopupRow};
use office_doc::{Barrier, Difference, Ease, Fault, FaultKind, Position, Proofreader, Selection, Weight};
use std::cell::RefCell;

pub(super) const TEXT_ENDINGS: [&str; 5] = ["docx", "txt", "md", "html", "htm"];
const MOST_ROWS: usize = 200;
const WHOLE_SCORE: f64 = 100.0;
const KINDS: [(FaultKind, &str, f64); 3] = [(FaultKind::Spelling, "Chính tả ({0})", 5.0), (FaultKind::Grammar, "Ngữ pháp ({0})", 4.0), (FaultKind::Style, "Trình bày ({0})", 2.0)];

type Skipped = (&'static str, String);

struct Checked {
    of: (String, u64),
    faults: Vec<Fault>,
    ease: Ease,
}

struct Comparison {
    of: String,
    name: String,
    found: Vec<Difference>,
}

#[derive(Default)]
pub(super) struct Checks {
    reader: RefCell<Proofreader>,
    checked: RefCell<Option<Checked>>,
    skipped: RefCell<Vec<Skipped>>,
    compared: RefCell<Option<Comparison>>,
}

impl Checks {
    pub fn rest(&self) {
        self.reader.take();
        self.checked.take();
    }

    pub fn forget(&self, id: &str) {
        self.rest();
        self.compared.borrow_mut().take_if(|compared| compared.of == id);
    }
}

pub(crate) fn older_text(content: &[u8]) -> Result<Option<String>, String> {
    Ok(Writing::open(content)?.map(|writing| writing.document.words_by_line()))
}

fn plain_text(bytes: &[u8]) -> Result<String, String> {
    let wide = |join: fn([u8; 2]) -> u16| String::from_utf16(&bytes[2..].as_chunks::<2>().0.iter().map(|pair| join(*pair)).collect::<Vec<_>>()).map_err(|error| error.to_string());
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        _ => std::str::from_utf8(bytes).map(|text| text.trim_start_matches('\u{feff}').to_owned()).map_err(|error| error.to_string()),
    }
}

fn page_body(page: &str) -> &str {
    let lower = page.to_ascii_lowercase();
    let start = lower.find("<body").and_then(|at| Some(at + lower[at..].find('>')? + 1)).unwrap_or(0);
    let end = lower.rfind("</body").filter(|end| *end >= start).unwrap_or(page.len());
    &page[start..end]
}

pub(super) fn file_content(name: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    let ending = name.rsplit_once('.').map(|(_, ending)| ending.to_ascii_lowercase()).unwrap_or_default();
    match ending.as_str() {
        "docx" => Ok(office_word::read(bytes).map_err(|error| error.to_string())?.content),
        "html" | "htm" => serde_json::to_vec(&serde_json::json!({ "kind": "doc", "json": page_body(&plain_text(bytes)?) })).map_err(|error| error.to_string()),
        _ => text_content(plain_text(bytes)?.as_bytes()),
    }
}

fn file_text(name: &str, bytes: &[u8]) -> Result<String, String> {
    if TEXT_ENDINGS[1..3].iter().any(|ending| name.to_ascii_lowercase().ends_with(ending)) {
        return plain_text(bytes);
    }
    older_text(&file_content(name, bytes)?)?.ok_or_else(|| "the file uses parts that only the full editor shows".to_owned())
}

fn score(faults: &[Fault], words: usize) -> u32 {
    let lost: f64 = KINDS.iter().map(|(kind, _, weight)| faults.iter().filter(|fault| fault.kind == *kind).count() as f64 * weight).sum();
    (WHOLE_SCORE - lost / words.max(1) as f64 * WHOLE_SCORE).round().max(0.0) as u32
}

impl App {
    fn title_row(&self, label: String) -> PaneRow {
        PaneRow { title: true, label: label.into(), ..PaneRow::default() }
    }

    fn check_row(&self, index: usize, detail: String, label: String) -> PaneRow {
        PaneRow { label: label.into(), detail: detail.into(), on: self.picked_index() == Some(index), value: index.to_string().into(), ..PaneRow::default() }
    }

    fn check_again(&self) {
        let checks = &self.doc_screen.pane.checks;
        let Some(revision) = self.with_writing(|writing| writing.document.revision()) else { return };
        let of = (self.desk.current.borrow().clone(), revision);
        if checks.checked.borrow().as_ref().is_some_and(|checked| checked.of == of) {
            return;
        }
        let found = self.with_writing(|writing| checks.reader.borrow_mut().check(&writing.document));
        checks.checked.replace(found.map(|(faults, ease)| Checked { of, faults, ease }));
    }

    fn open_faults(&self) -> Vec<Fault> {
        self.check_again();
        let checks = &self.doc_screen.pane.checks;
        let skipped = checks.skipped.borrow();
        let is_open = |fault: &&Fault| !skipped.iter().any(|(message, text)| *message == fault.message && *text == fault.text);
        checks.checked.borrow().as_ref().map(|checked| checked.faults.iter().filter(is_open).cloned().collect()).unwrap_or_default()
    }

    fn fault_text(&self, fault: &Fault) -> String {
        let text = cut(&fault.text.replace(' ', "·"));
        fault.fix.as_ref().map_or_else(|| format!("“{text}”"), |fix| format!("“{text}” → “{}”", fix.replace(' ', "·")))
    }

    pub(super) fn faults_shown(&self) -> Shown {
        let faults = self.open_faults();
        let ease = self.doc_screen.pane.checks.checked.borrow().as_ref().map(|checked| checked.ease).unwrap_or_default();
        let average = format!("{:.1}", ease.words_in_sentence).replace('.', ",");
        let mut rows = vec![
            self.title_row(self.text.fill("Điểm {0}/100 · dễ đọc {1}/100", &[&score(&faults, ease.words).to_string(), &ease.score.to_string()])),
            self.title_row(self.text.fill("Câu trung bình {0} từ", &[&average])),
        ];
        for (kind, title, _) in KINDS {
            let of_kind: Vec<(usize, &Fault)> = faults.iter().enumerate().filter(|(_, fault)| fault.kind == kind).collect();
            if !of_kind.is_empty() {
                rows.push(self.title_row(self.text.fill(title, &[&of_kind.len().to_string()])));
            }
            rows.extend(of_kind.into_iter().take(MOST_ROWS).map(|(index, fault)| self.check_row(index, self.text.fill(fault.message, &[&fault.detail]), self.fault_text(fault))));
        }
        Shown {
            title: self.text.fill("Chính tả & ngữ pháp ({0})", &[&faults.len().to_string()]),
            empty: self.text.t("Không phát hiện lỗi nào. Văn bản sạch."),
            tools: if faults.iter().any(|fault| fault.fix.is_some()) { vec![("Sửa mọi lỗi có gợi ý", "faults-all")] } else { Vec::new() },
            rows: if faults.is_empty() { Vec::new() } else { rows },
        }
    }

    fn barriers(&self) -> Vec<Barrier> {
        self.with_writing(|writing| writing.document.barriers()).unwrap_or_default()
    }

    pub(super) fn barriers_shown(&self) -> Shown {
        let found = self.barriers();
        let row = |(index, barrier): (usize, &Barrier)| {
            let weight = match barrier.weight {
                Weight::Error => "Lỗi",
                Weight::Warning => "Cảnh báo",
                Weight::Tip => "Gợi ý",
            };
            let parts: Vec<&str> = barrier.parts.iter().map(String::as_str).collect();
            self.check_row(index, format!("{} · {}", self.text.t(weight), self.text.fill(barrier.title, &parts)), self.text.fill(barrier.detail, &parts))
        };
        Shown {
            title: self.text.fill("Trợ năng ({0})", &[&found.len().to_string()]),
            empty: self.text.t("Không phát hiện vấn đề nào về ảnh, tiêu đề, bảng, độ tương phản và liên kết."),
            tools: Vec::new(),
            rows: found.iter().enumerate().take(MOST_ROWS).map(row).collect(),
        }
    }

    pub(super) fn compared_shown(&self) -> Shown {
        let compared = self.doc_screen.pane.checks.compared.borrow();
        let compared = compared.as_ref().filter(|compared| compared.of == *self.desk.current.borrow());
        let found = compared.map(|compared| compared.found.as_slice()).unwrap_or_default();
        let row = |(index, change): (usize, &Difference)| {
            let side = if change.side == office_doc::Side::Added { "Có thêm trong bản này" } else { "Đã bỏ khỏi bản này" };
            self.check_row(index, self.text.t(side), cut(&change.text))
        };
        let mut rows: Vec<PaneRow> = found.iter().enumerate().take(MOST_ROWS).map(row).collect();
        if let Some(compared) = compared.filter(|compared| !compared.found.is_empty()) {
            rows.insert(0, self.title_row(self.text.fill("So với “{0}”", &[&compared.name])));
        }
        Shown {
            title: self.text.fill("So sánh ({0})", &[&found.len().to_string()]),
            empty: self.text.t(if compared.is_some() { "Hai bản giống nhau." } else { "Chưa chọn tệp để so sánh." }),
            tools: vec![("Chọn tệp khác", "compare")],
            rows,
        }
    }

    pub(super) fn checked_place(&self) -> Option<Selection> {
        let index = self.picked_index()?;
        match self.doc_side() {
            Side::Faults => self.open_faults().into_iter().nth(index).map(|fault| fault.place),
            Side::Barriers => self.barriers().into_iter().nth(index).map(|barrier| Selection::caret(barrier.place)),
            _ => self.doc_screen.pane.checks.compared.borrow().as_ref()?.found.get(index).map(|change| Selection::caret(Position::new(change.path.clone(), 0))),
        }
    }

    pub(super) fn fault_rows(&self) -> Vec<PopupRow> {
        let Some(fault) = self.picked_index().and_then(|index| self.open_faults().into_iter().nth(index)) else { return Vec::new() };
        let fix = fault.fix.map(|fix| choice(&self.text.fill("Sửa thành “{0}”", &[&fix.replace(' ', "·")]), Act::DocReview, "fault-fix", false));
        fix.into_iter().chain([choice(&self.text.t("Bỏ qua mọi chỗ giống thế này"), Act::DocReview, "fault-skip", false)]).collect()
    }

    pub(super) fn act_on_faults(&self, wanted: &str) {
        let faults = self.open_faults();
        let picked = || self.picked_index().and_then(|index| faults.get(index)).cloned();
        match (wanted, picked()) {
            ("all", _) => self.fix_faults(&faults),
            ("fix", Some(fault)) => self.fix_faults(&[fault]),
            ("skip", Some(fault)) => {
                self.doc_screen.pane.checks.skipped.borrow_mut().push((fault.message, fault.text));
                self.show_writing();
            }
            ("", _) => self.toggle_doc_pane(Side::Faults),
            _ => {}
        }
    }

    fn fix_faults(&self, faults: &[Fault]) {
        let mut fixed = 0;
        self.change_doc(|document| fixed = document.fix_faults(faults));
        self.doc_screen.pane.picked.take();
        self.show_writing();
        self.tell(&self.text.fill("Đã sửa {0} lỗi", &[&fixed.to_string()]));
    }

    pub(super) fn ask_compared_file(&self) {
        self.pick_then("Word, TXT, Markdown, HTML", &TEXT_ENDINGS, false, |app, files| {
            for (name, bytes) in files {
                app.compare_file(name, bytes);
            }
        });
    }

    pub(super) fn compare_file(&self, name: String, bytes: Vec<u8>) {
        let asked = self.desk.current.borrow().clone();
        let read = name.clone();
        self.in_background(
            move |_| file_text(&read, &bytes),
            move |app, older| match older {
                Ok(_) if *app.desk.current.borrow() != asked => {}
                Ok(older) => app.show_differences(&name, &older),
                Err(error) => {
                    eprintln!("compare: {error}");
                    app.fail("Không đọc được tệp để so sánh.");
                }
            },
        );
    }

    pub(crate) fn show_differences(&self, name: &str, older: &str) {
        let Some(found) = self.with_writing(|writing| writing.document.differences_from(older)) else { return };
        let of = self.desk.current.borrow().clone();
        self.doc_screen.pane.picked.take();
        self.doc_screen.pane.checks.compared.replace(Some(Comparison { of, name: name.to_owned(), found }));
        self.open_doc_pane(Side::Compared);
    }
}
