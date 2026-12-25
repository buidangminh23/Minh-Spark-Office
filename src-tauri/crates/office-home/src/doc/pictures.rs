use super::act::IMAGE_ENDINGS;
use super::drawing::{shape_source, shapes};
use super::figureforms::Figure;
use super::page::{is_color, picked, whole};
use super::wordart::{word_art_source, BENDS, USUAL_SIZE};
use crate::app::App;
use crate::desk::{text_field, Form};
use crate::Act;
use office_doc::{Document, Fields, Kind, Unit};
use office_paint::{Fonts, TextOptions, TextStyle};
use serde_json::{json, Map, Value};

const FILL: &str = "#dbe6fb";
const STROKE: &str = "#2b579a";
const INK: &str = "#1f2430";
const FULL_WIDTH: &str = "100%";
const ART_FONT: &str = "Arial";
const SMALLEST_ART: f64 = 12.0;
const LARGEST_ART: f64 = 200.0;
const LONGEST_ART: usize = 120;
const LEAST_WIDTH: f64 = 5.0;
const LEAST_BOX: f64 = 15.0;
const WHOLE: f64 = 100.0;
const TURN: f64 = 360.0;
const MOST_SHIFT: i64 = 5000;
const BOX_PLACES: [(&str, &str); 4] = [("Rộng hết dòng", "full"), ("Giữa trang", "center"), ("Trái, chữ bao quanh", "left"), ("Phải, chữ bao quanh", "right")];

fn text_box(name: &str) -> Value {
    let (attrs, words, marks) = match name {
        "half" => (json!({"align": "center", "fill": "#ffffff", "stroke": "#94a3b8", "boxWidth": "60"}), "Nhập nội dung hộp chữ.", json!([])),
        "quote" => (json!({"align": "center", "fill": "#f1f5f9", "stroke": "#cbd5e1", "boxWidth": "80"}), "“Nhập câu trích dẫn cần làm nổi bật.”", json!([{"type": "italic"}, {"type": "textStyle", "attrs": {"fontSize": "15pt", "color": "#2b579a"}}])),
        "side-left" => (json!({"align": "left", "fill": "#eef2fb", "stroke": "#5b8def", "boxWidth": "35"}), "Nội dung thanh bên.", json!([])),
        "side-right" => (json!({"align": "right", "fill": "#eef2fb", "stroke": "#5b8def", "boxWidth": "35"}), "Nội dung thanh bên.", json!([])),
        "note" => (json!({"align": "full", "fill": "#fef9c3", "stroke": "#eab308"}), "Ghi chú quan trọng.", json!([])),
        "dark" => (json!({"align": "full", "fill": "#1f3864", "stroke": "#1f3864"}), "Nội dung nổi bật.", json!([{"type": "textStyle", "attrs": {"color": "#ffffff"}}])),
        _ => (json!({"align": "full", "fill": "#ffffff", "stroke": "#94a3b8"}), "Nhập nội dung hộp chữ.", json!([])),
    };
    json!([{"type": "textBox", "attrs": attrs, "content": [{"type": "paragraph", "content": [{"type": "text", "marks": marks, "text": words}]}]}])
}

fn placed(key: &str, value: &str, align: &str) -> Value {
    let still = |wrap: Value, align: &str| json!({"wrap": wrap, "position": null, "align": align, "offsetX": 0, "offsetY": 0});
    match (key, value) {
        ("align", side) => still(Value::Null, side),
        (_, "inline") => json!({"wrap": null, "position": null, "align": "inline", "offsetX": 0, "offsetY": 0, "zIndex": 0}),
        (_, "topBottom") => still("topBottom".into(), if matches!(align, "left" | "right") { align } else { "center" }),
        (_, wrap) => still(wrap.into(), if align == "right" { align } else { "left" }),
    }
}

fn art_width(fonts: &mut Fonts, spec: &Value) -> f32 {
    let size = spec["size"].as_f64().map_or(USUAL_SIZE, |size| size as f32);
    let style = TextStyle { family: spec["font"].as_str().unwrap_or(ART_FONT).to_owned(), size, bold: true, ..TextStyle::default() };
    fonts.layout(spec["text"].as_str().unwrap_or_default(), &style, &[], TextOptions::default(), 1.0).width()
}

