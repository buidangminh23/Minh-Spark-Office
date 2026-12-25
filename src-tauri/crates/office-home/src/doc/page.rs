use super::forms::{shown_cm, typed, PER_CM};
use super::pagemenus::{NUMBER_PLACES, WATERMARKS};
use crate::app::App;
use crate::desk::{choice_field, text_field, Form};
use crate::FormField;
use office_doc::BreakKind;
use serde_json::{json, Map, Value};

const TOGGLE: &str = "!";
const NUMBER_FORMATS: [(&str, &str); 5] = [("3", "plain"), ("Trang 3", "page"), ("Trang 3 / 12", "page-of"), ("– 3 –", "dash"), ("III", "roman")];
const BORDERS: [(&str, &str); 7] = [
    ("Không viền", "none"),
    ("Viền đơn", "single"),
    ("Viền đôi", "double"),
    ("Viền dày", "thick"),
    ("Nét đứt", "dashed"),
    ("Chấm", "dotted"),
    ("Đổ bóng", "shadow"),
];
const LAYOUTS: [(&str, &str); 2] = [("Chéo", "diagonal"), ("Ngang", "horizontal")];
pub(super) const YES_NO: [(&str, &str); 2] = [("Không", ""), ("Có", "1")];
const BORDER_INK: &str = "#334155";
const WATERMARK_INK: &str = "#475569";
const MOST_COLUMNS: f64 = 6.0;
const MOST_BORDER: f64 = 8.0;
const MOST_STEP: f64 = 100.0;
const MOST_START: f64 = 9999.0;
const COLUMN_GAP: f64 = 32.0;

type Choices = [(&'static str, &'static str)];

pub(super) fn settings(value: &str, now: impl Fn(&str) -> Value) -> Map<String, Value> {
    let parsed = |key: &str, text: &str| match text {
        TOGGLE => json!(now(key) != json!(true)),
        _ => serde_json::from_str(text).unwrap_or_else(|_| json!(text)),
    };
    value.split(';').filter_map(|pair| pair.split_once('=')).map(|(key, text)| (key.to_owned(), parsed(key, text))).collect()
}

pub(super) fn whole(field: &FormField, most: f64) -> Option<f64> {
    field.value.trim().replace(',', ".").parse::<f64>().ok().filter(|value| (1.0..=most).contains(value))
}

pub(super) fn picked(field: &FormField, choices: &Choices) -> &'static str {
    choices[usize::try_from(field.picked).unwrap_or_default().min(choices.len() - 1)].1
}

pub(super) fn is_color(text: &str) -> bool {
    text.strip_prefix('#').is_some_and(|digits| digits.len() == 6 && digits.chars().all(|digit| digit.is_ascii_hexdigit()))
}

fn zones(text: &str) -> [String; 3] {
    let mut parts = text.splitn(3, '\t');
    std::array::from_fn(|_| parts.next().unwrap_or_default().to_owned())
}

fn joined(fields: &[FormField]) -> String {
    let parts: Vec<String> = fields.iter().map(|field| field.value.replace('\t', " ")).collect();
    if parts[1].is_empty() && parts[2].is_empty() { parts[0].clone() } else { parts.join("\t") }
}

impl App {
    pub(super) fn page_setting(&self, key: &str) -> Value {
        self.with_writing(|writing| writing.document.page().json(key)).flatten().unwrap_or_default()
    }

    pub(super) fn page_text(&self, key: &str, plain: &str) -> String {
        self.page_setting(key).as_str().filter(|text| !text.is_empty()).unwrap_or(plain).to_owned()
    }

    pub(super) fn page_choice(&self, label: &str, choices: &Choices, now: &str) -> FormField {
        let labels = choices.iter().map(|(label, _)| self.text.t(label).into()).collect();
        let at = choices.iter().position(|(_, id)| *id == now).unwrap_or_default();
        FormField { picked: at as i32, ..choice_field(label, labels) }
    }

