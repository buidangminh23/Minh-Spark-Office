use super::context::Context;
use super::look::RunLook;
use super::para::ParaLook;
use super::styles::{Style, Styles};
use crate::json::Attrs;
use crate::units::number;
use crate::xml::Element;
use serde_json::{json, Map, Value};

const BASE_AFTER: f64 = 6.0;
const BASE_LINE: f64 = 1.5;
const LINE_UNITS: f64 = 240.0;
const TWIPS_PER_PT: f64 = 20.0;
const BLACK: &str = "#000000";
const NAMED: [(&str, &str, &str); 9] = [
    ("title", "title", "Title"), ("subtitle", "subtitle", "Subtitle"), ("h1", "heading 1", "Heading 1"), ("h2", "heading 2", "Heading 2"), ("h3", "heading 3", "Heading 3"),
    ("h4", "heading 4", "Heading 4"), ("h5", "heading 5", "Heading 5"), ("h6", "heading 6", "Heading 6"), ("quote", "quote", "Quote"),
];

fn spacing(styles: &Styles) -> Option<(f64, f64, f64)> {
    let spacing = styles.base_paragraph.as_ref().and_then(|own| own.child("spacing"));
    let points = |name: &str| spacing.and_then(|own| own.number(name)).map(|twips| twips / TWIPS_PER_PT);
    let auto = spacing.is_none_or(|own| matches!(own.attr("lineRule"), None | Some("auto")));
    let line = spacing.and_then(|own| own.number("line")).filter(|_| auto).map(|line| (line / LINE_UNITS * 100.0).round() / 100.0);
    let all = (points("before").unwrap_or(0.0), points("after").unwrap_or(BASE_AFTER), line.unwrap_or(BASE_LINE));
    (all != (0.0, BASE_AFTER, BASE_LINE)).then_some(all)
}

fn definition(name: &str, chain: &[&Style], styles: &Styles, base: (f64, f64, f64)) -> Value {
    let mut run = RunLook::default();
    chain.iter().filter_map(|style| style.run.as_ref()).for_each(|own| run.apply(own, styles));
    let mut out = run.definition();
    out.entry("color").or_insert_with(|| BLACK.into());
    let look = ParaLook::of(chain.iter().filter_map(|style| style.paragraph.as_ref()), None, None).attrs();
    out.insert("name".to_owned(), name.into());
    out.insert("align".to_owned(), look.get("textAlign").cloned().unwrap_or_else(|| "left".into()));
    for (key, own, value) in [("before", "spaceBefore", base.0), ("after", "spaceAfter", base.1), ("line", "lineHeight", base.2)] {
        out.insert(key.to_owned(), look.get(own).cloned().unwrap_or_else(|| number(value)));
    }
    Value::Object(out)
}

fn fonts(run: Option<&Element>, styles: &Styles, page: &mut Attrs) {
    if let Some(font) = styles.font(run.and_then(|run| run.child("rFonts"))) {
        page.insert("fontFamily".to_owned(), font.into());
    }
    if let Some(size) = run.and_then(|run| run.child("sz")).and_then(|size| size.number("val")).filter(|size| *size > 0.0) {
        page.insert("fontSize".to_owned(), number(size / 2.0));
    }
}

pub fn style_settings(styles: &Styles, page: &mut Attrs) {
    fonts(styles.base_run.as_ref(), styles, page);
    fonts(styles.by_name("normal").and_then(|style| style.run.as_ref()), styles, page);
    let own = spacing(styles);
    let base = own.unwrap_or((0.0, BASE_AFTER, BASE_LINE));
    let mut out = Map::new();
    if own.is_some() {
        let mut normal = crate::json::attrs([("name", "Normal".into()), ("after", number(base.1)), ("line", number(base.2))]);
        if base.0 != 0.0 {
            normal.insert("before".to_owned(), number(base.0));
        }
        out.insert("normal".to_owned(), Value::Object(normal));
    }
    for (key, known, label) in NAMED {
        if let Some(id) = styles.id_of(known) {
            out.insert(key.to_owned(), definition(label, &styles.chain(Some(id)), styles, base));
        }
    }
    if !out.is_empty() {
        page.insert("styles".to_owned(), Value::Object(out));
    }
}

pub fn document_settings(settings: Option<&Element>, page: &mut Attrs) {
    let on = |name: &str| settings.and_then(|settings| settings.flag(name)) == Some(true);
    page.insert("differentOddEven".to_owned(), on("evenAndOddHeaders").into());
    for (name, key) in [("mirrorMargins", "mirrorMargins"), ("autoHyphenation", "hyphenate")] {
        if on(name) {
            page.insert(key.to_owned(), true.into());
        }
    }
}

impl Context<'_> {
    pub fn page_color(&self, root: &Element, page: &mut Attrs) {
        let color = root.child("background").and_then(|back| crate::units::hex_color(back.attr("color")));
        if let Some(color) = color.filter(|color| color != "#ffffff") {
            page.insert("pageColor".to_owned(), color.into());
        }
    }
}

pub fn properties(core: Option<&Element>, page: &mut Attrs) {
    let Some(core) = core else { return };
    let text = |name: &str| core.child(name).map(|own| own.text().trim().to_owned()).unwrap_or_default();
    let (author, subject, keywords) = (text("creator"), text("subject"), text("keywords"));
    if !(author.is_empty() && subject.is_empty() && keywords.is_empty()) {
        page.insert("properties".to_owned(), json!({ "author": author, "subject": subject, "keywords": keywords }));
    }
}
