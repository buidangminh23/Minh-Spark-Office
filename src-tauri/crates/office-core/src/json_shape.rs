use crate::error::{CoreError, Result};
use crate::model::{safe_number, FileKind};
use ring::digest::{digest, SHA256};
use serde::de::{DeserializeSeed, Deserializer, IgnoredAny, MapAccess, SeqAccess, Visitor};
use std::cell::Cell;
use std::collections::BTreeMap;
use std::fmt;
use std::io::Read;

const KEPT_TEXT: usize = 256;
const SHAPE_DEPTH: u8 = 3;
const KEPT_ENTRIES: usize = 250_000;
const KEPT_LIST: &str = "sheetOrder";

pub(crate) enum Shape {
    Null,
    Bool,
    Number(f64),
    Text(String),
    List(Vec<Shape>),
    Object(BTreeMap<String, Shape>),
}

impl Shape {
    fn get(&self, key: &str) -> Option<&Shape> {
        match self {
            Shape::Object(fields) => fields.get(key),
            _ => None,
        }
    }

    fn text(&self) -> Option<&str> {
        match self {
            Shape::Text(text) => Some(text),
            _ => None,
        }
    }

    fn is_object(&self) -> bool {
        matches!(self, Shape::Object(_))
    }

    fn is_safe_number(&self) -> bool {
        matches!(self, Shape::Number(value) if safe_number(*value))
    }
}

struct ShapeSeed<'a> {
    depth: u8,
    keep_items: bool,
    budget: &'a Cell<usize>,
}

impl ShapeSeed<'_> {
    fn spend<E: serde::de::Error>(&self) -> std::result::Result<(), E> {
        let left = self.budget.get().checked_sub(1).ok_or_else(|| E::custom("too many entries"))?;
        self.budget.set(left);
        Ok(())
    }

    fn inner(&self, keep_items: bool) -> Self {
        Self { depth: self.depth - 1, keep_items, budget: self.budget }
    }
}

