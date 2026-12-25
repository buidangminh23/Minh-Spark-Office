use crate::background::{read_fill, Fill};
use crate::color::color;
use crate::document::Document;
use crate::element::{Element, Kind};
use crate::fields::Fields;
use crate::pictures::is_readable;
use crate::ranges::{marks_of, Format};
use crate::slide::Slide;
use crate::svg_path::read_path;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Missing {
    Charts,
    SmartArt,
    Equations,
    Ink,
    Models,
    Video,
    Audio,
    Timers,
    Polls,
    Icons,
    Zooms,
    Cameos,
    Objects,
    Code,
    Backgrounds,
    Pictures,
    Shapes,
    Colors,
    Other,
}

const COLORS: [&str; 10] = ["color", "fill", "stroke", "shadowColor", "highlight", "textOutline", "textGlow", "tableBorderColor", "tableHeaderColor", "tableHeaderTextColor"];

fn missing_kind(kind: Option<&str>) -> Missing {
    match kind {
        Some("chart") => Missing::Charts,
        Some("smartart") => Missing::SmartArt,
        Some("math") => Missing::Equations,
        Some("ink") => Missing::Ink,
        Some("3d") => Missing::Models,
        Some("video") => Missing::Video,
        Some("audio") => Missing::Audio,
        Some("countdown") => Missing::Timers,
        Some("poll") => Missing::Polls,
        Some("icon") => Missing::Icons,
        Some("zoom") => Missing::Zooms,
        Some("cameo") => Missing::Cameos,
        Some("object") => Missing::Objects,
        Some("code") => Missing::Code,
        _ => Missing::Other,
    }
}

fn are_runs_readable(element: &Element) -> bool {
    let marks = marks_of(&element.fields, &element.text());
    let inks = |mark: &Format| [mark.fields.text("color"), mark.fields.text("highlight").filter(|text| text != "none")];
    marks.iter().flat_map(inks).flatten().all(|text| color(&text).is_some())
}

fn is_shape_readable(element: &Element) -> bool {
    let fields = &element.fields;
    let readable = |outline: String| read_path(&outline).is_some();
    let geometry = fields.get::<Fields>("geometry").filter(|geometry| geometry.text("shapeType") == element.shape_id());
    let paths = geometry.and_then(|geometry| geometry.get::<Vec<Fields>>("paths")).unwrap_or_default();
    paths.iter().filter_map(|path| path.text("d")).all(readable) && fields.text("customPath").is_none_or(readable)
}

fn is_gradient_readable(text: Option<String>) -> bool {
    text.is_none_or(|text| read_fill(&text).is_some_and(|fill| !matches!(fill, Fill::Picture(_))))
}

fn missing_in_element(element: &Element, found: &mut Vec<Missing>) {
    let fields = &element.fields;
    if element.kind == Kind::Other {
        return found.push(missing_kind(fields.text("type").as_deref()));
    }
    let holds_gradient = element.kind == Kind::Shape && fields.text("fillType").as_deref() == Some("gradient");
    let checks = [
        (!element.holds_text() || are_runs_readable(element), Missing::Colors),
        (element.kind != Kind::Image || fields.text("src").is_none_or(|source| is_readable(&source)), Missing::Pictures),
        (element.kind != Kind::Shape || is_shape_readable(element), Missing::Shapes),
        (is_gradient_readable(fields.text("gradient").filter(|_| holds_gradient)), Missing::Colors),
        (is_gradient_readable(fields.text("textGradient")), Missing::Colors),
        (COLORS.iter().filter_map(|key| fields.text(key)).all(|text| color(&text).is_some()), Missing::Colors),
        (are_cells_readable(fields), Missing::Colors),
    ];
    found.extend(checks.into_iter().filter(|(passed, _)| !passed).map(|(_, missing)| missing));
}

fn are_cells_readable(fields: &Fields) -> bool {
    let styles = fields.get::<Vec<Vec<Option<Fields>>>>("tableCellStyles").unwrap_or_default();
    styles.iter().flatten().flatten().flat_map(|style| [style.text("fill"), style.text("color")]).flatten().all(|text| color(&text).is_some())
}

fn is_background_readable(slide: &Slide) -> bool {
    let Some(value) = slide.fields.get::<Fields>("background").and_then(|background| background.text("value")) else { return true };
    match read_fill(&value) {
        Some(Fill::Picture(url)) => is_readable(&url),
        fill => fill.is_some(),
    }
}

fn are_deck_pictures_readable(deck: &Fields) -> bool {
    let logo = deck.get::<Fields>("slideMaster").filter(|master| master.flag("enabled")).and_then(|master| master.text("logoUrl"));
    let mark = deck.get::<Fields>("watermark").filter(|mark| mark.flag("enabled") && mark.text("kind").as_deref() == Some("image")).and_then(|mark| mark.text("image"));
    logo.iter().chain(&mark).all(|url| is_readable(url))
}

pub fn missing(document: &Document) -> Vec<Missing> {
    let mut found = Vec::new();
    for slide in &document.slides {
        if !is_background_readable(slide) {
            found.push(Missing::Backgrounds);
        }
        for element in slide.elements.iter().filter(|element| !element.is_hidden()) {
            missing_in_element(element, &mut found);
        }
    }
    if !are_deck_pictures_readable(&document.deck) {
        found.push(Missing::Pictures);
    }
    found.sort_unstable();
    found.dedup();
    found
}
