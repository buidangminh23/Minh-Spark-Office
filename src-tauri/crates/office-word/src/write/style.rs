use super::attrs::Attrs;
use super::build::{counted, valued};
use super::order::{ordered, put, PARAGRAPH, RUN, STYLE};
use super::para::alignment;
use super::run::{first_font, fonts, sized};
use crate::units::{LINE_UNITS, TWIPS_PER_PT};
use crate::xml::Element;
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const DEFAULT_FONT: &str = "Arial";
const DEFAULT_SIZE: f64 = 12.0;
const LINK_COLOR: &str = "0563C1";
pub const KEYED: [(&str, &str, &str); 10] = [
    ("normal", "Normal", "Normal"), ("title", "Title", "Title"), ("subtitle", "Subtitle", "Subtitle"), ("h1", "Heading1", "heading 1"), ("h2", "Heading2", "heading 2"), ("h3", "Heading3", "heading 3"),
    ("h4", "Heading4", "heading 4"), ("h5", "Heading5", "heading 5"), ("h6", "Heading6", "heading 6"), ("quote", "Quote", "Quote"),
];
const EXTRA: [(&str, &str, &str); 15] = [
    ("Hyperlink", "character", "Hyperlink"), ("FootnoteReference", "character", "footnote reference"), ("EndnoteReference", "character", "endnote reference"), ("CommentReference", "character", "annotation reference"),
    ("FootnoteText", "paragraph", "footnote text"), ("EndnoteText", "paragraph", "endnote text"), ("CommentText", "paragraph", "annotation text"), ("TOCHeading", "paragraph", "TOC Heading"),
    ("TOC1", "paragraph", "toc 1"), ("TOC2", "paragraph", "toc 2"), ("TOC3", "paragraph", "toc 3"), ("TOC4", "paragraph", "toc 4"), ("TOC5", "paragraph", "toc 5"), ("TOC6", "paragraph", "toc 6"),
    ("Header", "paragraph", "header"),
];
const SMALL: i64 = 20;
const TITLE_SIZE: i64 = 28;
const TOC_STEP: i64 = 240;

#[derive(Debug, Default)]
pub struct Sheet {
    known: BTreeMap<String, String>,
    missing: BTreeSet<&'static str>,
    fresh: bool,
}

fn base(key: &str) -> Value {
    match key {
        "title" => json!({ "size": 28, "bold": true, "color": "#1f3864", "align": "center", "before": 0, "after": 12, "line": 1.15 }),
        "subtitle" => json!({ "size": 14, "color": "#5a6478", "align": "center", "before": 0, "after": 12, "line": 1.2 }),
        "h1" => json!({ "size": 24, "bold": true, "color": "#1f3864", "before": 18, "after": 9, "line": 1.2 }),
        "h2" => json!({ "size": 18, "bold": true, "color": "#2b579a", "before": 18, "after": 6, "line": 1.25 }),
        "h3" => json!({ "size": 15, "bold": true, "color": "#1f3864", "before": 12, "after": 6, "line": 1.3 }),
        "h4" => json!({ "size": 13, "bold": true, "italic": true, "color": "#2b579a", "before": 12, "after": 3, "line": 1.3 }),
        "h5" => json!({ "size": 12, "bold": true, "color": "#5a6478", "before": 9, "after": 3, "line": 1.3 }),
        "h6" => json!({ "size": 12, "italic": true, "color": "#586071", "before": 9, "after": 3, "line": 1.3 }),
        "quote" => json!({ "italic": true, "color": "#555f73", "after": 6 }),
        _ => json!({}),
    }
}

pub fn merged(page: Attrs<'_>, key: &str) -> Value {
    let mut out = base(key).as_object().cloned().unwrap_or_else(Map::new);
    let own = page.get("styles")[key].as_object();
    out.extend(own.into_iter().flatten().filter(|entry| !entry.1.is_null()).map(|(name, value)| (name.clone(), value.clone())));
    Value::Object(out)
}

