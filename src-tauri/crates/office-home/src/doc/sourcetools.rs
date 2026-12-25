use super::refforms::{fresh_id, SOURCE_KINDS};
use crate::app::App;
use crate::desk::lists::decoded;
use crate::desk::menus::choice;
use crate::desk::{choice_field, text_field, Form};
use crate::{Act, FormField, PopupRow};
use office_doc::{read_sources, write_sources, AtomKind};
use serde_json::{json, Value};
use std::collections::BTreeSet;

const ENDINGS: [&str; 4] = ["bib", "bibtex", "ris", "txt"];
const EXPORTED_NAME: &str = "nguon-tham-khao.bib";
const WORDS: [(&str, &str); 6] = [("Tác giả", "authors"), ("Tiêu đề", "title"), ("Năm", "year"), ("Nhà xuất bản, tạp chí", "publisher"), ("Đường dẫn", "url"), ("Trang", "pages")];
const DEEDS: [&str; 2] = ["Lưu nguồn", "Xoá nguồn"];
const DELETES: i32 = 1;

fn word(source: &Value, key: &str) -> String {
    source[key].as_str().unwrap_or_default().to_owned()
}

fn title_key(source: &Value) -> String {
    word(source, "title").trim().to_lowercase()
}

fn filled(mut source: Value, fields: &[FormField]) -> Value {
    let kind = usize::try_from(fields[0].picked).ok().and_then(|at| SOURCE_KINDS.get(at)).map_or("other", |kind| kind.1);
    source["type"] = json!(kind);
    for ((_, key), field) in WORDS.iter().zip(&fields[1..]) {
        source[*key] = json!(field.value.trim());
    }
    source
}

impl App {
    pub(super) fn source_tool(&self, value: &str) {
        match value {
            "" => self.ask_source(None),
            "import" => self.pick_then("BibTeX, RIS", &ENDINGS, false, |app, files| files.into_iter().for_each(|(name, bytes)| app.add_sources(&name, &decoded(&bytes)))),
            "export" => self.export_sources(),
            id => self.ask_source(self.sources().into_iter().find(|source| source["id"] == id)),
        }
    }

    pub(super) fn known_source_rows(&self, most: usize) -> Vec<PopupRow> {
        let row = |source: &Value| choice(&format!("{} · {}", word(source, "title"), word(source, "year")), Act::DocSource, &word(source, "id"), false);
        self.sources().iter().take(most).map(row).collect()
    }

    fn put_sources(&self, sources: &[Value]) {
        self.change_doc(|document| document.set_page("sources", &json!(sources)));
    }

    fn ask_source(&self, known: Option<Value>) {
        let is_new = known.is_none();
        let source = known.unwrap_or_else(|| json!({ "id": fresh_id("src"), "type": "book", "year": chrono::Datelike::year(&chrono::Local::now()).to_string() }));
        let mut fields = vec![self.page_choice("Loại", &SOURCE_KINDS, &word(&source, "type"))];
        fields.extend(WORDS.iter().map(|(label, key)| text_field(label, &word(&source, key))));
        if !is_new {
            fields.push(choice_field("Việc cần làm", DEEDS.iter().map(|deed| self.text.t(deed).into()).collect()));
        }
        self.ask_form(Form {
            title: if is_new { "Thêm nguồn mới" } else { "Sửa nguồn" }.into(),
            text: String::new(),
            agree: if is_new { "Thêm và trích dẫn" } else { "Áp dụng" },
            fields,
            submit: Box::new(move |app, fields| {
                let source = filled(source.clone(), fields);
                let deletes = fields.get(WORDS.len() + 1).is_some_and(|deed| deed.picked == DELETES);
                if !deletes && (word(&source, "authors").is_empty() || word(&source, "title").is_empty()) {
                    return Err(app.text.t("Nhập tác giả và tiêu đề của nguồn."));
                }
                Ok(Box::new(move |app| match (is_new, deletes) {
                    (true, _) => app.cite_new_source(source),
                    (_, true) => app.put_sources(&app.sources().into_iter().filter(|known| known["id"] != source["id"]).collect::<Vec<_>>()),
                    _ => app.put_sources(&app.sources().into_iter().map(|known| if known["id"] == source["id"] { source.clone() } else { known }).collect::<Vec<_>>()),
                }))
            }),
        });
    }

    fn cite_new_source(&self, source: Value) {
        let id = source["id"].clone();
        let sources: Vec<Value> = self.sources().into_iter().chain(std::iter::once(source)).collect();
        self.change_doc(|document| {
            document.as_one(|document| {
                document.set_page("sources", &json!(sources));
                document.insert_atom(AtomKind::Citation, &json!({ "sourceId": id }));
            });
        });
    }

    fn add_sources(&self, name: &str, text: &str) {
        let found = read_sources(name, text);
        if found.is_empty() {
            return self.fail("Không tìm thấy nguồn nào trong tệp này");
        }
        let mut sources = self.sources();
        let mut known: BTreeSet<String> = sources.iter().map(title_key).collect();
        let (all, before, start) = (found.len(), sources.len(), fresh_id("src"));
        for (index, mut source) in found.into_iter().enumerate() {
            if known.insert(title_key(&source)) {
                source["id"] = json!(format!("{start}-{index}"));
                sources.push(source);
            }
        }
        let added = sources.len() - before;
        self.put_sources(&sources);
        self.tell(&self.text.fill("Đã thêm {0} nguồn. Bỏ qua {1} nguồn trùng tên.", &[&added.to_string(), &(all - added).to_string()]));
    }

    fn export_sources(&self) {
        let sources = self.sources();
        if sources.is_empty() {
            return self.fail("Tài liệu chưa có nguồn nào");
        }
        self.save_as(EXPORTED_NAME, write_sources(&sources).into_bytes(), "Đã xuất tệp {0}");
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{submit, writing};
    use crate::{Act, Popup};
    use slint::Model;

    #[test]
    fn sources_are_imported_once_edited_and_deleted() {
        let (bench, _) = writing();
        let file = "@book{a, title={Sách A}, author={B, C}, year=2020}\n@book{b, title={sách a}}\n@misc{c, title={Trang}, url={https://x.vn}}";
        bench.app.add_sources("a.bib", file);
        assert_eq!(bench.app.sources().len(), 2);
        bench.app.add_sources("a.bib", file);
        assert_eq!(bench.app.sources().len(), 2);
        bench.app.fill_popup(Popup::Sources);
        let row = bench.app.editor().get_rows().iter().find(|row| row.label.starts_with("Sách A")).unwrap();
        bench.act(row.act, &row.value);
        submit(&bench, &["", "B, C", "Sách B", "2021", "", "", ""]);
        assert_eq!(bench.app.sources()[0]["title"], "Sách B");
        assert_eq!(bench.app.sources()[0]["type"], "book");
        bench.act(row.act, &row.value);
        let fields = bench.app.editor().get_fields();
        let mut deed = fields.row_data(7).unwrap();
        deed.picked = 1;
        fields.set_row_data(7, deed);
        bench.app.editor().invoke_answer(true);
        assert_eq!(bench.app.sources().len(), 1);
        bench.act(Act::Undo, "");
        assert_eq!(bench.app.sources().len(), 2);
    }
}
