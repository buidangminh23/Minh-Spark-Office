use super::regions::region;
use super::styles::Styles;
use super::watermark::watermark;
use crate::error::WordError;
use crate::json::Attrs;
use crate::package::Package;
use crate::paper::closest;
use crate::relations::Relations;
use crate::units::{hex_color, number, TWIPS_PER_PX};
use crate::xml::Element;
use serde_json::{json, Value};
use std::collections::HashSet;

const DEFAULT_MARGIN: f64 = 96.0;
const DEFAULT_WIDTH: f64 = 11906.0;
const DEFAULT_SIDE: f64 = 1440.0;
const LEAST_WIDTH: f64 = 48.0;
const NUMBER_LIMIT: f64 = 100_000.0;
const EIGHTHS_PER_PX: f64 = 6.0;
const MAX_COLUMNS: f64 = 9.0;

pub struct Pages<'p, 'a> {
    pub package: &'p mut Package<'a>,
    pub relations: &'p Relations,
    pub styles: &'p Styles,
}

fn px(element: Option<&Element>, name: &str, fallback: f64) -> f64 {
    element.and_then(|element| element.number(name)).map_or(fallback, |twips| (twips.abs() / TWIPS_PER_PX).round())
}

pub fn columns(section: &Element) -> f64 {
    let columns = section.child("cols");
    let listed = columns.map_or(0, |columns| columns.children("col").count()) as f64;
    columns.and_then(|columns| columns.number("num")).unwrap_or(1.0).max(listed).clamp(1.0, MAX_COLUMNS)
}

pub fn room(section: Option<&Element>) -> (f64, f64) {
    let size = |part: &str, name: &str, fallback: f64| section.and_then(|section| section.child(part)).and_then(|part| part.number(name)).unwrap_or(fallback) / TWIPS_PER_PX;
    let left = size("pgMar", "left", DEFAULT_SIDE);
    ((size("pgSz", "w", DEFAULT_WIDTH) - left - size("pgMar", "right", DEFAULT_SIDE)).max(LEAST_WIDTH), left)
}

fn set(page: &mut Attrs, name: &str, value: impl Into<Value>) {
    page.insert(name.to_owned(), value.into());
}

pub fn standard(page: &mut Attrs) {
    set(page, "size", "A4");
    set(page, "orientation", "portrait");
    set(page, "margins", json!({ "top": 96, "right": 96, "bottom": 96, "left": 96 }));
    set(page, "pageNumbers", false);
}

fn sheet(section: &Element, page: &mut Attrs) {
    if let Some(size) = section.child("pgSz") {
        let side = |name: &str| size.number(name).unwrap_or(0.0) / TWIPS_PER_PX;
        let (width, height) = (side("w"), side("h"));
        set(page, "size", closest(width, height));
        set(page, "orientation", if size.attr("orient") == Some("landscape") || width > height { "landscape" } else { "portrait" });
    }
    if let Some(margin) = section.child("pgMar") {
        let side = |name: &str| number(px(Some(margin), name, DEFAULT_MARGIN));
        set(page, "margins", json!({ "top": side("top"), "right": side("right"), "bottom": side("bottom"), "left": side("left") }));
        let gutter = px(Some(margin), "gutter", 0.0);
        if gutter > 0.0 {
            set(page, "gutter", number(gutter));
        }
    }
}

fn column_look(section: &Element, page: &mut Attrs) {
    let count = columns(section);
    let Some(holder) = section.child("cols").filter(|_| count > 1.0) else { return };
    set(page, "columns", number(count));
    if holder.number("space").is_some() {
        set(page, "columnGap", number(px(Some(holder), "space", 0.0)));
    }
    if matches!(holder.attr("sep"), Some("1" | "true" | "on")) {
        set(page, "columnLine", true);
    }
}