    pub(super) fn put_page(&self, page: Value) {
        let Value::Object(page) = page else { return };
        self.change_doc(|document| document.set_pages(&page));
    }

    pub(super) fn put_page_setting(&self, value: &str) {
        let page = settings(value, |key| self.page_setting(key));
        self.change_doc(|document| document.set_pages(&page));
    }

    pub(super) fn put_paragraph_setting(&self, value: &str) {
        self.change_doc(|document| {
            let wanted = settings(value, |key| document.paragraph_setting(key));
            document.set_paragraphs(&wanted);
        });
    }

    pub(super) fn put_break(&self, value: &str) {
        if let Some(kind) = BreakKind::parse(value) {
            self.change_doc(|document| document.insert_break(kind));
        }
    }

    pub(super) fn put_watermark(&self, text: &str) {
        self.put_page(json!({ "watermark": text, "watermarkOptions": null }));
    }

    pub(super) fn ask_page_form(&self, value: &str) {
        match value {
            "header" => self.ask_headers("Đầu và chân trang", ["header", "footer"], None),
            "header-first" => self.ask_headers("Đầu và chân trang của trang 1", ["headerFirst", "footerFirst"], Some("differentFirstPage")),
            "header-even" => self.ask_headers("Đầu và chân trang của trang chẵn", ["headerEven", "footerEven"], Some("differentOddEven")),
            "number" => self.ask_number(),
            "watermark" => self.ask_watermark(),
            "border" => self.ask_border(),
            "columns" => self.ask_columns(),
            _ => self.ask_line_numbers(),
        }
    }

