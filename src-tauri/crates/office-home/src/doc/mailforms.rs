use super::{Writing, FACTS};
use crate::app::App;
use crate::desk::{choice_field, text_field, Form, Paper, EDIT_FAILED};
use crate::FormField;
use serde_json::{json, Value};

const PER_MM: f64 = 96.0 / 25.4;
const HUNDREDTHS: f64 = 100.0;
const LEAST_EDGE: f64 = 4.0;
const ENVELOPE_EDGE: u8 = 48;
const RECEIVER_INDENT: u8 = 7;
const RECEIVER_GAP: u8 = 54;
const CELL_PADDING: i64 = 6;
const LINE_SPLIT: char = ';';
const ENVELOPES: [(&str, &str); 6] = [("DL", "DL · 110 × 220 mm"), ("C5", "C5 · 162 × 229 mm"), ("C6", "C6 · 114 × 162 mm"), ("C4", "C4 · 229 × 324 mm"), ("Env10", "#10 · 4,13 × 9,5 in"), ("Monarch", "Monarch · 3,88 × 7,5 in")];
const LABELS: [Label; 7] = [
    Label { name: "Avery L7160 · 21 nhãn 63,5 × 38,1 mm", grid: (3, 7), size: (63.5, 38.1), start: (7.2, 15.1), gap: 2.5 },
    Label { name: "Avery L7163 · 14 nhãn 99,1 × 38,1 mm", grid: (2, 7), size: (99.1, 38.1), start: (4.7, 15.1), gap: 2.5 },
    Label { name: "Avery L7173 · 10 nhãn 99,1 × 57 mm", grid: (2, 5), size: (99.1, 57.0), start: (4.7, 6.0), gap: 2.5 },
    Label { name: "Avery L7651 · 65 nhãn 38,1 × 21,2 mm", grid: (5, 13), size: (38.1, 21.2), start: (4.7, 10.7), gap: 2.5 },
    Label { name: "Giấy A4 · 24 nhãn 70 × 37 mm", grid: (3, 8), size: (70.0, 37.0), start: (0.0, 0.5), gap: 0.0 },
    Label { name: "Giấy A4 · 8 nhãn 105 × 74 mm", grid: (2, 4), size: (105.0, 74.0), start: (0.0, 0.5), gap: 0.0 },
    Label { name: "Giấy A4 · 2 nhãn 210 × 148 mm", grid: (1, 2), size: (210.0, 148.5), start: (0.0, 0.0), gap: 0.0 },
];

struct Label {
    name: &'static str,
    grid: (usize, usize),
    size: (f64, f64),
    start: (f64, f64),
    gap: f64,
}

fn pixels(millimetres: f64) -> i64 {
    (millimetres * PER_MM).round() as i64
}

fn exact_pixels(millimetres: f64) -> f64 {
    (millimetres * PER_MM * HUNDREDTHS).round() / HUNDREDTHS
}

fn chosen(field: &FormField) -> usize {
    usize::try_from(field.picked).unwrap_or_default()
}

fn lines(words: &str) -> Vec<&str> {
    words.split(LINE_SPLIT).map(str::trim).filter(|line| !line.is_empty()).collect()
}

fn paragraph(words: &str, mut attrs: Value, small: bool) -> Value {
    attrs["spaceAfter"] = 0.into();
    let marks = if small { json!([{ "type": "textStyle", "attrs": { "fontSize": "10pt" } }]) } else { json!([]) };
    let content = if words.is_empty() { json!([]) } else { json!([{ "type": "text", "text": words, "marks": marks }]) };
    json!({ "type": "paragraph", "attrs": attrs, "content": content })
}

fn file(content: Vec<Value>, page: &Value) -> Vec<u8> {
    json!({ "kind": "doc", "json": { "type": "doc", "content": content }, "page": page }).to_string().into_bytes()
}

fn envelope(from: &str, to: &str, size: &str) -> Vec<u8> {
    let sender = lines(from);
    let mut content: Vec<Value> = if sender.is_empty() { vec![paragraph("", json!({}), false)] } else { sender.iter().map(|line| paragraph(line, json!({}), true)).collect() };
    content.push(paragraph("", json!({ "spaceBefore": RECEIVER_GAP }), false));
    content.extend(lines(to).iter().map(|line| paragraph(line, json!({ "indent": RECEIVER_INDENT }), false)));
    let edge = ENVELOPE_EDGE;
    file(content, &json!({ "size": size, "orientation": "landscape", "margins": { "top": edge, "right": edge, "bottom": edge, "left": edge }, "header": "", "footer": "", "pageNumbers": false }))
}

