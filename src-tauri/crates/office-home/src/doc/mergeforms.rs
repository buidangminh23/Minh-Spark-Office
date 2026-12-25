use super::mergelist::{at, NO_LIST};
use super::page::{picked, YES_NO};
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{self, Do, Rule};
use crate::desk::{choice_field, text_field, Form};
use crate::{Act, FormField, Popup, PopupRow};
use office_doc::{Address, AtomKind, Document, Greeting, MergeKind, MERGE_KINDS, NAME_STYLES, STD_FIELDS};
use serde_json::{json, Value};

const COUNTRIES: [(&str, &str); 3] = [("Chỉ ghi khi khác", "foreign"), ("Luôn ghi", "always"), ("Không ghi", "never")];
const OPENINGS: [&str; 5] = ["Kính gửi", "Thân gửi", "Gửi", "Chào", "Dear"];
const ENDINGS: [(&str, &str); 4] = [(",", ","), (":", ":"), ("!", "!"), ("(không)", "")];
const LISTS: &[Line] = &[Do("Tệp CSV hoặc Excel…", Act::DocMail, "list-file"), Do("Bảng tính của bạn…", Act::DocMail, "list-own")];
const EDITS: &[Line] = &[
    Do("Xem danh sách người nhận", Act::DocMail, "people"),
    Do("Thêm người nhận…", Act::DocMail, "person-new"),
    Rule,
    Do("Lọc…", Act::DocMail, "filter"),
    Do("Sắp xếp…", Act::DocMail, "sort"),
    Do("Bỏ bản trùng", Act::DocMail, "repeated"),
    Rule,
    Do("Chọn tất cả", Act::DocMail, "all-on"),
    Do("Bỏ chọn tất cả", Act::DocMail, "all-off"),
];
const RULES: &[Line] = &[
    Do("Nếu…Thì…Không thì…", Act::DocMail, "rule-if"),
    Do("Bỏ qua bản ghi nếu…", Act::DocMail, "rule-skipif"),
    Do("Bản ghi tiếp nếu…", Act::DocMail, "rule-nextif"),
    Do("Bản ghi tiếp", Act::DocMail, "rule-next"),
    Rule,
    Do("Số bản ghi", Act::DocMail, "rule-recnum"),
    Do("Số thứ tự trộn", Act::DocMail, "rule-seqnum"),
    Do("Điền khi trộn…", Act::DocMail, "rule-fillin"),
];
const FINISHES: &[Line] = &[
    Do("Tạo tài liệu mới chứa mọi bản", Act::DocMail, "finish-new"),
    Do("In tài liệu…", Act::DocMail, "finish-print"),
    Do("Lưu mỗi bản thành một .docx…", Act::DocMail, "finish-files"),
    Do("Soạn thư trong ứng dụng email…", Act::DocMail, "finish-mail"),
];
const ON_RECIPIENT: &[Line] = &[Do("Chọn hoặc bỏ chọn", Act::DocMail, "picked-toggle"), Do("Sửa…", Act::DocMail, "picked-edit"), Do("Xem bản ghi này", Act::DocMail, "picked-show")];

impl App {
    pub(super) fn merge_form_act(&self, verb: &str, rest: &str) -> bool {
        match verb {
            "kind" => self.set_merge_kind(rest),
            "field" => self.put_merge_field(rest),
            "address" => self.ask_address_block(),
            "greeting" => self.ask_greeting(),
            "rule" => self.put_rule(rest),
            "match" => self.match_field(rest),
            "relabel" => self.copy_first_label(),
            _ => return false,
        }
        true
    }

    fn set_merge_kind(&self, id: &str) {
        self.change_doc(|document| document.set_page("mergeType", &id.into()));
        match MergeKind::parse(id) {
            MergeKind::Envelopes => self.ask_mail("envelope"),
            MergeKind::Labels => self.ask_mail("labels"),
            _ => {}
        }
    }

    fn merge_kind(&self) -> MergeKind {
        MergeKind::parse(&self.page_text("mergeType", ""))
    }

