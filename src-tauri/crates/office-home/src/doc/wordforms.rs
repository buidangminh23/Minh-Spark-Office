use super::page::{is_color, picked, whole, YES_NO};
use super::refforms::fresh_id;
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::FormField;
use office_doc::{Autocorrect, Document};
use serde_json::{json, Map, Value};

pub(super) const FRAMES: [(&str, &str); 7] = [("Viền dưới", "bottom"), ("Viền trên", "top"), ("Viền trái", "left"), ("Viền phải", "right"), ("Viền trên và dưới", "top,bottom"), ("Viền hộp", "box"), ("Không viền", "")];
const STROKES: [(&str, &str); 4] = [("Nét liền", "solid"), ("Nét đôi", "double"), ("Nét đứt", "dashed"), ("Chấm", "dotted")];
const ORDERS: [(&str, &str); 2] = [("A → Z (tăng dần)", ""), ("Z → A (giảm dần)", "1")];
const HYPHENS: [(&str, &str); 3] = [("Không ngắt từ", "none"), ("Tự động", "auto"), ("Chỉ tại điểm ngắt đã đặt", "manual")];
const INK: &str = "#1f2430";
const FRAME_INK: &str = "#334155";
const MOST_FRAME: f64 = 6.0;
const BAD_COLOR: &str = "Nhập màu dạng #475569.";
const SWATCHES: [(&str, &[&str]); 3] = [("Tiêu đề, phụ đề", &["title", "subtitle"]), ("Đề mục 1, 2, 3, 4", &["h1", "h2", "h3", "h4"]), ("Trích dẫn", &["quote"])];

fn colors(text: &str, keys: &[&str]) -> Option<Vec<(String, Value)>> {
    let parts: Vec<&str> = text.split(',').map(str::trim).collect();
    (parts.len() == keys.len() && parts.iter().all(|part| is_color(part))).then(|| keys.iter().zip(parts).map(|(key, part)| ((*key).to_owned(), json!(part))).collect())
}

fn frame(fields: &[FormField]) -> Result<Map<String, Value>, &'static str> {
    let Some(width) = whole(&fields[2], MOST_FRAME) else { return Err("Độ dày viền phải từ 1 đến 6.") };
    let (ink, shade) = (fields[3].value.trim(), fields[4].value.trim());
    if !is_color(ink) || !(shade.is_empty() || is_color(shade)) {
        return Err(BAD_COLOR);
    }
    let sides = picked(&fields[0], &FRAMES);
    let line = [("borderSides", json!(sides)), ("borderStyle", json!(picked(&fields[1], &STROKES))), ("borderColor", json!(ink)), ("borderWidth", json!(width.round() as u32))];
    let shown = |on: bool, value: Value| if on { value } else { Value::Null };
    let line = line.into_iter().map(|(key, value)| (key.to_owned(), shown(!sides.is_empty(), value)));
    Ok(line.chain([("shading".to_owned(), shown(!shade.is_empty(), json!(shade)))]).collect())
}

fn with_word(rules: &mut Autocorrect, from: &str, to: &str) {
    rules.words.retain(|word| word.0 != from);
    if !to.is_empty() {
        rules.words.push((from.to_owned(), to.to_owned()));
    }
}

impl App {
    pub(super) fn ask_words_form(&self, name: &str) {
        match name {
            "sort" => self.ask_sort(),
            "frame" => self.ask_frame(),
            "hyphens" => self.ask_hyphens(),
            "colors" => self.ask_colors(),
            "fonts" => self.ask_fonts(),
            "autocorrect" => self.ask_autocorrect(),
            _ => self.ask_style(name),
        }
    }

    fn ask_sort(&self) {
        self.ask_form(Form {
            title: "Sắp xếp đoạn văn".into(),
            text: "Sắp xếp các đoạn/dòng đang chọn (hoặc các mục của danh sách chứa con trỏ).".into(),
            agree: "Sắp xếp",
            fields: vec![self.page_choice("Thứ tự", &ORDERS, "")],
            submit: Box::new(|_, fields| {
                let falling = picked(&fields[0], &ORDERS) == "1";
                Ok(Box::new(move |app| app.sort_doc(falling)))
            }),
        });
    }

    fn sort_doc(&self, falling: bool) {
        let mut sorted = 0;
        self.change_doc(|document| sorted = document.sort_blocks(falling));
        if sorted < 2 {
            return self.fail("Hãy chọn ít nhất 2 đoạn (hoặc đặt con trỏ trong danh sách) để sắp xếp");
        }
        self.tell(&self.text.fill("Đã sắp xếp {0} mục", &[&sorted.to_string()]));
    }