fn border_look(section: &Element, page: &mut Attrs) {
    let sides = section.child("pgBorders");
    let Some(side) = sides.and_then(|sides| sides.elements().find(|side| !matches!(side.attr("val"), None | Some("none" | "nil")))) else { return };
    let kind = match side.attr("val").unwrap_or_default() {
        "double" => "double",
        "dashed" | "dashSmallGap" => "dashed",
        "dotted" => "dotted",
        "thick" => "thick",
        _ if matches!(side.attr("shadow"), Some("1" | "true")) => "shadow",
        _ => "single",
    };
    set(page, "pageBorder", kind);
    if let Some(color) = hex_color(side.attr("color")) {
        set(page, "pageBorderColor", color);
    }
    if let Some(width) = side.number("sz") {
        set(page, "pageBorderWidth", number((width / EIGHTHS_PER_PX).round().max(1.0)));
    }
}

fn line_numbers(section: &Element, page: &mut Attrs) {
    let Some(lines) = section.child("lnNumType") else { return };
    let mode = match lines.attr("restart") {
        Some("continuous") => "continuous",
        Some("newSection") => "section",
        _ => "page",
    };
    set(page, "lineNumbers", true);
    set(page, "lineNumberMode", mode);
    if let Some(step) = lines.number("countBy").filter(|step| *step > 1.0) {
        set(page, "lineNumberStep", number(step));
    }
}

pub fn layout(section: &Element, page: &mut Attrs) {
    sheet(section, page);
    column_look(section, page);
    border_look(section, page);
    line_numbers(section, page);
    set(page, "differentFirstPage", section.flag("titlePg") == Some(true));
    let start = section.child("pgNumType").and_then(|numbering| numbering.number("start"));
    if let Some(start) = start.filter(|start| start.fract() == 0.0 && (0.0..NUMBER_LIMIT).contains(start) && *start != 1.0) {
        set(page, "pageNumberStart", number(start));
    }
    if let Some(align) = section.child_attr("vAlign", "val").filter(|align| ["center", "bottom"].contains(align)) {
        set(page, "verticalAlign", align);
    }
}

fn region_key(zone: &str, kind: &str) -> String {
    match kind {
        "first" => format!("{zone}First"),
        "even" => format!("{zone}Even"),
        _ => zone.to_owned(),
    }
}

impl Pages<'_, '_> {
    fn header(&mut self, reference: &Element, roman: bool, page: &mut Attrs) -> Result<(), WordError> {
        let Some(relation) = reference.get("r:id").and_then(|id| self.relations.get(id)).filter(|relation| !relation.external) else { return Ok(()) };
        let path = self.relations.path(relation);
        let Some(root) = self.package.xml(&path)? else { return Ok(()) };
        let zone = if reference.is("headerReference") { "header" } else { "footer" };
        if zone == "header" && !page.contains_key("watermarkOptions") {
            watermark(self.package, &path, &root, page)?;
        }
        let kind = reference.attr("type").unwrap_or("default");
        let found = region(&root, self.styles, kind == "first");
        if kind == "default" || !found.text.is_empty() {
            set(page, &region_key(zone, kind), found.text);
        }
        let Some(numbered) = found.number.filter(|_| kind == "default" && (zone == "footer" || !page.contains_key("pageNumberPosition"))) else { return Ok(()) };
        set(page, "pageNumbers", true);
        set(page, "pageNumberPosition", format!("{}-{}", if zone == "header" { "top" } else { "bottom" }, numbered.align));
        set(page, "pageNumberFormat", if roman { "roman" } else { numbered.format });
        Ok(())
    }

    pub fn headers(&mut self, sections: &[&Element], page: &mut Attrs) -> Result<(), WordError> {
        let format = sections.first().and_then(|section| section.child("pgNumType")).and_then(|numbering| numbering.attr("fmt"));
        let roman = format.is_some_and(|format| format.to_ascii_lowercase().ends_with("roman"));
        let mut seen = HashSet::new();
        for reference in sections.iter().flat_map(|section| section.elements()).filter(|element| element.is("headerReference") || element.is("footerReference")) {
            let kind = reference.attr("type").unwrap_or("default");
            if ["default", "first", "even"].contains(&kind) && seen.insert((reference.local().to_owned(), kind.to_owned())) {
                self.header(reference, roman, page)?;
            }
        }
        Ok(())
    }
}