fn labels(words: &str, label: &Label) -> Vec<u8> {
    let inside: Vec<Value> = lines(words).iter().map(|line| paragraph(line, json!({}), false)).collect();
    let padding = CELL_PADDING.max(pixels(LEAST_EDGE - label.start.0.min(label.start.1)));
    let cell = json!({ "type": "tableCell", "attrs": { "colwidth": [pixels(label.size.0 + label.gap)], "vAlign": "middle" }, "content": inside });
    let row = json!({ "type": "tableRow", "attrs": { "rowHeight": exact_pixels(label.size.1), "rowHeightRule": "exact" }, "content": vec![cell; label.grid.0] });
    let table = json!({ "type": "table", "attrs": { "flush": true, "tableStyle": "plain", "cellPadding": padding, "layout": "fixed" }, "content": vec![row; label.grid.1] });
    let (left, top) = (pixels(label.start.0), pixels(label.start.1));
    file(vec![table], &json!({ "size": "A4", "orientation": "portrait", "margins": { "top": top, "right": 0, "bottom": 0, "left": left }, "header": "", "footer": "", "pageNumbers": false }))
}

impl App {
    fn picked_lines(&self) -> String {
        let words = self.with_writing(|writing| writing.document.selected_text()).unwrap_or_default();
        words.lines().map(str::trim).filter(|line| !line.is_empty()).collect::<Vec<_>>().join("; ")
    }

    pub(super) fn ask_mail(&self, value: &str) {
        if value == "labels" { self.ask_labels() } else { self.ask_envelope() }
    }

    fn open_made(&self, name: &str, content: &[u8]) {
        match Writing::open(content) {
            Ok(Some(writing)) => self.add_document(format!("{}{}", self.text.t(name), FACTS.ending), Paper::Doc(Box::new(writing))),
            Ok(None) | Err(_) => self.fail(EDIT_FAILED),
        }
    }

    fn ask_envelope(&self) {
        self.ask_form(Form {
            title: "Phong bì".into(),
            text: "Ngăn các dòng địa chỉ bằng dấu chấm phẩy.".into(),
            agree: "Tạo phong bì",
            fields: vec![text_field("Địa chỉ người nhận", &self.picked_lines()), text_field("Địa chỉ người gửi", ""), choice_field("Cỡ phong bì", ENVELOPES.iter().map(|size| size.1.into()).collect())],
            submit: Box::new(|app, fields| {
                if lines(&fields[0].value).is_empty() {
                    return Err(app.text.t("Nhập địa chỉ người nhận."));
                }
                let content = envelope(&fields[1].value, &fields[0].value, ENVELOPES[chosen(&fields[2]).min(ENVELOPES.len() - 1)].0);
                Ok(Box::new(move |app| app.open_made("Phong bì", &content)))
            }),
        });
    }

    fn ask_labels(&self) {
        self.ask_form(Form {
            title: "Nhãn".into(),
            text: "Ngăn các dòng trên nhãn bằng dấu chấm phẩy.".into(),
            agree: "Tạo trang nhãn",
            fields: vec![text_field("Nội dung nhãn", &self.picked_lines()), choice_field("Loại nhãn", LABELS.iter().map(|label| label.name.into()).collect())],
            submit: Box::new(|app, fields| {
                if lines(&fields[0].value).is_empty() {
                    return Err(app.text.t("Nhập nội dung nhãn."));
                }
                let content = labels(&fields[0].value, &LABELS[chosen(&fields[1]).min(LABELS.len() - 1)]);
                Ok(Box::new(move |app| app.open_made("Nhãn", &content)))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_envelope_and_label_sheet_opens_here_on_the_right_number_of_pages() {
        let mut fonts = office_paint::Fonts::new();
        let mut pages = |content: &[u8]| {
            let writing = Writing::open(content).unwrap().unwrap();
            office_doc::View::new(&writing.document, &mut fonts, "").page_count()
        };
        for (size, _) in ENVELOPES {
            assert_eq!(pages(&envelope("Công ty A; Hà Nội", "Ông Nguyễn Văn A; Số 1 Tràng Tiền", size)), 1, "{size}");
        }
        for label in &LABELS {
            assert_eq!(pages(&labels("Nguyễn Văn A; Hà Nội", label)), 1, "{}", label.name);
        }
    }
}
