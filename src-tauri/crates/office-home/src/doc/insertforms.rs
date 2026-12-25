use super::blocks::at;
use super::page::{is_color, picked, whole};
use crate::app::App;
use crate::desk::{choice_field, colored_qr, file_kind, text_field, Form};
use crate::FormField;
use office_doc::{like, Atom, AtomKind, Fields};
use serde_json::json;

const SYNONYMS: &str = include_str!("synonyms.tsv");
const PROPERTIES: [(&str, &str); 4] = [("Tác giả", "author"), ("Chủ đề", "subject"), ("Từ khoá", "keywords"), ("Đơn vị", "company")];
const DROP_CAPS: [(&str, &str); 3] = [("Không dùng", ""), ("Trong đoạn", "dropped"), ("Trên lề", "margin")];
const USUAL_LINES: f64 = 3.0;
const MOST_LINES: f64 = 6.0;
const MOST_GAP: f64 = 40.0;
const FILE_LIMIT: usize = 5 * 1024 * 1024;
const UNKNOWN_KIND: &str = "application/octet-stream";
const QR_SIDES: (f64, f64) = (80.0, 500.0);
const QR_SIDE: &str = "200";
const QR_INK: &str = "#000000";

fn synonyms(word: &str) -> Option<Vec<&'static str>> {
    let wanted = word.trim().to_lowercase();
    SYNONYMS.lines().map(|line| line.split('\t')).find_map(|mut words| (words.next() == Some(&wanted)).then(|| words.collect()))
}

