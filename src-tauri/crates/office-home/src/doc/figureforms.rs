use super::figures::{chart_source, diagram_label, diagram_source, Catalog, Data, Kind};
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::menus::Line::{Do, Rule, Title};
use crate::desk::{text_field, Form};
use crate::{Act, FormField, Popup, PopupRow};
use serde_json::{json, Value};

const LONGEST: usize = 20_000;
const ROWS: i32 = 9;
const FLAGS: [(&str, &str, bool); 3] = [("Chú giải", "legend", true), ("Nhãn số liệu", "labels", false), ("Đường lưới", "grid", true)];

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Figure {
    Chart,
    Diagram,
}

impl Figure {
    pub fn of(name: &str) -> Option<Self> {
        match name {
            "chart" => Some(Self::Chart),
            "smartart" => Some(Self::Diagram),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        if self == Self::Chart { "chart" } else { "smartart" }
    }

    fn catalog(self) -> Catalog {
        if self == Self::Chart { Catalog::charts() } else { Catalog::diagrams() }
    }

    fn keys(self) -> (&'static str, &'static str) {
        if self == Self::Chart { ("chartKind", "raw") } else { ("layout", "text") }
    }

    fn fresh(self, kind: &Kind) -> Value {
        match self {
            Self::Chart => json!({"kind": "chart", "title": kind.title, "raw": kind.raw, "palette": "office", "legend": true, "labels": false, "grid": true, "chartKind": kind.id}),
            Self::Diagram => json!({"kind": "smartart", "layout": kind.id, "text": kind.raw, "palette": "blue"}),
        }
    }

    pub fn is_known(self, spec: &Value) -> bool {
        self.catalog().kind(spec[self.keys().0].as_str().unwrap_or_default()).is_some()
    }

    fn with_kind(self, mut spec: Value, wanted: &str) -> Value {
        let (catalog, (kind_key, text_key)) = (self.catalog(), self.keys());
        let Some(kind) = catalog.kind(wanted) else { return spec };
        if catalog.kinds.iter().any(|sample| spec[text_key] == sample.raw) {
            spec[text_key] = kind.raw.as_str().into();
            if self == Self::Chart {
                spec["title"] = kind.title.as_str().into();
            }
        }
        spec[kind_key] = wanted.into();
        spec
    }
}

fn area_field(label: &str, value: &str) -> FormField {
    FormField { lines: ROWS, ..text_field(label, value) }
}

impl App {
    fn picked_figure(&self, figure: Figure) -> Option<Value> {
        self.doc_drawing_spec().filter(|spec| spec["kind"] == figure.name() && figure.is_known(spec))
    }

    fn put_figure(&self, spec: &Value, again: bool) {
        let word = |key: &str| spec[key].as_str().unwrap_or_default();
        let (source, alt) = match Figure::of(word("kind")) {
            Some(Figure::Chart) => (chart_source(spec), if word("title").is_empty() { self.text.t("Biểu đồ") } else { word("title").to_owned() }),
            _ => (diagram_source(spec), self.text.fill("Sơ đồ: {0}", &[&diagram_label(word("text"))])),
        };
        self.put_doc_drawing((source, &alt), spec, again);
    }

    pub(super) fn figure_rows(&self, popup: Popup) -> Vec<PopupRow> {
        let figure = if popup == Popup::Charts { Figure::Chart } else { Figure::Diagram };
        let (catalog, now, name) = (figure.catalog(), self.picked_figure(figure), figure.name());
        let mark = |label: &str, value: &str, on: bool| choice(&self.text.t(label), Act::DocPicture, &format!("{name}-{value}"), on);
        let mut rows = Vec::new();
        if let Some(spec) = &now {
            rows.extend(self.doc_lines(&[Do(if figure == Figure::Chart { "Sửa dữ liệu…" } else { "Sửa nội dung…" }, Act::DocPicture, if figure == Figure::Chart { "chart-edit" } else { "smartart-edit" })]));
            if figure == Figure::Chart {
                rows.extend(FLAGS.map(|(label, key, usual)| mark(label, &format!("flag={key}"), spec[key].as_bool().unwrap_or(usual))));
            }
            rows.extend(self.doc_lines(&[Rule, Title("Bảng màu")]));
            rows.extend(catalog.palettes.iter().map(|palette| mark(&palette.label, &format!("palette={}", palette.id), spec["palette"] == palette.id)));
            rows.extend(self.doc_lines(&[Rule]));
        }
        let mut group = "";
        for kind in &catalog.kinds {
            if kind.group != group {
                group = &kind.group;
                rows.push(PopupRow { label: self.text.t(group).into(), title: true, ..PopupRow::default() });
            }
            rows.push(mark(&kind.label, &format!("kind={}", kind.id), now.as_ref().is_some_and(|spec| spec[figure.keys().0] == kind.id)));
        }
        rows
    }

