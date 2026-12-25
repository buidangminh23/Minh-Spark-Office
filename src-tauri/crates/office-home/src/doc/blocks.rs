use crate::desk::menus::choice;
use crate::desk::menus::Line::{Do, Rule, Title};
use super::page::picked;
use super::readytables::ready_table;
use super::refforms::fresh_id;
use crate::app::App;
use crate::desk::{choice_field, text_field, Form, Recovery};
use crate::{Act, FormField, PopupRow};
use serde_json::{json, Value};
use std::path::PathBuf;

const FILE: &str = "building-blocks.json";
const UNREADABLE: &str = "unreadable";
const GALLERIES: [(&str, &str); 4] = [("Văn bản tự động", "Văn bản tự động"), ("Khối dựng sẵn", "Khối dựng sẵn"), ("Điều khoản", "Điều khoản"), ("Ký tên", "Ký tên")];
const CHANGES: [(&str, &str); 2] = [("Đổi tên", "rename"), ("Xoá", "delete")];
const NAME_LENGTH: usize = 40;

fn word<'a>(block: &'a Value, key: &str) -> &'a str {
    block[key].as_str().unwrap_or_default()
}

impl App {
    fn blocks_file(&self) -> Option<PathBuf> {
        self.desk.recovery.borrow().beside(FILE)
    }

    fn read_blocks(&self) -> Vec<Value> {
        let Some(path) = self.blocks_file().filter(|path| path.exists()) else { return Vec::new() };
        let read = std::fs::read(&path).map_err(|error| error.to_string()).and_then(|bytes| serde_json::from_slice(&bytes).map_err(|error| error.to_string()));
        read.unwrap_or_else(|error| {
            eprintln!("building blocks: {error}");
            if let Err(error) = std::fs::rename(&path, path.with_extension(UNREADABLE)) {
                eprintln!("building blocks: {error}");
            }
            self.fail("Không đọc được các khối dựng sẵn đã lưu.");
            Vec::new()
        })
    }

    fn blocks(&self) -> Vec<Value> {
        if self.doc_screen.blocks.borrow().is_none() {
            let read = self.read_blocks();
            self.doc_screen.blocks.replace(Some(read));
        }
        self.doc_screen.blocks.borrow().clone().unwrap_or_default()
    }

    fn keep_blocks(&self, blocks: Vec<Value>) -> bool {
        if let Some(path) = self.blocks_file() {
            if let Err(error) = Recovery::keep(&path, Value::from(blocks.clone()).to_string().as_bytes()) {
                eprintln!("building blocks: {error}");
                self.fail("Không lưu được khối dựng sẵn.");
                return false;
            }
        }
        self.doc_screen.blocks.replace(Some(blocks));
        true
    }

    pub(super) fn part_act(&self, value: &str) {
        let (verb, rest) = value.split_once('-').unwrap_or((value, ""));
        match verb {
            "table" => ready_table(rest, &self.text).iter().for_each(|table| self.put_content(table)),
            "put" => self.blocks().iter().filter(|block| word(block, "id") == rest).for_each(|block| self.put_content(&block["json"])),
            "save" => self.ask_new_block(),
            _ => self.ask_blocks(),
        }
    }

    pub(super) fn part_rows(&self) -> Vec<PopupRow> {
        let blocks = self.blocks();
        let mut rows = Vec::new();
        for (gallery, _) in GALLERIES {
            let named: Vec<_> = blocks.iter().filter(|block| word(block, "gallery") == gallery).collect();
            if !named.is_empty() {
                rows.extend(self.doc_lines(&[Title(gallery)]));
                rows.extend(named.into_iter().map(|block| choice(word(block, "name"), Act::DocPart, &format!("put-{}", word(block, "id")), false)));
            }
        }
        if !rows.is_empty() {
            rows.extend(self.doc_lines(&[Rule]));
        }
        rows.extend(self.doc_lines(&[Do("Lưu phần đang chọn thành khối…", Act::DocPart, "save")]));
        if !blocks.is_empty() {
            rows.extend(self.doc_lines(&[Do("Đổi tên, xoá khối…", Act::DocPart, "manage")]));
        }
        rows.extend(self.doc_lines(&[Rule, Do("Thuộc tính tài liệu…", Act::DocForm, "properties")]));
        rows
    }

