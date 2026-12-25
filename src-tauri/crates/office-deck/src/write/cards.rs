use super::page::Page;
use super::paint::{self, Stroke, DEFAULT_FILL};
use super::place::Place;
use super::run::Look;
use super::shapes::{preset, rounded, Drawn, Shape};
use super::text::{self, simple, Body, Frame};
use crate::css;
use crate::js::{self, Lookup, Object};
use crate::links::safe_url;
use serde_json::Value;

const MONO: &str = "Consolas";
const INCH: f64 = 72.0;
const DARK: &str = "0F172A";
const INK: &str = "1E293B";
const EDGE: &str = "94A3B8";
const WHITE: &str = "FFFFFF";
const SOFT_RADIUS: f64 = 0.06 * INCH;
const ROUND_RADIUS: f64 = 0.08 * INCH;

struct Card {
    geometry: String,
    fill: &'static str,
    line: Option<Stroke>,
    body: Body,
}

fn centred(lines: &[(String, Look)]) -> Body {
    simple(&Frame { insets: None, anchor: "ctr", extra: String::new() }, "ctr", lines)
}

fn color(text: Option<&str>, fallback: &str) -> String {
    text.and_then(css::parse).unwrap_or_else(|| fallback.to_owned())
}

fn web_link(url: &str) -> Option<&str> {
    safe_url(url).filter(|url| url.to_ascii_lowercase().starts_with("http"))
}

fn countdown(element: &Object, place: &Place) -> Card {
    const DURATION: f64 = 300.0;
    let data = element.part("countdownData");
    let read = |name: &str| data.and_then(|data| data.float(name));
    let left = read("remaining").or_else(|| read("duration")).unwrap_or(DURATION).clamp(0.0, 1e6).floor();
    let clock = format!("{:02}:{:02}", (left / 60.0).floor(), left % 60.0);
    let title = data.and_then(|data| data.filled("title")).unwrap_or("Đồng hồ đếm ngược").to_owned();
    Card {
        geometry: rounded(place, ROUND_RADIUS),
        fill: DARK,
        line: Some(Stroke::plain("38BDF8", 2.0)),
        body: centred(&[(title, Look::plain(EDGE, 13.0)), (clock, Look::plain("38BDF8", 38.0).bold().face(MONO))]),
    }
}

fn poll(element: &Object, place: &Place) -> Option<Card> {
    let data = element.part("pollData")?;
    let votes = |option: &Value| option.float("votes").unwrap_or(0.0);
    let total = data.list("options").iter().map(votes).sum::<f64>();
    let total = if total > 0.0 { total } else { 1.0 };
    let mut lines = vec![(data.text("question").unwrap_or_default().to_owned(), Look::plain(DARK, 15.0).bold())];
    lines.extend(data.list("options").iter().map(|option| {
        let share = js::round(votes(option) / total * 100.0);
        (format!("• {}: {share}% ({})", option.text("text").unwrap_or_default(), js::text_of(votes(option))), Look::plain(INK, 13.0))
    }));
    Some(Card { geometry: rounded(place, 0.05 * INCH), fill: WHITE, line: Some(Stroke::plain("E2E8F0", 1.0)), body: simple(&Frame::even(12.0, "t"), "l", &lines) })
}

fn cameo(element: &Object) -> Card {
    let shape = element.part("cameoData").and_then(|data| data.text("shape"));
    let geometry = match shape {
        Some("circle") => "ellipse",
        Some("rect") => "rect",
        _ => "roundRect",
    };
    Card { geometry: preset(geometry), fill: INK, line: None, body: centred(&[("Camera".to_owned(), Look::plain("E2E8F0", 12.0))]) }
}

fn chip(place: &Place, label: String, look: Look) -> Card {
    Card { geometry: rounded(place, SOFT_RADIUS), fill: "F1F5F9", line: Some(Stroke::plain(EDGE, 1.0)), body: centred(&[(label, look)]) }
}

impl<'a> Page<'a> {
    fn card(&mut self, element: &Object, place: Place, card: Card, link: Option<String>) -> Drawn {
        let shape = Shape {
            identity: self.identity(element, link),
            geometry: card.geometry,
            fill: paint::solid(card.fill, 1.0),
            line: paint::line(card.line.as_ref()),
            body: card.body,
            ..Shape::default()
        };
        shape.drawn(&place)
    }

    fn plain_text(&mut self, element: &Object, place: Place, body: Body) -> Drawn {
        let shape = Shape { identity: self.identity(element, None), text_box: true, geometry: preset("rect"), fill: "<a:noFill/>".to_owned(), body, ..Shape::default() };
        shape.drawn(&place)
    }