fn spacing(look: Attrs<'_>) -> Option<Element> {
    let mut out = Element::new("w:spacing");
    for (name, key, scale) in [("w:before", "before", TWIPS_PER_PT), ("w:after", "after", TWIPS_PER_PT), ("w:line", "line", LINE_UNITS)] {
        if let Some(value) = look.given(key).filter(|value| *value >= 0.0) {
            out.set(name, ((value * scale).round() as i64).to_string());
        }
    }
    if out.attrs.iter().any(|entry| &*entry.0 == "w:line") {
        out.set("w:lineRule", "auto");
    }
    (!out.attrs.is_empty()).then_some(out)
}

fn run_part(look: Attrs<'_>) -> Element {
    let mut out = Element::new("w:rPr");
    let mut set = |element: Element| put(&mut out, element, RUN);
    first_font(look.text("font")).into_iter().for_each(|font| set(fonts(&font)));
    look.given("size").filter(|size| *size > 0.0).into_iter().flat_map(|size| sized((size * 2.0).round() as i64)).for_each(&mut set);
    look.color("color").into_iter().for_each(|color| set(valued("w:color", color)));
    for (key, names) in [("bold", ["w:b", "w:bCs"]), ("italic", ["w:i", "w:iCs"])] {
        names.into_iter().filter(|_| look.flag(key)).for_each(|name| set(Element::new(name)));
    }
    if look.flag("underline") {
        set(valued("w:u", "single"));
    }
    if look.flag("caps") {
        set(Element::new("w:caps"));
    }
    out
}

fn filled(element: Element) -> Option<Element> {
    (!element.children.is_empty()).then_some(element)
}

pub fn keyed_style(entry: (&str, &str, &str), page: Attrs<'_>, id: &str) -> Element {
    let (key, _, name) = entry;
    let look = merged(page, key);
    let look = Attrs(&look);
    let normal = key == "normal";
    let level = key.strip_prefix('h').and_then(|level| level.parse::<i64>().ok());
    let paragraph = [
        level.map(|_| Element::new("w:keepNext")),
        spacing(look).filter(|_| !normal),
        look.shown("align").and_then(alignment).filter(|align| *align != "left").map(|align| valued("w:jc", align)),
        level.map(|level| counted("w:outlineLvl", level - 1)),
    ];
    let based = (!normal).then(|| [valued("w:basedOn", "Normal"), valued("w:next", "Normal")]);
    let parts = [valued("w:name", name), Element::new("w:qFormat")].into_iter().chain(based.into_iter().flatten()).chain(filled(ordered("w:pPr", paragraph.into_iter().flatten(), PARAGRAPH))).chain(filled(run_part(look)));
    let style = ordered("w:style", parts, STYLE).with("w:type", "paragraph").with("w:styleId", id);
    if normal { style.with("w:default", "1") } else { style }
}

fn extra_parts(id: &str) -> Vec<Element> {
    let run = |parts: Vec<Element>| Element::new("w:rPr").holding_all(parts);
    let tight = || Element::new("w:pPr").holding(Element::new("w:spacing").with("w:before", "0").with("w:after", "0").with("w:line", "240").with("w:lineRule", "auto"));
    match id {
        "Hyperlink" => vec![run(vec![valued("w:color", LINK_COLOR), valued("w:u", "single")])],
        "FootnoteReference" | "EndnoteReference" => vec![run(vec![valued("w:vertAlign", "superscript")])],
        "CommentReference" => vec![run(sized(16).into())],
        "FootnoteText" | "EndnoteText" | "CommentText" => vec![tight(), run(sized(SMALL).into())],
        "TOCHeading" => vec![run([Element::new("w:b"), Element::new("w:bCs")].into_iter().chain(sized(TITLE_SIZE)).collect())],
        "Header" => vec![tight()],
        _ => {
            let level = id.strip_prefix("TOC").and_then(|level| level.parse::<i64>().ok()).unwrap_or(1);
            let indent = (level > 1).then(|| Element::new("w:ind").with("w:left", (TOC_STEP * (level - 1)).to_string()));
            vec![Element::new("w:pPr").holding(Element::new("w:spacing").with("w:after", "60")).holding_all(indent)]
        }
    }
}

fn extra_style(entry: (&str, &str, &str), id: &str) -> Element {
    let based = (entry.1 == "paragraph").then(|| valued("w:basedOn", "Normal"));
    let parts = std::iter::once(valued("w:name", entry.2)).chain(based).chain([counted("w:uiPriority", 99), Element::new("w:unhideWhenUsed")]).chain(extra_parts(entry.0));
    ordered("w:style", parts, STYLE).with("w:type", entry.1).with("w:styleId", id)
}

