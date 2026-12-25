use super::page::{is_color, picked};
use super::refforms::fresh_id;
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::FormField;
use serde_json::{json, Map, Value};

type Look = Map<String, Value>;

const NEW: &str = "style-new";
const UPDATE: &str = "style-update";
const NEW_NAME: &str = "Kiểu mới";
const NAME_AT: usize = 7;
const INK: &str = "#1f2430";
const SIZES: std::ops::RangeInclusive<f64> = 6.0..=96.0;
const LINES: std::ops::RangeInclusive<f64> = 1.0..=3.0;
const ALIGNS: [(&str, &str); 5] = [("Theo đoạn", ""), ("Trái", "left"), ("Giữa", "center"), ("Phải", "right"), ("Đều", "justify")];
const SLANTS: [(&str, &str); 4] = [("Thường", ""), ("Đậm", "bold"), ("Nghiêng", "italic"), ("Đậm nghiêng", "bold italic")];
const LINED: [(&str, &str); 4] = [("Không", ""), ("Gạch chân", "underline"), ("In hoa", "caps"), ("Cả hai", "underline caps")];

fn put(look: &mut Look, key: &str, value: Option<Value>) {
    match value {
        Some(value) => look.insert(key.to_owned(), value),
        None => look.remove(key),
    };
}

fn number(text: &str) -> Result<Option<f64>, ()> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    text.parse().map(Some).map_err(drop)
}

fn sizes(size: &str, spaces: &str) -> Option<[Option<f64>; 4]> {
    let parts: Vec<&str> = spaces.split(',').collect();
    let [line, before, after] = parts[..] else { return None };
    let read = [number(&size.replace(',', ".")).ok()?, number(line).ok()?, number(before).ok()?, number(after).ok()?];
    let fits = read[0].is_none_or(|size| SIZES.contains(&size)) && read[1].is_none_or(|line| LINES.contains(&line)) && read[2..].iter().flatten().all(|space| *space >= 0.0);
    fits.then_some(read)
}

fn read_look(fields: &[FormField], mut look: Look) -> Result<Look, &'static str> {
    let Some(measures) = sizes(&fields[1].value, &fields[2].value) else {
        return Err("Cỡ chữ từ 6 đến 96, giãn dòng từ 1 đến 3, khoảng cách từ 0. Dùng dấu chấm cho số lẻ.");
    };
    let color = fields[3].value.trim();
    if !is_color(color) {
        return Err("Nhập màu dạng #475569.");
    }
    let font = fields[0].value.trim();
    put(&mut look, "font", (!font.is_empty()).then(|| json!(font)));
    for (key, value) in ["size", "line", "before", "after"].into_iter().zip(measures) {
        put(&mut look, key, value.map(|number| if number.fract() == 0.0 { json!(number as i64) } else { json!(number) }));
    }
    if color != INK || look.contains_key("color") {
        put(&mut look, "color", Some(json!(color)));
    }
    let align = picked(&fields[4], &ALIGNS);
    put(&mut look, "align", (!align.is_empty()).then(|| json!(align)));
    let marks = [picked(&fields[5], &SLANTS), picked(&fields[6], &LINED)].join(" ");
    for key in ["bold", "italic", "underline", "caps"] {
        put(&mut look, key, marks.split(' ').any(|mark| mark == key).then_some(Value::Bool(true)));
    }
    if let Some(field) = fields.get(NAME_AT) {
        look.insert("name".to_owned(), json!(Some(field.value.trim()).filter(|name| !name.is_empty()).unwrap_or(NEW_NAME)));
    }
    Ok(look)
}

fn marks(look: &Look, keys: [&str; 2]) -> String {
    keys.into_iter().filter(|key| look.get(*key) == Some(&json!(true))).collect::<Vec<_>>().join(" ")
}

impl App {
    pub(super) fn ask_style(&self, name: &str) {
        if name == UPDATE {
            return self.update_doc_style();
        }
        let (id, title, own) = self.style_now();
        let making = name == NEW;
        let look = self.with_writing(|writing| {
            if making {
                return writing.document.style_from_here(NEW_NAME);
            }
            writing.document.styles().get(&id).and_then(Value::as_object).cloned().unwrap_or_default()
        });
        let look = look.unwrap_or_default();
        let mut fields = self.look_fields(&look);
        if making || own {
            fields.push(text_field("Tên kiểu", if making { NEW_NAME } else { &title }));
        }
        self.ask_form(Form {
            title: if making { "Tạo kiểu mới".to_owned() } else { self.text.fill("Sửa kiểu: {0}", &[&title]) },
            text: "Sửa kiểu thì mọi đoạn đang dùng kiểu đó đổi theo.".into(),
            agree: "Lưu kiểu",
            fields,
            submit: Box::new(move |app, fields| {
                let look = read_look(fields, look.clone()).map_err(|fault| app.text.t(fault))?;
                let id = id.clone();
                Ok(Box::new(move |app| app.change_doc(|document| if making { document.add_style(&fresh_id("st"), look) } else { document.put_style(&id, look) })))
            }),
        });
    }

    fn look_fields(&self, look: &Look) -> Vec<FormField> {
        let word = |key: &str| look.get(key).and_then(Value::as_str).unwrap_or_default();
        let amount = |key: &str| look.get(key).and_then(Value::as_f64).map(|number| number.to_string()).unwrap_or_default();
        let color = Some(word("color")).filter(|color| !color.is_empty()).unwrap_or(INK);
        vec![
            text_field("Phông", word("font")),
            text_field("Cỡ (pt)", &amount("size")),
            text_field("Giãn dòng, trước đoạn, sau đoạn (pt)", &["line", "before", "after"].map(amount).join(", ")),
            text_field("Màu", color),
            self.page_choice("Căn lề", &ALIGNS, word("align")),
            self.page_choice("Kiểu chữ", &SLANTS, &marks(look, ["bold", "italic"])),
            self.page_choice("Gạch chân và in hoa", &LINED, &marks(look, ["underline", "caps"])),
        ]
    }

    fn update_doc_style(&self) {
        let name = self.style_now().1;
        self.change_doc(|document| drop(document.update_style()));
        self.tell(&self.text.fill("Đã cập nhật kiểu {0} theo đoạn đang chọn", &[&name]));
    }
}