    fn put_merge_field(&self, index: &str) {
        let name = self.merge_headers().and_then(|headers| headers.into_iter().nth(index.parse().ok()?));
        if let Some(name) = name {
            self.change_doc(|document| document.insert_atom(AtomKind::MergeField, &json!({ "name": name })));
        }
    }

    fn put_merge_block(&self, kind: &str, options: &Value) {
        self.change_doc(|document| document.insert_atom(AtomKind::MergeBlock, &json!({ "kind": kind, "options": options.to_string() })));
    }

    pub(super) fn guess_missing_map(&self) {
        self.with_merge(|merge| {
            if let Some(list) = merge.list.as_mut().filter(|list| !list.is_mapped()) {
                list.guess_map();
            }
        });
    }

    fn ask_address_block(&self) {
        if self.with_list(|_| ()).is_none() {
            return;
        }
        let usual = Address::default();
        self.ask_form(Form {
            title: "Chèn khối địa chỉ".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![
                self.page_choice("Cách ghi tên người nhận", &NAME_STYLES, &usual.name),
                self.page_choice("Ghi tên công ty", &YES_NO, "1"),
                self.page_choice("Quốc gia trong địa chỉ", &COUNTRIES, &usual.country),
                text_field("Không ghi khi quốc gia là", &usual.home),
            ],
            submit: Box::new(|_, fields| {
                let address = Address { name: picked(&fields[0], &NAME_STYLES).to_owned(), company: !picked(&fields[1], &YES_NO).is_empty(), country: picked(&fields[2], &COUNTRIES).to_owned(), home: fields[3].value.to_string() };
                Ok(Box::new(move |app| {
                    app.guess_missing_map();
                    app.put_merge_block("address", &address.options());
                }))
            }),
        });
    }

    fn ask_greeting(&self) {
        if self.with_list(|_| ()).is_none() {
            return;
        }
        let usual = Greeting::default();
        self.ask_form(Form {
            title: "Chèn dòng chào".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![
                choice_field("Lời chào", OPENINGS.iter().map(|opening| (*opening).into()).collect()),
                self.page_choice("Cách ghi tên người nhận", &NAME_STYLES, &usual.name),
                self.page_choice("Dấu câu", &ENDINGS, &usual.ending),
                text_field("Khi thiếu tên người nhận", &usual.fallback),
            ],
            submit: Box::new(|_, fields| {
                let opening = OPENINGS.get(at(&fields[0])).copied().unwrap_or(OPENINGS[0]).to_owned();
                let greeting = Greeting { opening, name: picked(&fields[1], &NAME_STYLES).to_owned(), ending: picked(&fields[2], &ENDINGS).to_owned(), fallback: fields[3].value.to_string() };
                Ok(Box::new(move |app| {
                    app.guess_missing_map();
                    app.put_merge_block("greeting", &greeting.options());
                }))
            }),
        });
    }

    fn put_rule(&self, kind: &str) {
        match kind {
            "if" => self.ask_rule("if"),
            "skipif" => self.ask_rule("skipif"),
            "nextif" => self.ask_rule("nextif"),
            "fillin" => self.ask_question(),
            _ => self.put_merge_block(kind, &json!({})),
        }
    }

    fn ask_rule(&self, kind: &'static str) {
        let Some(headers) = self.merge_headers() else { return };
        let mut fields = self.condition_fields(&headers);
        if kind == "if" {
            fields.extend([text_field("Thì chèn", ""), text_field("Không thì chèn", "")]);
        }
        self.ask_form(Form {
            title: "Quy tắc trộn".into(),
            text: String::new(),
            agree: "Chèn",
            fields,
            submit: Box::new(move |_, fields: &[FormField]| {
                let mut options = Self::typed_condition(&headers, fields).options();
                for (field, key) in fields.iter().skip(3).zip(["then", "otherwise"]) {
                    options[key] = field.value.as_str().into();
                }
                Ok(Box::new(move |app| app.put_merge_block(kind, &options)))
            }),
        });
    }

