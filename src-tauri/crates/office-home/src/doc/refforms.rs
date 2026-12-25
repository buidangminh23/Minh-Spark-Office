use super::page::YES_NO;
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::FormField;
use office_doc::{format_date, Atom, AtomKind, Caption, Landmark, Position};
use serde_json::{json, Value};
use std::rc::Rc;

const NOTE_FORMATS: [(&str, &str); 4] = [("1, 2, 3", "decimal"), ("a, b, c", "lower-alpha"), ("i, ii, iii", "lower-roman"), ("*, †, ‡", "symbol")];
const CAPTION_FORMATS: [(&str, &str); 5] = [("1, 2, 3", "decimal"), ("a, b, c", "lower-alpha"), ("A, B, C", "upper-alpha"), ("i, ii, iii", "lower-roman"), ("I, II, III", "upper-roman")];
const CAPTION_LABELS: [(&str, &str); 5] = [("Hình", "Hình"), ("Bảng", "Bảng"), ("Biểu đồ", "Biểu đồ"), ("Công thức", "Công thức"), ("Sơ đồ", "Sơ đồ")];
const PLACES: [(&str, &str); 2] = [("Dưới đối tượng đang chọn", "after"), ("Trên đối tượng đang chọn", "before")];
const RESTARTS: [(&str, &str); 2] = [("Liên tục", "continuous"), ("Đánh lại mỗi trang", "page")];
const SHOWN: [(&str, &str); 2] = [("Nội dung đích", "text"), ("Số trang đích", "page")];
const SOURCE_KINDS: [(&str, &str); 5] = [("Sách", "book"), ("Bài báo", "article"), ("Trang web", "web"), ("Báo cáo", "report"), ("Khác", "other")];
const CATEGORIES: [&str; 8] = ["Hiến pháp", "Bộ luật, Luật", "Nghị định", "Thông tư", "Quyết định", "Án lệ", "Điều ước quốc tế", "Khác"];
const LEADERS: [(&str, &str); 4] = [("Chấm", "dots"), ("Gạch", "dashes"), ("Gạch liền", "underline"), ("Không có", "none")];
const LEVELS: [(&str, &str); 6] = [("1", "1"), ("2", "2"), ("3", "3"), ("4", "4"), ("5", "5"), ("6", "6")];
const CHIP_FIELDS: [(&str, &str, &str); 4] = [("date", "Chip ngày", "Ngày"), ("person", "Chip người", "Người"), ("place", "Chip địa điểm", "Địa điểm"), ("file", "Chip tên tệp", "Tên tệp")];
const STATUSES: &str = "Chưa bắt đầu, Đang làm, Chờ duyệt, Hoàn thành";
const ID_BASE: u128 = 36;

pub(super) fn fresh_id(start: &str) -> String {
    let mut left = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |time| time.as_nanos());
    let mut digits = Vec::new();
    while left > 0 {
        digits.push(char::from_digit((left % ID_BASE) as u32, ID_BASE as u32).unwrap_or('0'));
        left /= ID_BASE;
    }
    start.chars().chain(digits).collect()
}

fn typed(field: &FormField) -> String {
    field.value.trim().to_owned()
}

fn at(field: &FormField) -> usize {
    usize::try_from(field.picked).unwrap_or_default()
}

fn dashed(name: &str) -> String {
    name.split_whitespace().collect::<Vec<_>>().join("-")
}

impl App {
    pub(super) fn ask_doc_form(&self, name: &str) {
        match name {
            "bookmark" => self.ask_bookmark(None),
            "equation" => self.ask_equation(None),
            "refer" => self.ask_reference(),
            "foot" | "end" => self.ask_note(name == "end", None),
            "notes" => self.ask_note_numbers(),
            "source" => self.ask_source(),
            "caption" => self.ask_caption(),
            "index" => self.ask_index(),
            "authority" => self.ask_authority(),
            "contents" => self.ask_contents(),
            "signature" => self.ask_signature(),
            "chip-status" => self.ask_statuses(),
            _ => self.ask_chip(name.trim_start_matches("chip-")),
        }
    }

    fn picked_words(&self) -> String {
        self.with_writing(|writing| writing.document.selected_text()).unwrap_or_default().split_whitespace().collect::<Vec<_>>().join(" ")
    }