impl App {
    pub(super) fn doc_picture_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::DocPicture => self.change_doc_picture(value),
            Act::DocBox => self.change_text_box(value),
            _ => return false,
        }
        true
    }

    pub(super) fn doc_picture_attr(&self, key: &str) -> Option<Value> {
        self.with_writing(|writing| writing.document.picked_picture()?.attrs.json(key)).flatten()
    }

    pub(super) fn patch_doc_picture(&self, changes: Value) {
        if let Value::Object(changes) = changes {
            self.change_doc(|document| document.change_picture(&changes));
        }
    }

    fn change_doc_picture(&self, value: &str) {
        if self.change_figure(value) {
            return;
        }
        let (key, wanted) = value.split_once('=').unwrap_or((value, ""));
        match key {
            "shape" => return self.ask_doc_shape(json!({"kind": "shape", "id": wanted, "fill": FILL, "stroke": STROKE, "text": ""}), false),
            "pick" => return self.pick_doc_picture(wanted),
            "group" => return self.group_doc_pictures(),
            "art" => return self.ask_doc_word_art(json!({"kind": "wordart", "text": self.words_for_art(), "preset": wanted, "font": ART_FONT, "size": USUAL_SIZE, "transform": "none"}), false),
            _ => {}
        }
        if self.with_writing(|writing| writing.document.picked_picture().is_some()) != Some(true) {
            return self.fail("Bấm chọn một ảnh trước.");
        }
        if self.doc_picture_tool(key, wanted) {
            return;
        }
        match key {
            "wrap" | "align" => {
                let align = self.doc_picture_attr("align").and_then(|align| align.as_str().map(str::to_owned)).unwrap_or_default();
                self.patch_doc_picture(placed(key, wanted, &align));
            }
            "frame" => self.patch_doc_picture(json!({"frame": if wanted.is_empty() { Value::Null } else { wanted.into() }})),
            "width" => self.patch_doc_picture(json!({"width": wanted, "height": null})),
            "turn" => {
                let now = self.doc_picture_attr("rotate").and_then(|turn| turn.as_f64()).unwrap_or(0.0);
                self.patch_doc_picture(json!({"rotate": (now + wanted.parse::<f64>().unwrap_or(0.0)).rem_euclid(TURN)}));
            }
            "flip" => {
                let now = self.doc_picture_attr(wanted) == Some(Value::Bool(true));
                self.patch_doc_picture(Value::Object(Map::from_iter([(wanted.to_owned(), (!now).into())])));
            }
            "size" => self.ask_doc_picture_size(),
            "format" => self.ask_doc_picture_format(),
            "replace" => self.replace_doc_picture(),
            "edit" => self.ask_doc_retouch(),
            "reset" => self.reset_doc_picture(),
            _ => self.change_doc(|document| document.backspace(Unit::Letter)),
        }
    }

    fn words_for_art(&self) -> String {
        let words = self.with_writing(|writing| writing.document.selected_text()).unwrap_or_default();
        let words: String = words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(LONGEST_ART).collect();
        if words.is_empty() { self.text.t("Chữ nghệ thuật") } else { words }
    }

    pub(super) fn put_doc_drawing(&self, (source, alt): (String, &str), spec: &Value, again: bool) {
        let attrs = [("src", source.into()), ("alt", alt.into()), ("meta", Value::from(spec.to_string()))];
        if again {
            let changes = attrs.map(|(key, value)| (key.to_owned(), value));
            return self.change_doc(|document| document.change_picture(&Map::from_iter(changes)));
        }
        let mut attrs = Fields::from(attrs);
        if spec["kind"].as_str().and_then(Figure::of).is_some() {
            attrs.set("width", &FULL_WIDTH.into());
        }
        self.change_doc(|document| {
            document.insert_picture(attrs);
            document.pick_picture_before();
        });
    }

    pub(super) fn doc_drawing_spec(&self) -> Option<Value> {
        let meta = self.doc_picture_attr("meta").and_then(|meta| serde_json::from_str::<Value>(meta.as_str()?).ok());
        meta.filter(Value::is_object)
    }

    pub(super) fn edit_doc_drawing(&self) -> bool {
        let Some(spec) = self.doc_drawing_spec() else { return false };
        match spec["kind"].as_str() {
            Some(name) if Figure::of(name).is_some_and(|figure| figure.is_known(&spec)) => self.ask_figure(spec, true),
            Some("shape") => self.ask_doc_shape(spec, true),
            Some("wordart") => self.ask_doc_word_art(spec, true),
            _ => return false,
        }
        true
    }

    fn ask_doc_shape(&self, spec: Value, again: bool) {
        let word = |key: &str, usual: &str| spec[key].as_str().unwrap_or(usual).to_owned();
        let title = if again { "Sửa hình" } else { "Chèn hình" };
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                text_field("Chữ trong hình (tuỳ chọn, dấu | để xuống hàng)", &word("text", "").replace('\n', " | ")),
                text_field("Màu tô, ví dụ #dbe6fb", &word("fill", FILL)),
                text_field("Màu viền, ví dụ #2b579a", &word("stroke", STROKE)),
                text_field("Màu chữ, ví dụ #1f2430", &word("textColor", INK)),
            ],
            submit: Box::new(move |app, fields| {
                let colors: Vec<&str> = fields[1..].iter().map(|field| field.value.trim()).collect();
                if !colors.iter().all(|color| is_color(color)) {
                    return Err(app.text.t("Nhập màu dạng #475569."));
                }
                let text = fields[0].value.split('|').map(str::trim).collect::<Vec<_>>().join("\n");
                let mut spec = spec.clone();
                for (key, value) in ["fill", "stroke", "textColor", "text"].into_iter().zip(colors.into_iter().chain([text.as_str()])) {
                    spec[key] = value.into();
                }
                let label = shapes().find(|shape| spec["id"] == shape.id).map(|shape| shape.label).unwrap_or_default();
                let Some(source) = shape_source(&spec) else { return Err(app.text.t("Hình này chưa vẽ được.")) };
                Ok(Box::new(move |app| app.put_doc_drawing((source, if text.is_empty() { label } else { &text }), &spec, again)))
            }),
        });
    }

    fn ask_doc_word_art(&self, spec: Value, again: bool) {
        let bend = self.page_choice("Kiểu cong", &BENDS, spec["transform"].as_str().unwrap_or_default());
        let word = |key: &str| spec[key].as_str().unwrap_or_default().to_owned();
        let size = spec["size"].as_f64().unwrap_or(f64::from(USUAL_SIZE));
        self.ask_form(Form {
            title: "Chữ nghệ thuật".into(),
            text: String::new(),
            agree: if again { "Áp dụng" } else { "Chèn" },
            fields: vec![text_field("Nội dung", &word("text")), text_field("Phông chữ", &word("font")), text_field("Cỡ chữ", &size.to_string()), bend],
            submit: Box::new(move |app, fields| {
                let text = fields[0].value.trim().to_owned();
                if text.is_empty() || text.chars().count() > LONGEST_ART {
                    return Err(app.text.t("Nhập nội dung, tối đa 120 ký tự."));
                }
                let Some(size) = whole(&fields[2], LARGEST_ART).filter(|size| *size >= SMALLEST_ART) else { return Err(app.text.t("Cỡ chữ phải từ 12 đến 200.")) };
                let mut spec = spec.clone();
                (spec["text"], spec["size"], spec["transform"]) = (text.as_str().into(), json!(size), picked(&fields[3], &BENDS).into());
                spec["font"] = Some(fields[1].value.trim()).filter(|font| !font.is_empty()).unwrap_or(ART_FONT).into();
                Ok(Box::new(move |app| {
                    let width = app.with_page(|_, fonts| art_width(fonts, &spec)).unwrap_or_default();
                    app.put_doc_drawing((word_art_source(&spec, width), &text), &spec, again);
                }))
            }),
        });
    }

    fn shown_width(&self) -> String {
        let width = self.doc_picture_attr("width").and_then(|width| width.as_str().map(str::to_owned));
        width.and_then(|width| width.strip_suffix('%').map(str::to_owned)).unwrap_or_default()
    }

    fn ask_doc_picture_size(&self) {
        self.ask_form(Form {
            title: "Kích thước ảnh".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Chiều rộng (% khổ trang)", &self.shown_width())],
            submit: Box::new(|app, fields| {
                let Some(width) = whole(&fields[0], WHOLE).filter(|width| *width >= LEAST_WIDTH) else { return Err(app.text.t("Chiều rộng phải từ 5 đến 100.")) };
                Ok(Box::new(move |app| app.patch_doc_picture(json!({"width": format!("{width}%"), "height": null}))))
            }),
        });
    }

    fn ask_doc_picture_format(&self) {
        let alt = self.doc_picture_attr("alt").and_then(|alt| alt.as_str().map(str::to_owned)).unwrap_or_default();
        self.ask_form(Form {
            title: "Định dạng ảnh".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Chiều rộng (% khổ trang)", &self.shown_width()), text_field("Mô tả ảnh (alt text)", &alt)],
            submit: Box::new(|app, fields| {
                let mut changes = json!({"alt": fields[1].value.trim()});
                if !fields[0].value.trim().is_empty() {
                    let Some(width) = whole(&fields[0], WHOLE).filter(|width| *width >= LEAST_WIDTH) else { return Err(app.text.t("Chiều rộng phải từ 5 đến 100.")) };
                    (changes["width"], changes["height"]) = (format!("{width}%").into(), Value::Null);
                }
                Ok(Box::new(move |app| app.patch_doc_picture(changes)))
            }),
        });
    }

    fn replace_doc_picture(&self) {
        self.pick_then("PNG, JPG, WebP", &IMAGE_ENDINGS, false, |app, files| {
            let Some((name, bytes)) = files.into_iter().next() else { return };
            if let Some(source) = app.doc_picture_source(&name, &bytes) {
                app.patch_doc_picture(json!({"src": source, "alt": name, "meta": null, "height": null}));
            }
        });
    }

    pub(super) fn in_text_box(&self) -> bool {
        self.with_writing(|writing| writing.document.holder_of(Kind::TextBox).is_some()) == Some(true)
    }

    fn change_text_box(&self, value: &str) {
        if let Some(count) = value.strip_prefix("columns-").and_then(|count| count.parse().ok()) {
            return self.change_doc(|document| document.split_into_columns(count));
        }
        match value {
            "format" if self.in_word_shape() => self.ask_shape_place(),
            "format" => self.ask_text_box(),
            "remove" => self.change_doc(|document: &mut Document| document.remove_shape()),
            _ => self.put_content(&text_box(value)),
        }
    }

    fn in_word_shape(&self) -> bool {
        self.with_writing(|writing| writing.document.shape_holder().is_some()) == Some(true)
    }

    fn ask_shape_place(&self) {
        let Some((x, y)) = self.with_writing(|writing| writing.document.shape_place()).flatten() else {
            return self.fail("Hình này nằm trong dòng chữ nên không dời được.");
        };
        self.ask_form(Form {
            title: "Vị trí hình".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Lệch ngang (px)", &x.to_string()), text_field("Lệch dọc (px)", &y.to_string())],
            submit: Box::new(|app, fields| {
                let shift = |index: usize| fields[index].value.trim().parse::<i64>().ok().filter(|shift| shift.abs() <= MOST_SHIFT);
                let (Some(x), Some(y)) = (shift(0), shift(1)) else { return Err(app.text.t("Nhập số nguyên từ -5000 đến 5000.")) };
                Ok(Box::new(move |app| app.change_doc(|document| document.move_shape((x, y)))))
            }),
        });
    }

    fn ask_text_box(&self) {
        let word = |key: &str, usual: &str| {
            let value = self.with_writing(|writing| writing.document.holder_attr(Kind::TextBox, key)).flatten();
            value.map(|value| value.as_str().map_or_else(|| value.to_string(), str::to_owned)).unwrap_or_else(|| usual.to_owned())
        };
        self.ask_form(Form {
            title: "Định dạng hộp chữ".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                self.page_choice("Vị trí", &BOX_PLACES, &word("align", "full")),
                text_field("Chiều rộng (%)", &word("boxWidth", "50")),
                text_field("Màu nền, ví dụ #ffffff", &word("fill", "#ffffff")),
                text_field("Màu viền, ví dụ #94a3b8", &word("stroke", "#94a3b8")),
            ],
            submit: Box::new(|app, fields| {
                let Some(width) = whole(&fields[1], WHOLE).filter(|width| *width >= LEAST_BOX) else { return Err(app.text.t("Chiều rộng phải từ 15 đến 100.")) };
                let (fill, stroke) = (fields[2].value.trim().to_owned(), fields[3].value.trim().to_owned());
                if !is_color(&fill) || !is_color(&stroke) {
                    return Err(app.text.t("Nhập màu dạng #475569."));
                }
                let attrs = [("align", picked(&fields[0], &BOX_PLACES).into()), ("boxWidth", width.to_string().into()), ("fill", fill.into()), ("stroke", stroke.into())];
                Ok(Box::new(move |app| app.change_doc(|document| document.change_holder(Kind::TextBox, &attrs))))
            }),
        });
    }
}