    fn ask_question(&self) {
        self.ask_form(Form {
            title: "Quy tắc trộn".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![text_field("Câu hỏi khi trộn", &self.text.t("Nhập nội dung")), text_field("Câu trả lời mặc định", "")],
            submit: Box::new(|app, fields| {
                let prompt = fields[0].value.trim().to_owned();
                if prompt.is_empty() {
                    return Err(app.text.t("Nhập câu hỏi khi trộn."));
                }
                let options = json!({ "prompt": prompt, "value": fields[1].value.as_str() });
                Ok(Box::new(move |app| app.put_merge_block("fillin", &options)))
            }),
        });
    }

    fn match_field(&self, value: &str) {
        if value == "guess" {
            self.with_list(office_doc::Recipients::guess_map);
            return self.show_writing();
        }
        let Some((index, label)) = value.parse::<usize>().ok().and_then(|index| Some((index, STD_FIELDS.get(index)?.1))) else { return };
        let Some((headers, now)) = self.with_list(|list| (list.headers.clone(), list.map[index])) else { return };
        let columns = std::iter::once(self.text.t("(không ghép)")).chain(headers).map(Into::into).collect();
        self.ask_form(Form {
            title: "Khớp trường".into(),
            text: String::new(),
            agree: "Lưu",
            fields: vec![FormField { picked: now.map_or(0, |column| column as i32 + 1), ..choice_field(label, columns) }],
            submit: Box::new(move |_, fields| {
                let column = at(&fields[0]).checked_sub(1);
                Ok(Box::new(move |app| {
                    app.with_list(|list| list.map[index] = column);
                    app.show_writing();
                }))
            }),
        });
    }

    fn copy_first_label(&self) {
        let mut is_done = false;
        self.change_doc(|document: &mut Document| is_done = document.update_labels());
        if is_done {
            self.tell(&self.text.t("Đã chép nhãn đầu tiên sang mọi nhãn"));
        } else {
            self.fail("Tài liệu chưa có lưới nhãn. Dùng Bắt đầu trộn → Nhãn.");
        }
    }

    fn list_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let list = self.with_merge(|merge| merge.list.as_ref().map(|list| (list.headers.clone(), list.map, list.active().len()))).flatten();
        let Some((headers, map, count)) = list else {
            return vec![PopupRow { title: true, label: self.text.t(NO_LIST).into(), ..PopupRow::default() }];
        };
        let row = |label: String, value: String| choice(&label, Act::DocMail, &value, false);
        match popup {
            Popup::MergeFields => headers.iter().enumerate().map(|(index, name)| row(format!("«{name}»"), format!("field-{index}"))).collect(),
            Popup::MergeFinish => std::iter::once(PopupRow { title: true, label: self.text.fill("{0} người nhận", &[&count.to_string()]).into(), ..PopupRow::default() }).chain(self.doc_lines(FINISHES)).collect(),
            Popup::MergeMatch => {
                let column = |index: usize| map[index].and_then(|column| headers.get(column).cloned()).unwrap_or_else(|| self.text.t("(không ghép)"));
                let fields = STD_FIELDS.iter().enumerate().map(|(index, field)| row(format!("{}: {}", self.text.t(field.1), column(index)), format!("match-{index}")));
                fields.chain(self.doc_lines(&[Rule, Do("Tự nhận lại", Act::DocMail, "match-guess")])).collect()
            }
            _ => self.doc_lines(EDITS),
        }
    }

    pub(super) fn merge_rows(&self, popup: Popup) -> Vec<PopupRow> {
        match popup {
            Popup::MergeKinds => {
                let now = self.merge_kind();
                MERGE_KINDS.iter().map(|(kind, id, label)| choice(&self.text.t(label), Act::DocMail, &format!("kind-{id}"), *kind == now)).collect()
            }
            Popup::MergeLists => self.doc_lines(LISTS),
            Popup::MergeRules => self.doc_lines(RULES),
            Popup::OnRecipient => self.doc_lines(ON_RECIPIENT),
            _ => self.list_rows(popup),
        }
    }
}