impl<'de> DeserializeSeed<'de> for ShapeSeed<'_> {
    type Value = Shape;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> std::result::Result<Shape, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for ShapeSeed<'_> {
    type Value = Shape;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("JSON")
    }

    fn visit_unit<E>(self) -> std::result::Result<Shape, E> {
        Ok(Shape::Null)
    }

    fn visit_bool<E>(self, _: bool) -> std::result::Result<Shape, E> {
        Ok(Shape::Bool)
    }

    fn visit_f64<E>(self, value: f64) -> std::result::Result<Shape, E> {
        Ok(Shape::Number(value))
    }

    fn visit_i64<E>(self, value: i64) -> std::result::Result<Shape, E> {
        Ok(Shape::Number(value as f64))
    }

    fn visit_u64<E>(self, value: u64) -> std::result::Result<Shape, E> {
        Ok(Shape::Number(value as f64))
    }

    fn visit_str<E>(self, value: &str) -> std::result::Result<Shape, E> {
        let end = (0..=KEPT_TEXT.min(value.len())).rev().find(|end| value.is_char_boundary(*end)).unwrap_or(0);
        Ok(Shape::Text(value[..end].to_owned()))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> std::result::Result<Shape, A::Error> {
        let mut list = Vec::new();
        if self.depth == 0 || !self.keep_items {
            while items.next_element::<IgnoredAny>()?.is_some() {}
        } else {
            while let Some(item) = items.next_element_seed(self.inner(false))? {
                self.spend()?;
                list.push(item);
            }
        }
        Ok(Shape::List(list))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> std::result::Result<Shape, A::Error> {
        let mut fields = BTreeMap::new();
        if self.depth == 0 {
            while entries.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
        } else {
            while let Some(key) = entries.next_key::<String>()? {
                self.spend()?;
                let value = entries.next_value_seed(self.inner(key == KEPT_LIST))?;
                fields.insert(key, value);
            }
        }
        Ok(Shape::Object(fields))
    }
}

pub(crate) fn read_with<'de, S: DeserializeSeed<'de>>(seed: S, reader: impl Read) -> Result<S::Value> {
    let mut deserializer = serde_json::Deserializer::from_reader(std::io::BufReader::with_capacity(64 * 1024, reader));
    let value = seed.deserialize(&mut deserializer).map_err(|_| CoreError::invalid_data("content is not JSON"))?;
    deserializer.end().map_err(|_| CoreError::invalid_data("content is not JSON"))?;
    Ok(value)
}

fn check(valid: bool, detail: &str) -> Result<()> {
    if valid {
        Ok(())
    } else {
        Err(CoreError::invalid_data(detail))
    }
}

fn check_doc(content: &Shape) -> Result<()> {
    let json = content.get("json");
    let nodes = json.and_then(|json| json.get("content"));
    let typed = json.is_some_and(|json| json.text().is_some() || json.get("type").and_then(Shape::text) == Some("doc"));
    check(typed, "document content")?;
    check(matches!(nodes, None | Some(Shape::List(_))), "document nodes")?;
    let page = content.get("page").filter(|page| page.is_object());
    let orientation = page.and_then(|page| page.get("orientation")).and_then(Shape::text);
    let size = page.and_then(|page| page.get("size")).and_then(Shape::text);
    let margins = page.and_then(|page| page.get("margins"));
    let sides = ["top", "right", "bottom", "left"];
    check(matches!(orientation, Some("portrait" | "landscape")) && size.is_some(), "page settings")?;
    check(margins.is_some_and(|margins| sides.iter().all(|side| margins.get(side).is_some_and(Shape::is_safe_number))), "page margins")
}

fn check_sheet(content: &Shape) -> Result<()> {
    let workbook = content.get("workbook");
    let sheets = workbook.and_then(|workbook| workbook.get("sheets")).filter(|sheets| sheets.is_object());
    let Some((Shape::List(order), sheets)) = workbook.and_then(|workbook| workbook.get("sheetOrder")).zip(sheets) else {
        return Err(CoreError::invalid_data("workbook"));
    };
    let known = |id: &Shape| id.text().and_then(|id| sheets.get(id)).is_some_and(Shape::is_object);
    check(order.iter().all(known), "worksheet references")
}

fn check_pdf(content: &Shape) -> Result<()> {
    let data = content.get("pdfDataUrl");
    let pages = content.get("pageCount");
    let whole = |value: &Shape| matches!(value, Shape::Number(count) if safe_number(*count) && count.fract() == 0.0);
    check(data.is_none_or(|data| data.text().is_some_and(|url| url.starts_with("data:application/pdf;base64,"))), "PDF data")?;
    check(pages.is_none_or(whole), "PDF page count")
}

pub(crate) fn validate_content(reader: impl Read, kind: FileKind) -> Result<()> {
    let content = read_with(ShapeSeed { depth: SHAPE_DEPTH, keep_items: false, budget: &Cell::new(KEPT_ENTRIES) }, reader)?;
    check(content.get("kind").and_then(Shape::text) == Some(kind.as_str()), "content kind")?;
    match kind {
        FileKind::Doc => check_doc(&content),
        FileKind::Sheet => check_sheet(&content),
        FileKind::Pdf => check_pdf(&content),
        FileKind::Slide => check(matches!(content.get("presentation").and_then(|deck| deck.get("slides")), Some(Shape::List(_))), "presentation"),
        FileKind::Image => {
            check(content.get("imageDataUrl").and_then(Shape::text).is_some_and(|url| url.starts_with("data:image/")), "image data")
        }
    }
}

type Mark = [u8; 32];

struct Fingerprint;

fn mark(tag: u8, parts: &[&[u8]]) -> Mark {
    let mut context = ring::digest::Context::new(&SHA256);
    context.update(&[tag]);
    for part in parts {
        context.update(part);
    }
    context.finish().as_ref().try_into().expect("SHA-256 is 32 bytes")
}

impl<'de> DeserializeSeed<'de> for Fingerprint {
    type Value = Mark;

    fn deserialize<D: Deserializer<'de>>(self, deserializer: D) -> std::result::Result<Mark, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for Fingerprint {
    type Value = Mark;

    fn expecting(&self, formatter: &mut fmt::Formatter) -> fmt::Result {
        formatter.write_str("JSON")
    }

    fn visit_unit<E>(self) -> std::result::Result<Mark, E> {
        Ok(mark(0, &[]))
    }

    fn visit_bool<E>(self, value: bool) -> std::result::Result<Mark, E> {
        Ok(mark(1, &[&[u8::from(value)]]))
    }

    fn visit_f64<E>(self, value: f64) -> std::result::Result<Mark, E> {
        Ok(mark(2, &[&(value + 0.0).to_bits().to_le_bytes()]))
    }

    fn visit_i64<E: serde::de::Error>(self, value: i64) -> std::result::Result<Mark, E> {
        self.visit_f64(value as f64)
    }

    fn visit_u64<E: serde::de::Error>(self, value: u64) -> std::result::Result<Mark, E> {
        self.visit_f64(value as f64)
    }

    fn visit_str<E>(self, value: &str) -> std::result::Result<Mark, E> {
        Ok(mark(3, &[value.as_bytes()]))
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> std::result::Result<Mark, A::Error> {
        let mut context = ring::digest::Context::new(&SHA256);
        context.update(&[4]);
        while let Some(item) = items.next_element_seed(Fingerprint)? {
            context.update(&item);
        }
        Ok(context.finish().as_ref().try_into().expect("SHA-256 is 32 bytes"))
    }

    fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> std::result::Result<Mark, A::Error> {
        let mut fields = BTreeMap::new();
        while let Some(key) = entries.next_key::<String>()? {
            fields.insert(digest(&SHA256, key.as_bytes()).as_ref().to_vec(), entries.next_value_seed(Fingerprint)?);
        }
        let parts: Vec<&[u8]> = fields.iter().flat_map(|(key, value)| [key.as_slice(), value.as_slice()]).collect();
        Ok(mark(5, &parts))
    }
}

pub(crate) fn fingerprint(reader: impl Read) -> Result<Mark> {
    read_with(Fingerprint, reader)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid(kind: FileKind, json: &str) -> bool {
        validate_content(json.as_bytes(), kind).is_ok()
    }

    #[test]
    fn accepts_and_rejects_the_same_contents_as_the_web_codec() {
        let page = r#""page":{"size":"A4","orientation":"portrait","margins":{"top":96,"right":96,"bottom":96,"left":96}}"#;
        assert!(valid(FileKind::Doc, &format!(r#"{{"kind":"doc","json":{{"type":"doc","content":[{{"type":"paragraph"}}]}},{page}}}"#)));
        assert!(valid(FileKind::Doc, &format!(r#"{{"kind":"doc","json":"text",{page}}}"#)));
        assert!(!valid(FileKind::Doc, &format!(r#"{{"kind":"doc","json":{{"type":"doc","content":3}},{page}}}"#)));
        assert!(!valid(FileKind::Doc, r#"{"kind":"doc","json":{"type":"doc"},"page":{"size":"A4","orientation":"portrait","margins":{"top":96}}}"#));
        assert!(valid(FileKind::Sheet, r#"{"kind":"sheet","workbook":{"sheets":{"a":{"id":"a"}},"sheetOrder":["a"]}}"#));
        assert!(!valid(FileKind::Sheet, r#"{"kind":"sheet","workbook":{"sheets":{"a":{}},"sheetOrder":["b"]}}"#));
        assert!(valid(FileKind::Pdf, r#"{"kind":"pdf"}"#));
        assert!(!valid(FileKind::Pdf, r#"{"kind":"pdf","pageCount":1.5}"#));
        assert!(valid(FileKind::Slide, r#"{"kind":"slide","presentation":{"slides":[]}}"#));
        assert!(!valid(FileKind::Image, r#"{"kind":"image","imageDataUrl":"blob:x"}"#));
        assert!(!valid(FileKind::Slide, r#"{"kind":"doc","presentation":{"slides":[]}}"#));
        assert!(!valid(FileKind::Pdf, r#"{"kind":"pdf"} tail"#));
    }

    #[test]
    fn long_lists_are_not_kept_and_endless_entries_are_refused() {
        let slides = vec!["0"; KEPT_ENTRIES * 2].join(",");
        assert!(valid(FileKind::Slide, &format!(r#"{{"kind":"slide","presentation":{{"slides":[{slides}]}}}}"#)));
        let sheets: Vec<String> = (0..=KEPT_ENTRIES).map(|index| format!(r#""{index}":0"#)).collect();
        assert!(!valid(FileKind::Sheet, &format!(r#"{{"kind":"sheet","workbook":{{"sheets":{{{}}},"sheetOrder":[]}}}}"#, sheets.join(","))));
    }

    #[test]
    fn fingerprint_ignores_key_order_and_number_spelling_only() {
        let base = fingerprint(r#"{"a":[1,2.5,"x"],"b":{"c":null}}"#.as_bytes()).unwrap();
        assert_eq!(base, fingerprint(r#"{ "b":{"c":null}, "a":[1.0,2.5,"x"] }"#.as_bytes()).unwrap());
        for other in [r#"{"a":[2.5,1,"x"],"b":{"c":null}}"#, r#"{"a":[1,2.5,"x"],"b":{"c":false}}"#, r#"{"a":[1,2.5,"x"]}"#] {
            assert_ne!(base, fingerprint(other.as_bytes()).unwrap());
        }
    }
}