    fn ask_new_block(&self) {
        let clip = self.with_writing(|writing| writing.document.copy()).flatten();
        let Some((clip, content)) = clip.and_then(|clip| clip.json().map(|content| (clip, content))) else {
            return self.fail("Hãy chọn nội dung cần lưu trước.");
        };
        let name: String = clip.text().split_whitespace().collect::<Vec<_>>().join(" ").chars().take(NAME_LENGTH).collect();
        self.ask_form(Form {
            title: "Tạo khối dựng sẵn".into(),
            text: String::new(),
            agree: "Lưu",
            fields: vec![text_field("Tên", &name), self.page_choice("Bộ sưu tập", &GALLERIES, "")],
            submit: Box::new(move |app, fields| {
                let name = fields[0].value.trim().to_owned();
                if name.is_empty() {
                    return Err(app.text.t("Hãy nhập tên."));
                }
                let created = chrono::Local::now().timestamp_millis();
                let block = json!({"id": fresh_id("block"), "name": name, "gallery": picked(&fields[1], &GALLERIES), "description": "", "json": content, "createdAt": created});
                Ok(Box::new(move |app| {
                    if app.keep_blocks(std::iter::once(block).chain(app.blocks()).collect()) {
                        app.tell(&app.text.fill("Đã lưu khối “{0}”.", &[&name]));
                    }
                }))
            }),
        });
    }

    fn ask_blocks(&self) {
        let blocks = self.blocks();
        let Some(first) = blocks.first() else { return };
        let names = blocks.iter().map(|block| word(block, "name").into()).collect();
        self.ask_form(Form {
            title: "Khối dựng sẵn".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![choice_field("Khối", names), self.page_choice("Thao tác", &CHANGES, ""), text_field("Tên mới, khi đổi tên", word(first, "name"))],
            submit: Box::new(move |app, fields| {
                let (at, name) = (at(&fields[0]).min(blocks.len() - 1), fields[2].value.trim());
                let mut next = blocks.clone();
                if picked(&fields[1], &CHANGES) == "delete" {
                    next.remove(at);
                } else if name.is_empty() {
                    return Err(app.text.t("Hãy nhập tên."));
                } else {
                    next[at]["name"] = name.into();
                }
                Ok(Box::new(move |app| {
                    app.keep_blocks(next);
                }))
            }),
        });
    }
}

pub(super) fn at(field: &FormField) -> usize {
    usize::try_from(field.picked).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::doc::tests::{key, submit, words, write, writing};
    use slint::platform::Key;

    #[test]
    fn a_selection_is_saved_as_a_block_and_put_back() {
        let (bench, _) = writing();
        write(&bench, "Kính gửi quý khách");
        bench.act(Act::SelectAll, "");
        bench.act(Act::DocPart, "save");
        submit(&bench, &["Mở đầu"]);
        let saved = bench.app.part_rows().into_iter().find(|row| row.label == "Mở đầu").unwrap().value;
        assert!(key(&bench, Key::End, true, false));
        bench.act(Act::DocPart, &saved);
        assert_eq!(words(&bench).trim(), "Kính gửi quý kháchKính gửi quý khách");
        assert_eq!(bench.app.read_blocks().len(), usize::from(bench.app.blocks_file().is_some()));
    }

    #[test]
    fn a_ready_table_lands_in_the_document() {
        let (bench, _) = writing();
        bench.act(Act::DocPart, "table-quote");
        assert!(words(&bench).contains("Đơn giá"));
    }
}