    fn ask_headers(&self, title: &str, keys: [&'static str; 2], switch: Option<&'static str>) {
        let named = [("Đầu trang, trái", "Đầu trang, giữa", "Đầu trang, phải"), ("Chân trang, trái", "Chân trang, giữa", "Chân trang, phải")];
        let fields = keys.iter().zip(named).flat_map(|(key, (left, center, right))| {
            let now = zones(&self.page_text(key, ""));
            [left, center, right].into_iter().zip(now).map(|(label, text)| text_field(label, &text)).collect::<Vec<_>>()
        });
        self.ask_form(Form {
            title: title.into(),
            text: "Dùng được {page}, {pages}, {title}, {date} trong nội dung.".into(),
            agree: "Áp dụng",
            fields: fields.collect(),
            submit: Box::new(move |_, fields| {
                let mut page = json!({ keys[0]: joined(&fields[..3]), keys[1]: joined(&fields[3..]) });
                if let Some(switch) = switch {
                    page[switch] = json!(true);
                }
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }

    fn ask_number(&self) {
        let start = self.page_setting("pageNumberStart").as_f64().unwrap_or(1.0);
        self.ask_form(Form {
            title: "Định dạng số trang".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                self.page_choice("Vị trí", &NUMBER_PLACES, &self.page_text("pageNumberPosition", "bottom-right")),
                self.page_choice("Định dạng", &NUMBER_FORMATS, &self.page_text("pageNumberFormat", "page-of")),
                text_field("Bắt đầu từ", &start.to_string()),
            ],
            submit: Box::new(|app, fields| {
                let Some(start) = whole(&fields[2], MOST_START) else { return Err(app.text.t("Số trang bắt đầu phải từ 1 đến 9999.")) };
                let page = json!({ "pageNumbers": true, "pageNumberPosition": picked(&fields[0], &NUMBER_PLACES), "pageNumberFormat": picked(&fields[1], &NUMBER_FORMATS), "pageNumberStart": start.round() as u32 });
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }

    fn ask_watermark(&self) {
        let options = self.page_setting("watermarkOptions");
        let text = |key: &str, plain: &str| options[key].as_str().unwrap_or(plain).to_owned();
        self.ask_form(Form {
            title: "Hình mờ tuỳ chỉnh".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                text_field("Nội dung", &self.page_text("watermark", WATERMARKS[0])),
                text_field("Phông", &text("font", "Arial")),
                text_field("Cỡ chữ (px)", &options["size"].as_f64().unwrap_or(64.0).to_string()),
                text_field("Màu", &text("color", WATERMARK_INK)),
                text_field("Độ đậm (%)", &(options["opacity"].as_f64().unwrap_or(0.2) * 100.0).round().to_string()),
                self.page_choice("Bố cục", &LAYOUTS, &text("layout", "diagonal")),
            ],
            submit: Box::new(|app, fields| {
                let size = whole(&fields[2], 200.0).filter(|size| *size >= 16.0).ok_or_else(|| app.text.t("Cỡ chữ hình mờ phải từ 16 đến 200."))?;
                let opacity = whole(&fields[4], 80.0).filter(|share| *share >= 5.0).ok_or_else(|| app.text.t("Độ đậm phải từ 5 đến 80."))?;
                let color = fields[3].value.trim().to_owned();
                if !is_color(&color) {
                    return Err(app.text.t("Nhập màu dạng #475569."));
                }
                let options = json!({ "kind": "text", "color": color, "size": size, "layout": picked(&fields[5], &LAYOUTS), "opacity": opacity / 100.0, "font": fields[1].value.trim() });
                let page = json!({ "watermark": fields[0].value.trim(), "watermarkOptions": options });
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }

    fn ask_border(&self) {
        let width = self.page_setting("pageBorderWidth").as_f64().unwrap_or(2.0);
        self.ask_form(Form {
            title: "Viền trang".into(),
            text: "Viền áp dụng cho mọi trang của tài liệu.".into(),
            agree: "Áp dụng",
            fields: vec![self.page_choice("Kiểu", &BORDERS, &self.page_text("pageBorder", "single")), text_field("Màu", &self.page_text("pageBorderColor", BORDER_INK)), text_field("Độ dày (px)", &width.to_string())],
            submit: Box::new(|app, fields| {
                let color = fields[1].value.trim().to_owned();
                if !is_color(&color) {
                    return Err(app.text.t("Nhập màu dạng #475569."));
                }
                let Some(width) = whole(&fields[2], MOST_BORDER) else { return Err(app.text.t("Độ dày viền phải từ 1 đến 8.")) };
                let page = json!({ "pageBorder": picked(&fields[0], &BORDERS), "pageBorderColor": color, "pageBorderWidth": width });
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }

    fn ask_columns(&self) {
        let count = self.page_setting("columns").as_f64().unwrap_or(1.0);
        let gap = self.page_setting("columnGap").as_f64().unwrap_or(COLUMN_GAP);
        let lined = if self.page_setting("columnLine") == json!(false) { "" } else { "1" };
        self.ask_form(Form {
            title: "Cột".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Số cột", &count.to_string()), text_field("Khoảng cách giữa cột (cm)", &shown_cm(gap)), self.page_choice("Đường kẻ giữa các cột", &YES_NO, lined)],
            submit: Box::new(|app, fields| {
                let Some(count) = whole(&fields[0], MOST_COLUMNS) else { return Err(app.text.t("Số cột phải từ 1 đến 6.")) };
                let Some(gap) = typed(&fields[1].value) else { return Err(app.text.t("Khoảng cách phải là số từ 0 đến 15 cm.")) };
                let page = json!({ "columns": count.round() as u32, "columnGap": (gap * PER_CM).round(), "columnLine": picked(&fields[2], &YES_NO) == "1" });
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }

    fn ask_line_numbers(&self) {
        let step = self.page_setting("lineNumberStep").as_f64().unwrap_or(1.0);
        self.ask_form(Form {
            title: "Tuỳ chọn số dòng".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Hiện số cách nhau mỗi (dòng)", &step.to_string())],
            submit: Box::new(|app, fields| {
                let Some(step) = whole(&fields[0], MOST_STEP) else { return Err(app.text.t("Nhập số từ 1 đến 100.")) };
                let page = json!({ "lineNumbers": true, "lineNumberStep": step.round() as u32 });
                Ok(Box::new(move |app| app.put_page(page)))
            }),
        });
    }
}