pub fn defaults(page: Attrs<'_>) -> Element {
    let font = page.shown("fontFamily").and_then(first_font).unwrap_or_else(|| DEFAULT_FONT.to_owned());
    let size = page.given("fontSize").filter(|size| *size > 0.0).unwrap_or(DEFAULT_SIZE);
    let run = Element::new("w:rPr").holding(fonts(&font)).holding_all(sized((size * 2.0).round() as i64));
    let mut normal = merged(page, "normal");
    for (key, value) in [("after", 6.0), ("line", 1.5)] {
        if normal[key].is_null() {
            normal[key] = value.into();
        }
    }
    let paragraph = Element::new("w:pPr").holding_all(spacing(Attrs(&normal)));
    Element::new("w:docDefaults").holding(Element::new("w:rPrDefault").holding(run)).holding(Element::new("w:pPrDefault").holding(paragraph))
}

fn plain_table() -> Element {
    let zero = |name: &str, width: &str| Element::new(name).with("w:w", width).with("w:type", "dxa");
    let sides = Element::new("w:tblCellMar").holding_all([zero("w:top", "0"), zero("w:left", "108"), zero("w:bottom", "0"), zero("w:right", "108")]);
    let look = Element::new("w:tblPr").holding(zero("w:tblInd", "0")).holding(sides);
    let parts = [valued("w:name", "Normal Table"), counted("w:uiPriority", 99), Element::new("w:semiHidden"), Element::new("w:unhideWhenUsed"), look];
    ordered("w:style", parts, STYLE).with("w:type", "table").with("w:default", "1").with("w:styleId", "TableNormal")
}

fn plain_text() -> Element {
    let parts = [valued("w:name", "Default Paragraph Font"), counted("w:uiPriority", 1), Element::new("w:semiHidden"), Element::new("w:unhideWhenUsed")];
    ordered("w:style", parts, STYLE).with("w:type", "character").with("w:default", "1").with("w:styleId", "DefaultParagraphFont")
}

fn name_of(key: &str) -> Option<(&'static str, &'static str)> {
    let keyed = KEYED.iter().find(|entry| entry.0 == key).map(|entry| (entry.1, entry.2));
    keyed.or_else(|| EXTRA.iter().find(|entry| entry.0 == key).map(|entry| (entry.0, entry.2)))
}

impl Sheet {
    pub fn fresh() -> Self {
        Self { fresh: true, ..Self::default() }
    }

    pub fn over(root: &Element) -> Self {
        let entry = |style: &Element| Some((style.child_attr("name", "val")?.to_lowercase(), style.attr("styleId")?.to_owned()));
        Self { known: root.children("style").filter_map(entry).collect(), ..Self::default() }
    }

    pub fn id_of(&mut self, key: &str) -> String {
        let Some((id, name)) = name_of(key) else { return key.to_owned() };
        if let Some(known) = self.known.get(&name.to_lowercase()) {
            return known.clone();
        }
        let taken = self.known.values().any(|known| known == id);
        self.known.insert(name.to_lowercase(), if taken { format!("{id}Office23") } else { id.to_owned() });
        self.missing.insert(id);
        self.id_of(key)
    }

    pub fn added(&self, page: Attrs<'_>) -> Vec<Element> {
        let wanted = |id: &&'static str| self.fresh || self.missing.contains(id);
        let id = |own: &str, name: &str| self.known.get(&name.to_lowercase()).cloned().unwrap_or_else(|| own.to_owned());
        let keyed = KEYED.iter().filter(|entry| wanted(&entry.1)).map(|entry| keyed_style(*entry, page, &id(entry.1, entry.2)));
        let extra = EXTRA.iter().filter(|entry| wanted(&entry.0)).map(|entry| extra_style(*entry, &id(entry.0, entry.2)));
        keyed.chain(extra).collect()
    }

    pub fn document(&self, page: Attrs<'_>) -> Element {
        super::parts::rooted("w:styles").holding(defaults(page)).holding_all([plain_text(), plain_table()]).holding_all(self.added(page))
    }
}