    pub fn smart_art(&mut self, element: &'a Object, place: Place) -> Vec<Drawn> {
        const GAP: f64 = 0.12 * INCH;
        const PAD: f64 = 0.1 * INCH;
        let items = element.list("smartArtItems");
        let count = items.len() as f64;
        let width = ((place.w - PAD * 2.0 - GAP * (count - 1.0)) / count).max(1.0);
        items.iter().enumerate().map(|(index, item)| {
            let spot = Place::at(place.x + PAD + index as f64 * (width + GAP), place.y + PAD, width, (place.h - PAD * 2.0).max(1.0));
            let part = |name: &str| item.text(name).unwrap_or_default().to_owned();
            let lines = [(part("title"), Look::plain(WHITE, 16.0).bold()), (part("desc"), Look::plain(WHITE, 13.0))];
            let shape = Shape {
                identity: self.identity(element, None),
                geometry: rounded(&spot, ROUND_RADIUS),
                fill: paint::solid(&color(item.text("color"), DEFAULT_FILL), 1.0),
                line: paint::line(None),
                body: simple(&Frame::even(10.0, "t"), "l", &lines),
                ..Shape::default()
            };
            shape.drawn(&spot)
        }).collect()
    }

    pub fn code(&mut self, element: &'a Object, place: Place) -> Drawn {
        let source = element.filled("codeContent").or(element.text("text")).unwrap_or_default().to_owned();
        let body = simple(&Frame::even(10.0, "t"), "l", &[(source, Look::plain("E2E8F0", 12.0).face(MONO))]);
        self.card(element, place, Card { geometry: rounded(&place, SOFT_RADIUS), fill: DARK, line: None, body }, None)
    }

    pub fn formula(&mut self, element: &'a Object, place: Place) -> Drawn {
        let source = element.filled("mathFormula").or(element.text("text")).unwrap_or_default().to_owned();
        let size = element.float("fontSize").filter(|size| *size > 0.0).unwrap_or(22.0);
        let look = Look { italic: true, ..Look::plain(&color(element.text("color"), INK), size).face("Cambria Math") };
        self.plain_text(element, place, centred(&[(source, look)]))
    }

    pub fn zoom(&mut self, element: &'a Object, place: Place) -> Drawn {
        let title = element.filled("zoomSlideTitle").unwrap_or("Slide Zoom").to_owned();
        let link = self.slide_link(element.text("zoomSlideId")).map(|id| format!("<a:hlinkClick r:id=\"{id}\" action=\"ppaction://hlinksldjump\"/>"));
        self.card(element, place.upright(), chip(&place, title, Look::plain(INK, 14.0).bold()), link)
    }

    fn web_action(&mut self, url: &str) -> Option<String> {
        let id = self.relate_out("hyperlink", web_link(url)?);
        Some(format!("<a:hlinkClick r:id=\"{id}\"/>"))
    }

    pub fn online_video(&mut self, element: &'a Object, place: Place, url: &str) -> Drawn {
        let link = self.web_action(url);
        let body = centred(&[("▶ Video".to_owned(), Look::plain(WHITE, 20.0).bold())]);
        self.card(element, place, Card { geometry: preset("rect"), fill: "000000", line: None, body }, link)
    }

    pub fn online_audio(&mut self, element: &'a Object, place: Place, [url, name]: [&str; 2]) -> Drawn {
        let link = self.web_action(url);
        let label = format!("♪ {}", if name.is_empty() { "Âm thanh" } else { name });
        self.card(element, place, chip(&place, label, Look::plain(INK, 12.0)), link)
    }

    pub fn icon(&mut self, element: &'a Object, place: Place) -> Drawn {
        let label = element.filled("altText").or(element.filled("iconName")).unwrap_or("Biểu tượng").to_owned();
        let hex = color(element.text("fill").or(element.text("color")), INK);
        self.plain_text(element, place, centred(&[(label, Look::plain(&hex, 12.0))]))
    }

    fn attachment(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        let name = element.part("objectData")?.filled("name").unwrap_or("Tệp đính kèm").to_owned();
        let card = Card { geometry: preset("rect"), fill: "F8FAFC", line: Some(Stroke::plain(EDGE, 1.0)), body: centred(&[(name, Look::plain(INK, 11.0))]) };
        Some(self.card(element, place, card, None))
    }

    fn cube(&mut self, element: &'a Object, place: Place) -> Drawn {
        let model = element.part("model3d").and_then(|model| model.text("color"));
        let shape = Shape {
            identity: self.identity(element, None),
            geometry: preset("cube"),
            fill: paint::solid(&color(model, DEFAULT_FILL), 1.0),
            line: Stroke::plain(WHITE, 1.0).xml(),
            ..Shape::default()
        };
        shape.drawn(&place)
    }

    pub fn widget(&mut self, element: &'a Object, place: Place) -> Option<Drawn> {
        let card = match element.text("type")? {
            "countdown" => countdown(element, &place),
            "poll" => poll(element, &place)?,
            "cameo" => cameo(element),
            "object" => return self.attachment(element, place),
            "3d" => return Some(self.cube(element, place)),
            _ => return None,
        };
        Some(self.card(element, place, card, None))
    }
}

pub fn label(place: Place, identity: String, [align, value]: [&str; 2], look: &Look) -> String {
    let body = Body { plain: text::body(&Frame::even(0.0, "ctr"), &text::paragraph(align, &look.run(value), look)), math: None };
    Shape { identity, text_box: true, geometry: preset("rect"), fill: "<a:noFill/>".to_owned(), body, ..Shape::default() }.xml(&place)
}