fn plain_name(name: &str) -> String {
    let safe: String = name.chars().map(|letter| if letter.is_control() || r#"/\:*?"<>|"#.contains(letter) { '_' } else { letter }).collect();
    safe.trim_matches(['.', ' ']).to_owned()
}

fn channels(ink: &str) -> Option<[u8; 3]> {
    let value = u32::from_str_radix(ink.strip_prefix('#')?, 16).ok().filter(|_| is_color(ink))?;
    Some([(value >> 16) as u8, (value >> 8) as u8, value as u8])
}

impl App {
    pub(super) fn ask_doc_properties(&self) {
        let now = self.page_setting("properties");
        let counts = self.with_writing(|writing| writing.document.counts());
        let numbers = counts.map(|counts| [self.docs().get_pages() as usize, counts.words, counts.characters].map(|number| number.to_string())).unwrap_or_default();
        self.ask_form(Form {
            title: "Thuộc tính tài liệu".into(),
            text: self.text.fill("Trang: {0} · Từ: {1} · Ký tự: {2}", &numbers.each_ref().map(String::as_str)),
            agree: "Lưu",
            fields: PROPERTIES.iter().map(|(label, key)| text_field(label, now[key].as_str().unwrap_or_default())).collect(),
            submit: Box::new(move |_, fields| {
                let mut next = if now.is_object() { now.clone() } else { json!({}) };
                for ((_, key), field) in PROPERTIES.iter().zip(fields) {
                    next[key] = field.value.trim().into();
                }
                Ok(Box::new(move |app| app.put_page(json!({"properties": next}))))
            }),
        });
    }

    pub(super) fn ask_drop_cap(&self) {
        let now = |key: &str| self.with_writing(|writing| writing.document.paragraph_setting(key)).unwrap_or_default();
        let number = |key: &str, usual: f64| now(key).as_f64().unwrap_or(usual).to_string();
        let kind = if now("dropCap") == true { now("dropCapMode").as_str().unwrap_or("dropped").to_owned() } else { String::new() };
        self.ask_form(Form {
            title: "Chữ cái lớn đầu đoạn".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![self.page_choice("Kiểu", &DROP_CAPS, &kind), text_field("Số dòng phủ (2 đến 6)", &number("dropCapLines", USUAL_LINES)), text_field("Khoảng cách với chữ (0 đến 40 px)", &number("dropCapGap", 0.0))],
            submit: Box::new(|app, fields| {
                let gap = fields[2].value.trim().parse::<f64>().ok().filter(|gap| (0.0..=MOST_GAP).contains(gap));
                let (Some(lines), Some(gap)) = (whole(&fields[1], MOST_LINES).filter(|lines| *lines >= 2.0), gap) else { return Err(app.text.t("Nhập 2 đến 6 dòng và khoảng cách 0 đến 40.")) };
                let kind = picked(&fields[0], &DROP_CAPS);
                let value = if kind.is_empty() { "dropCap=false;dropCapMode=null;dropCapLines=null;dropCapGap=null".to_owned() } else { format!("dropCap=true;dropCapMode={kind};dropCapLines={};dropCapGap={gap}", lines.round()) };
                Ok(Box::new(move |app| app.act(crate::Act::ParagraphSetting, &value)))
            }),
        });
    }

    pub(super) fn ask_qr(&self) {
        self.ask_form(Form {
            title: "Mã QR".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![FormField { lines: 2, ..text_field("Nội dung hoặc đường dẫn", "") }, text_field("Kích thước, 80 đến 500 px", QR_SIDE), text_field("Màu, ví dụ #000000", QR_INK)],
            submit: Box::new(|app, fields| {
                let words = fields[0].value.trim().to_owned();
                let side = whole(&fields[1], QR_SIDES.1).filter(|side| *side >= QR_SIDES.0);
                let (Some(side), Some(ink)) = (side, channels(fields[2].value.trim())) else { return Err(app.text.t("Nhập kích thước 80 đến 500 và màu dạng #000000.")) };
                if words.is_empty() {
                    return Err(app.text.t("Hãy nhập nội dung."));
                }
                let Some(picture) = colored_qr(&words, ink) else { return Err(app.text.t("Nội dung quá dài để tạo mã QR.")) };
                Ok(Box::new(move |app| {
                    let attrs = Fields::from([("src", office_slide::data_url("image/png", &picture).into()), ("alt", app.text.fill("Mã QR: {0}", &[&words]).into()), ("width", (side.round() as i64).into())]);
                    app.change_doc(|document| document.insert_picture(attrs));
                }))
            }),
        });
    }

    pub(super) fn attach_to_doc(&self, name: &str, bytes: &[u8]) {
        if bytes.len() > FILE_LIMIT {
            return self.fail("Tệp lớn hơn 5 MB, không nhúng được.");
        }
        let kind = Some(file_kind(name)).filter(|kind| !kind.is_empty()).unwrap_or(UNKNOWN_KIND);
        self.put_atom(AtomKind::File, None, json!({"name": name, "size": bytes.len(), "mime": kind, "data": office_slide::data_url(kind, bytes)}));
    }

    pub(super) fn save_attached(&self, atom: &Atom) {
        match atom.file() {
            Some(bytes) => self.save_as(&plain_name(&atom.word("name")), bytes, "Đã lưu “{0}”."),
            None => self.fail("Không đọc được tệp đính kèm này."),
        }
    }

    pub(super) fn ask_synonyms(&self) {
        let known = self.with_writing(|writing| writing.document.known_word(|word| synonyms(word).is_some())).flatten();
        let Some((word, place)) = known else { return self.fail("Không có từ đồng nghĩa cho từ ở con trỏ.") };
        let words: Vec<String> = synonyms(&word).unwrap_or_default().into_iter().map(|other| like(&word, other)).collect();
        self.ask_form(Form {
            title: self.text.fill("Từ đồng nghĩa của “{0}”", &[&word]).into(),
            text: String::new(),
            agree: "Thay",
            fields: vec![choice_field("", words.iter().map(Into::into).collect())],
            submit: Box::new(move |_, fields| {
                let (chosen, place) = (words[at(&fields[0]).min(words.len() - 1)].clone(), place.clone());
                Ok(Box::new(move |app| {
                    app.change_doc(|document| {
                        document.select(place);
                        document.type_text(&chosen);
                    });
                }))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::tests::{submit, words, write, writing};
    use crate::doc::Writing;
    use crate::Act;

    #[test]
    fn synonyms_and_file_names_are_read_safely() {
        assert_eq!(synonyms("Chi phí").unwrap(), ["kinh phí", "phí tổn", "ngân sách", "giá thành"]);
        assert!(synonyms("xyz").is_none());
        assert_eq!(plain_name("../a:b\\c.pdf"), "_a_b_c.pdf");
        assert_eq!(channels("#0a1Bff"), Some([10, 27, 255]));
    }

    fn pictures(writing: &mut Writing) -> usize {
        writing.document.select_all();
        writing.document.copy().unwrap().json().unwrap().to_string().matches("data:image/").count()
    }

    #[test]
    fn codes_icons_and_drawings_become_pictures() {
        let (bench, _) = writing();
        bench.act(Act::DocForm, "qr");
        submit(&bench, &["https://example.com"]);
        bench.act(Act::DocForm, "icons-0");
        submit(&bench, &[]);
        bench.act(Act::DocForm, "hand-signature");
        submit(&bench, &["M 10 10 L 60 40 L 90 12"]);
        assert_eq!(bench.app.with_writing(pictures), Some(3));
    }

    #[test]
    fn a_signature_field_is_drawn_then_cleared() {
        let (bench, _) = writing();
        bench.act(Act::DocAdd, r#"esignField|{"kind":"signature","signer":"Bên A"}"#);
        let field = || bench.app.with_writing(|writing| writing.document.atoms(AtomKind::Sign).remove(0)).unwrap();
        bench.app.fill_sign_field(field().0, &field().1);
        submit(&bench, &["", "M 10 10 L 60 40"]);
        assert!(field().1.word("image").starts_with("data:image/png") && !field().1.word("signedAt").is_empty());
        bench.app.fill_sign_field(field().0, &field().1);
        submit(&bench, &["", ""]);
        assert_eq!((field().1.word("image"), field().1.word("signedAt")), (String::new(), String::new()));
    }

    #[test]
    fn files_properties_and_synonyms_reach_the_document() {
        let (bench, _) = writing();
        write(&bench, "Chi phí");
        bench.act(Act::DocForm, "synonyms");
        submit(&bench, &[]);
        assert_eq!(words(&bench).trim(), "Kinh phí");
        bench.app.attach_to_doc("ghi-chu.txt", b"xin chao");
        let file = bench.app.with_writing(|writing| writing.document.atoms(AtomKind::File).remove(0).1).unwrap();
        assert_eq!((file.word("name").as_str(), file.file().unwrap().as_slice()), ("ghi-chu.txt", &b"xin chao"[..]));
        bench.act(Act::DocForm, "properties");
        submit(&bench, &["Nguyễn Văn A"]);
        assert_eq!(bench.app.page_setting("properties")["author"], "Nguyễn Văn A");
    }
}
