use crate::document::Document;
use crate::element::{Element, Kind};

const FIELD: &str = "field";
const TITLE: &str = "isTitle";
const INDENT: &str = "\t";
const LINE_END: &str = "\r\n";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Outlined {
    pub title: String,
    pub bodies: Vec<String>,
    pub is_hidden: bool,
}

fn is_body(element: &Element) -> bool {
    element.kind == Kind::Text && !element.fields.flag(TITLE) && element.fields.raw(FIELD).is_none()
}

impl Document {
    pub fn outline(&self) -> Vec<Outlined> {
        let outlined = |slide: &crate::slide::Slide| Outlined {
            title: slide.elements.iter().find(|element| element.fields.flag(TITLE)).map(|title| title.text().trim().to_owned()).unwrap_or_default(),
            bodies: slide.elements.iter().filter(|element| is_body(element)).map(|body| body.text().trim().to_owned()).filter(|text| !text.is_empty()).collect(),
            is_hidden: slide.fields.flag("hidden"),
        };
        self.slides.iter().map(|slide| outlined(slide)).collect()
    }

    pub fn outline_text(&self, untitled: &str) -> String {
        let mut lines = Vec::new();
        for (index, slide) in self.outline().into_iter().enumerate() {
            let title = if slide.title.is_empty() { untitled } else { &slide.title };
            lines.push(format!("{}. {}", index + 1, title.lines().collect::<Vec<_>>().join(" ")));
            lines.extend(slide.bodies.iter().flat_map(|body| body.lines()).map(|line| format!("{INDENT}{line}")));
        }
        lines.join(LINE_END) + LINE_END
    }
}

#[cfg(test)]
mod tests {
    use crate::samples::{open, single};

    const WORDS: &str = r#"{"id":"b","type":"text","text":"Một\nHai"},{"id":"t","type":"text","isTitle":true,"text":" Kế hoạch\nquý "},{"id":"n","type":"text","text":"7","field":"slideNumber"},{"id":"e","type":"text","text":" "},{"id":"s","type":"shape","text":"Hình"}"#;

    #[test]
    fn the_outline_keeps_the_title_and_the_text_boxes() {
        let outline = open(&single(WORDS)).outline();
        assert_eq!((outline.len(), outline[0].title.as_str(), outline[0].bodies.as_slice()), (1, "Kế hoạch\nquý", &["Một\nHai".to_owned()][..]));
    }

    #[test]
    fn the_outline_is_written_as_indented_lines() {
        assert_eq!(open(&single(WORDS)).outline_text("Trống"), "1. Kế hoạch quý\r\n\tMột\r\n\tHai\r\n");
        assert_eq!(open(&single("")).outline_text("Trống"), "1. Trống\r\n");
    }
}