    pub(super) fn change_figure(&self, value: &str) -> bool {
        let (name, change) = value.split_once('-').unwrap_or((value, ""));
        let Some(figure) = Figure::of(name) else { return false };
        let (key, wanted) = change.split_once('=').unwrap_or((change, ""));
        match (self.picked_figure(figure), key) {
            (Some(spec), "kind") => self.put_figure(&figure.with_kind(spec, wanted), true),
            (Some(mut spec), "palette") => {
                spec["palette"] = wanted.into();
                self.put_figure(&spec, true);
            }
            (Some(mut spec), "flag") => {
                let usual = FLAGS.iter().any(|flag| flag.1 == wanted && flag.2);
                spec[wanted] = (!spec[wanted].as_bool().unwrap_or(usual)).into();
                self.put_figure(&spec, true);
            }
            (Some(spec), _) => self.ask_figure(spec, true),
            (None, "kind") => figure.catalog().kind(wanted).into_iter().for_each(|kind| self.ask_figure(figure.fresh(kind), false)),
            _ => self.fail("Bấm chọn một ảnh trước."),
        }
        true
    }

    pub(super) fn ask_figure(&self, spec: Value, again: bool) {
        let is_chart = spec["kind"] == Figure::Chart.name();
        let word = |key: &str| spec[key].as_str().unwrap_or_default().to_owned();
        let (title, fields) = if is_chart {
            (if again { "Sửa biểu đồ" } else { "Chèn biểu đồ" }, vec![text_field("Tiêu đề", &word("title")), area_field("Dữ liệu: dòng đầu là tên chuỗi, mỗi dòng sau là một nhóm, các ô cách nhau bằng dấu phẩy", &word("raw"))])
        } else {
            (if again { "Sửa sơ đồ SmartArt" } else { "Chèn sơ đồ SmartArt" }, vec![area_field("Mỗi dòng là một mục, thụt vào hai dấu cách để tạo mục con", &word("text"))])
        };
        self.ask_form(Form {
            title: title.into(),
            text: String::new(),
            agree: if again { "Áp dụng" } else { "Chèn" },
            fields,
            submit: Box::new(move |app, fields| {
                let text = fields.last().map(|field| field.value.to_string()).unwrap_or_default();
                if text.len() > LONGEST {
                    return Err(app.text.t("Nội dung quá dài."));
                }
                let mut spec = spec.clone();
                if is_chart {
                    if Data::read(&text).is_empty() {
                        return Err(app.text.t("Nhập ít nhất một dòng có tên và số, ví dụ Quý I, 120."));
                    }
                    spec["title"] = fields[0].value.trim().into();
                } else if diagram_label(&text).is_empty() {
                    return Err(app.text.t("Nhập ít nhất một mục."));
                }
                spec[if is_chart { "raw" } else { "text" }] = text.into();
                Ok(Box::new(move |app| app.put_figure(&spec, again)))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{stored, submit, writing};
    use crate::{Act, Popup};
    use serde_json::Value;
    use slint::Model;

    fn kept(document: &office_doc::Document) -> Vec<(Value, String)> {
        let pictures = document.blocks().iter().filter_map(|block| block.inline());
        pictures.flat_map(|inline| inline.images().map(|(_, picture)| (serde_json::from_str(&picture.attrs.text("meta").unwrap()).unwrap(), picture.attrs.text("src").unwrap())).collect::<Vec<_>>()).collect()
    }

    #[test]
    fn charts_are_added_changed_and_saved() {
        let (bench, id) = writing();
        bench.act(Act::DocPicture, "chart-kind=column");
        submit(&bench, &["Thử", "sai"]);
        assert!(!bench.app.editor().get_ask_error().is_empty());
        submit(&bench, &["Thử", "Quý, A, B\nI, 1, 2\nII, 3, 4"]);
        for value in ["chart-kind=line", "chart-palette=green", "chart-flag=labels"] {
            bench.act(Act::DocPicture, value);
        }
        bench.app.fill_popup(Popup::Charts);
        assert_eq!(bench.app.editor().get_rows().iter().filter(|row| row.on).count(), 5);
        bench.act(Act::Save, "");
        let (spec, source) = kept(&stored(&bench, &id)).remove(0);
        assert_eq!([&spec["chartKind"], &spec["title"], &spec["palette"], &spec["raw"]].map(|word| word.as_str().unwrap()), ["line", "Thử", "green", "Quý, A, B\nI, 1, 2\nII, 3, 4"]);
        assert!(spec["labels"] == true && office_doc::draws(&source));
        bench.act(Act::Undo, "");
        bench.app.fill_popup(Popup::Charts);
        assert_eq!(bench.app.editor().get_rows().iter().filter(|row| row.on).count(), 4);
    }

    #[test]
    fn diagrams_are_added_and_opened_again() {
        let (bench, id) = writing();
        bench.act(Act::DocPicture, "smartart-kind=process");
        submit(&bench, &["Một\n  Hai\nBa"]);
        bench.act(Act::DocPicture, "smartart-kind=hierarchy");
        assert!(bench.app.edit_doc_drawing());
        submit(&bench, &["Gốc\n  Nhánh"]);
        bench.act(Act::Save, "");
        let (spec, source) = kept(&stored(&bench, &id)).remove(0);
        assert_eq!((spec["layout"].as_str(), spec["text"].as_str()), (Some("hierarchy"), Some("Gốc\n  Nhánh")));
        assert!(office_doc::draws(&source));
    }
}