    fn ask_frame(&self) {
        let now = |key: &str, usual: &str| {
            let read = self.with_writing(|writing| writing.document.paragraph_setting(key)).unwrap_or_default();
            read.as_str().map(str::to_owned).or_else(|| read.as_f64().map(|number| number.to_string())).unwrap_or_else(|| usual.to_owned())
        };
        self.ask_form(Form {
            title: "Viền đoạn văn".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                self.page_choice("Viền", &FRAMES, &now("borderSides", "")),
                self.page_choice("Kiểu nét", &STROKES, &now("borderStyle", "solid")),
                text_field("Độ dày (px)", &now("borderWidth", "1")),
                text_field("Màu viền", &now("borderColor", FRAME_INK)),
                text_field("Màu nền (để trống là không tô)", &now("shading", "")),
            ],
            submit: Box::new(|app, fields| {
                let wanted = frame(fields).map_err(|fault| app.text.t(fault))?;
                Ok(Box::new(move |app| app.change_doc(|document| document.set_paragraphs(&wanted))))
            }),
        });
    }

    fn ask_hyphens(&self) {
        let now = self.with_writing(|writing| writing.document.hyphens()).unwrap_or_default();
        self.ask_form(Form {
            title: "Tuỳ chọn ngắt từ".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![self.page_choice("Chế độ", &HYPHENS, &now), self.page_choice("Xoá toàn bộ điểm ngắt đã đặt trong tài liệu", &YES_NO, "")],
            submit: Box::new(|_, fields| {
                let (mode, wipe) = (picked(&fields[0], &HYPHENS), picked(&fields[1], &YES_NO) == "1");
                Ok(Box::new(move |app| {
                    app.change_doc(|document| {
                        document.as_one(|document| {
                            document.set_hyphens(mode);
                            if wipe {
                                document.drop_soft_hyphens();
                            }
                        });
                    });
                }))
            }),
        });
    }

    fn ask_colors(&self) {
        let styles = self.with_writing(|writing| writing.document.styles()).unwrap_or_default();
        let shown = |keys: &[&str]| keys.iter().map(|key| styles.get(*key).and_then(|style| style["color"].as_str()).unwrap_or(INK)).collect::<Vec<_>>().join(", ");
        self.ask_form(Form {
            title: "Tuỳ chỉnh màu".into(),
            text: String::new(),
            agree: "Lưu và áp dụng",
            fields: SWATCHES.iter().map(|(label, keys)| text_field(label, &shown(keys))).collect(),
            submit: Box::new(|app, fields| {
                let mut palette = Map::new();
                for (field, (_, keys)) in fields.iter().zip(SWATCHES) {
                    palette.extend(colors(&field.value, keys).ok_or_else(|| app.text.t(BAD_COLOR))?);
                }
                Ok(Box::new(move |app| app.change_doc(|document| document.put_colors(&fresh_id("pal"), &palette))))
            }),
        });
    }

    fn ask_fonts(&self) {
        let (heading, body) = (self.with_writing(|writing| writing.document.styles()).and_then(|styles| Some(styles.get("h1")?["font"].as_str()?.to_owned())), self.page_text("fontFamily", "Arial"));
        self.ask_form(Form {
            title: "Tuỳ chỉnh phông".into(),
            text: String::new(),
            agree: "Lưu và áp dụng",
            fields: vec![text_field("Phông tiêu đề", heading.as_deref().unwrap_or(&body)), text_field("Phông nội dung", &body)],
            submit: Box::new(|app, fields| {
                let [heading, body] = [0, 1].map(|at: usize| fields[at].value.trim().to_owned());
                if heading.is_empty() || body.is_empty() {
                    return Err(app.text.t("Hãy nhập tên phông."));
                }
                Ok(Box::new(move |app| app.change_doc(|document| document.put_fonts(&fresh_id("fonts"), (&heading, &body)))))
            }),
        });
    }

    fn ask_autocorrect(&self) {
        let words = self.doc_screen.rules.borrow().words.iter().map(|(from, to)| format!("{from} → {to}")).collect::<Vec<_>>().join("; ");
        let on = if self.page_setting("autocorrect") == json!(false) { "" } else { "1" };
        self.ask_form(Form {
            title: "Tuỳ chọn tự sửa".into(),
            text: if words.is_empty() { "Chưa có cụm nào.".to_owned() } else { words },
            agree: "Áp dụng",
            fields: vec![self.page_choice("Bật tự sửa và tự viết hoa đầu câu", &YES_NO, on), text_field("Cụm gõ tắt", ""), text_field("Đổi thành (để trống để xoá cụm)", "")],
            submit: Box::new(move |app, fields| {
                let wanted = picked(&fields[0], &YES_NO);
                let (from, to) = (fields[1].value.trim().to_owned(), fields[2].value.trim().to_owned());
                if from.contains(char::is_whitespace) {
                    return Err(app.text.t("Cụm gõ tắt không có dấu cách."));
                }
                Ok(Box::new(move |app| {
                    if !from.is_empty() {
                        with_word(&mut app.doc_screen.rules.borrow_mut(), &from, &to);
                    }
                    if wanted != on {
                        app.change_doc(|document: &mut Document| document.set_page("autocorrect", &json!(wanted == "1")));
                    }
                }))
            }),
        });
    }
}