    fn ask_note_words(&self, (title, label, value): (&'static str, &str, &str), agree: &'static str, put: impl Fn(&App, String) + 'static) {
        let put = Rc::new(put);
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree,
            fields: vec![text_field(label, value)],
            submit: Box::new(move |app, fields| {
                let words = typed(&fields[0]);
                if words.is_empty() {
                    return Err(app.text.t("Hãy nhập nội dung."));
                }
                let put = put.clone();
                Ok(Box::new(move |app| put(app, words)))
            }),
        });
    }

    pub(super) fn put_atom(&self, kind: AtomKind, now: Option<&Position>, attrs: Value) {
        self.change_doc(|document| match now {
            Some(place) => document.change_atom(place, &attrs),
            None => document.insert_atom(kind, &attrs),
        });
    }

    fn ask_bookmark(&self, now: Option<(Position, String)>) {
        let (title, agree) = if now.is_some() { ("Sửa dấu trang", "Lưu") } else { ("Dấu trang", "Thêm") };
        let (place, name) = now.map_or((None, String::new()), |(place, name)| (Some(place), name));
        self.ask_note_words((title, "Tên (không dấu cách)", &name), agree, move |app, name| app.put_atom(AtomKind::Bookmark, place.as_ref(), json!({ "name": dashed(&name) })));
    }

    fn ask_note(&self, end: bool, now: Option<(Position, String)>) {
        let title = match (end, now.is_some()) {
            (false, false) => "Chèn chú thích cuối trang",
            (true, false) => "Chèn chú thích cuối tài liệu",
            (false, true) => "Sửa chú thích cuối trang",
            (true, true) => "Sửa chú thích cuối",
        };
        let words = now.as_ref().map(|now| now.1.clone()).unwrap_or_default();
        self.ask_note_words((title, "Nội dung chú thích", &words), if now.is_some() { "Lưu" } else { "Chèn" }, move |app, words| match &now {
            Some((place, _)) => app.put_atom(AtomKind::Note, Some(place), json!({ "text": words })),
            None => app.change_doc(|document| document.insert_note(&words, end)),
        });
    }

    fn ask_note_numbers(&self) {
        let start = self.page_setting("footnoteStart").as_f64().unwrap_or(1.0);
        self.ask_form(Form {
            title: "Chú thích".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                self.page_choice("Kiểu số ở cuối trang", &NOTE_FORMATS, &self.page_text("footnoteFormat", "decimal")),
                self.page_choice("Kiểu số ở cuối tài liệu", &NOTE_FORMATS, &self.page_text("endnoteFormat", "lower-roman")),
                text_field("Bắt đầu từ", &start.to_string()),
                self.page_choice("Đánh số", &RESTARTS, &self.page_text("footnoteRestart", "continuous")),
            ],
            submit: Box::new(|app, fields| {
                let Some(start) = typed(&fields[2]).parse::<u32>().ok().filter(|start| (1..=9999).contains(start)) else { return Err(app.text.t("Số bắt đầu phải từ 1 đến 9999.")) };
                let page = json!({ "footnoteFormat": NOTE_FORMATS[at(&fields[0])].1, "endnoteFormat": NOTE_FORMATS[at(&fields[1])].1, "footnoteStart": start, "footnoteRestart": RESTARTS[at(&fields[3])].1 });
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }

    fn ask_reference(&self) {
        let marks: Vec<Landmark> = self.with_writing(|writing| writing.document.landmarks()).unwrap_or_default();
        if marks.is_empty() {
            return self.fail("Chưa có tiêu đề, nhãn hay dấu trang nào để tham chiếu.");
        }
        let labels = marks.iter().map(|mark| format!("{}: {}", self.text.t(mark.kind.as_deref().unwrap_or("Dấu trang")), mark.label).into()).collect();
        self.ask_form(Form {
            title: "Tham chiếu chéo".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![crate::desk::choice_field("Đích", labels), self.page_choice("Hiển thị", &SHOWN, "text")],
            submit: Box::new(move |_, fields| {
                let mark = &marks[at(&fields[0]).min(marks.len() - 1)];
                let (place, known, show) = (mark.at.clone(), mark.bookmark.is_some(), SHOWN[at(&fields[1])].1);
                let name = mark.bookmark.clone().unwrap_or_else(|| fresh_id("ref"));
                Ok(Box::new(move |app| app.change_doc(|document| document.refer_to(&place, &name, (known, show)))))
            }),
        });
    }

    fn ask_source(&self) {
        let year = chrono::Datelike::year(&chrono::Local::now()).to_string();
        let words = [("Tác giả", ""), ("Tiêu đề", ""), ("Năm", &year), ("Nhà xuất bản", ""), ("Đường dẫn", ""), ("Trang", "")];
        let fields = std::iter::once(self.page_choice("Loại", &SOURCE_KINDS, "book")).chain(words.iter().map(|(label, value)| text_field(label, value)));
        self.ask_form(Form {
            title: "Thêm nguồn mới".into(),
            text: String::new(),
            agree: "Thêm và trích dẫn",
            fields: fields.collect(),
            submit: Box::new(|app, fields| {
                let [authors, title, year, publisher, url, pages] = std::array::from_fn(|index| typed(&fields[index + 1]));
                if authors.is_empty() || title.is_empty() {
                    return Err(app.text.t("Nhập tác giả và tiêu đề của nguồn."));
                }
                let id = fresh_id("src");
                let source = json!({ "id": id, "type": SOURCE_KINDS[at(&fields[0])].1, "authors": authors, "title": title, "year": year, "publisher": publisher, "url": url, "pages": pages });
                Ok(Box::new(move |app| app.put_source(source)))
            }),
        });
    }

    fn put_source(&self, source: Value) {
        let id = source["id"].clone();
        let sources: Vec<Value> = self.sources().into_iter().chain(std::iter::once(source)).collect();
        self.change_doc(|document| {
            document.as_one(|document| {
                document.set_page("sources", &json!(sources));
                document.insert_atom(AtomKind::Citation, &json!({ "sourceId": id }));
            });
        });
    }

    fn ask_caption(&self) {
        self.ask_form(Form {
            title: "Chèn nhãn".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![
                self.page_choice("Nhãn", &CAPTION_LABELS, "Hình"),
                text_field("Hoặc nhãn mới", ""),
                text_field("Nội dung", ""),
                self.page_choice("Kiểu số", &CAPTION_FORMATS, "decimal"),
                self.page_choice("Vị trí", &PLACES, "after"),
                self.page_choice("Bỏ chữ nhãn, chỉ giữ số", &YES_NO, ""),
            ],
            submit: Box::new(|_, fields| {
                let own = typed(&fields[1]);
                let kind = if own.is_empty() { CAPTION_LABELS[at(&fields[0])].1.to_owned() } else { own };
                let caption = Caption { kind, format: CAPTION_FORMATS[at(&fields[3])].1.into(), text: typed(&fields[2]), below: at(&fields[4]) == 0, named: at(&fields[5]) == 0 };
                Ok(Box::new(move |app| app.change_doc(|document| document.insert_caption(&caption))))
            }),
        });
    }

    fn ask_index(&self) {
        let picked = self.picked_words();
        self.ask_form(Form {
            title: "Đánh dấu mục chỉ mục".into(),
            text: String::new(),
            agree: "Đánh dấu",
            fields: vec![text_field("Mục chính", &picked), text_field("Mục phụ (không bắt buộc)", ""), self.page_choice("Đánh dấu mọi lần xuất hiện của từ này", &YES_NO, "")],
            submit: Box::new(move |app, fields| {
                let (main, sub, all) = (typed(&fields[0]), typed(&fields[1]), at(&fields[2]) == 1);
                if main.is_empty() {
                    return Err(app.text.t("Hãy nhập mục chính"));
                }
                let term = if sub.is_empty() { main.clone() } else { format!("{main}: {sub}") };
                let wanted = if picked.is_empty() { main } else { picked.clone() };
                Ok(Box::new(move |app| app.mark_entry(AtomKind::IndexEntry, &json!({ "term": term }), all.then_some(wanted))))
            }),
        });
    }

    fn mark_entry(&self, kind: AtomKind, attrs: &Value, all: Option<String>) {
        let Some(text) = all else { return self.change_doc(|document| document.insert_atom(kind, attrs)) };
        let marked = std::cell::Cell::new(0);
        self.change_doc(|document| marked.set(document.mark_all(&text, kind, attrs)));
        self.tell(&self.text.fill("Đã đánh dấu {0} vị trí", &[&marked.get().to_string()]));
    }

    fn ask_authority(&self) {
        let choices = CATEGORIES.iter().map(|name| self.text.t(name).into()).collect();
        self.ask_form(Form {
            title: "Đánh dấu viện dẫn".into(),
            text: String::new(),
            agree: "Đánh dấu",
            fields: vec![text_field("Tên đầy đủ", &self.picked_words()), text_field("Tên viết tắt", ""), crate::desk::choice_field("Nhóm", choices), self.page_choice("Đánh dấu mọi chỗ", &YES_NO, "")],
            submit: Box::new(|app, fields| {
                let (text, short, all) = (typed(&fields[0]), typed(&fields[1]), at(&fields[3]) == 1);
                if text.is_empty() {
                    return Err(app.text.t("Hãy nhập tên văn bản."));
                }
                let attrs = json!({ "text": text, "short": short, "category": CATEGORIES[at(&fields[2]).min(CATEGORIES.len() - 1)] });
                Ok(Box::new(move |app| app.mark_entry(AtomKind::AuthorityEntry, &attrs, all.then_some(text))))
            }),
        });
    }

    fn ask_contents(&self) {
        self.ask_form(Form {
            title: "Mục lục tuỳ chỉnh".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![
                text_field("Tiêu đề", "MỤC LỤC"),
                self.page_choice("Số cấp", &LEVELS, "3"),
                self.page_choice("Nét dẫn", &LEADERS, "dots"),
                self.page_choice("Ẩn số trang", &YES_NO, ""),
            ],
            submit: Box::new(|_, fields| {
                let title = typed(&fields[0]);
                let attrs = json!({ "levels": at(&fields[1]) + 1, "showPages": at(&fields[3]) == 0, "showTitle": !title.is_empty(), "titleText": title, "leader": LEADERS[at(&fields[2])].1 });
                Ok(Box::new(move |app| app.change_doc(|document| document.insert_leaf(office_doc::Kind::Contents, &attrs))))
            }),
        });
    }

    fn ask_signature(&self) {
        self.ask_form(Form {
            title: "Dòng chữ ký".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![text_field("Chức danh", ""), text_field("Họ và tên", ""), self.page_choice("Thêm dòng ngày tháng", &YES_NO, "1")],
            submit: Box::new(|_, fields| {
                let line = |text: &str, mark: &str| {
                    let content = if text.is_empty() { json!([]) } else { json!([{ "type": "text", "text": text, "marks": [{ "type": mark }] }]) };
                    json!({ "type": "paragraph", "attrs": { "textAlign": "center", "keepNext": true }, "content": content })
                };
                let dated = (at(&fields[2]) == 1).then(|| line(&format_date("long", &chrono::Local::now()), "italic"));
                let rest = [line(&typed(&fields[0]).to_uppercase(), "bold"), line("", ""), line("", ""), line("", ""), line(&typed(&fields[1]), "bold")];
                let content: Vec<Value> = dated.into_iter().chain(rest).collect();
                Ok(Box::new(move |app| app.put_content(&json!(content))))
            }),
        });
    }

    fn ask_statuses(&self) {
        self.ask_note_words(("Danh sách thả xuống", "Các lựa chọn, cách nhau bằng dấu phẩy", STATUSES), "Chèn", |app, words| {
            let options: Vec<&str> = words.split(',').map(str::trim).filter(|option| !option.is_empty()).collect();
            if let Some(first) = options.first() {
                app.put_atom(AtomKind::Chip, None, json!({ "kind": "status", "value": first, "options": options.join("|") }));
            }
        });
    }

    fn ask_chip(&self, kind: &str) {
        let Some((kind, title, label)) = CHIP_FIELDS.iter().find(|chip| chip.0 == kind).copied() else { return };
        let value = if kind == "date" { chrono::Local::now().format("%-d/%-m/%Y").to_string() } else { String::new() };
        self.ask_note_words((title, label, &value), "Chèn", move |app, words| app.put_atom(AtomKind::Chip, None, json!({ "kind": kind, "value": words })));
    }

    pub(super) fn edit_atom(&self, place: &Position) -> bool {
        let Some(atom) = self.with_writing(|writing| writing.document.atom_at(place)).flatten() else { return false };
        let place = place.clone();
        match atom.kind {
            AtomKind::Note => self.ask_note(atom.is_end_note(), Some((place, atom.word("text")))),
            AtomKind::Equation => self.ask_equation(Some((place, &atom))),
            AtomKind::Bookmark => self.ask_bookmark(Some((place, atom.word("name")))),
            AtomKind::Chip => self.edit_chip(place, &atom),
            AtomKind::Sign => self.ask_note_words(("Điền trường ký", "Nội dung", &atom.word("value")), "Lưu", move |app, words| app.put_atom(AtomKind::Sign, Some(&place), json!({ "value": words }))),
            AtomKind::IndexEntry => self.ask_note_words(("Sửa mục chỉ mục", "Mục", &atom.word("term")), "Lưu", move |app, words| app.put_atom(AtomKind::IndexEntry, Some(&place), json!({ "term": words }))),
            _ => return false,
        }
        true
    }

    fn edit_chip(&self, place: Position, atom: &Atom) {
        let (options, value) = (atom.word("options"), atom.word("value"));
        let options: Vec<String> = options.split('|').filter(|option| !option.is_empty()).map(str::to_owned).collect();
        if options.is_empty() {
            return self.ask_note_words(("Sửa chip", "Giá trị", &value), "Lưu", move |app, words| app.put_atom(AtomKind::Chip, Some(&place), json!({ "value": words })));
        }
        let picked = options.iter().position(|option| *option == value).unwrap_or_default() as i32;
        let field = FormField { picked, ..crate::desk::choice_field("Giá trị", options.iter().map(Into::into).collect()) };
        self.ask_form(Form {
            title: "Chọn giá trị".into(),
            text: String::new(),
            agree: "Chọn",
            fields: vec![field],
            submit: Box::new(move |_, fields| {
                let (value, place) = (options[at(&fields[0]).min(options.len() - 1)].clone(), place.clone());
                Ok(Box::new(move |app| app.put_atom(AtomKind::Chip, Some(&place), json!({ "value": value }))))
            }),
        });
    }
}
