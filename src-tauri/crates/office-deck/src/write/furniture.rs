use super::cards::label;
use super::files;
use super::page::Page;
use super::paint;
use super::pictures::Picture;
use super::place::Place;
use super::run::{font_face, Look};
use super::shapes::{preset, Shape};
use super::text::{self, body, date_field, number_field, Body, Frame, DEFAULT_DATE};
use crate::css;
use crate::js::{Lookup, Object};
use serde_json::Value;

const MUTED: &str = "64748B";
const FAINT: &str = "94A3B8";
const ACCENT: &str = "D83B01";
const EDGE: f64 = 24.0;
const ROW: f64 = 20.0;
const RISE: f64 = 28.0;
const LOGO: [f64; 2] = [120.0, 28.0];
const LOGO_TOP: f64 = 10.0;
const WATERMARK: &str = "MinhWatermark";
const TILT: f64 = 325.0;
const PICTURE_SHARE: f64 = 0.7;
const DATE: &str = "<p:ph type=\"dt\" sz=\"half\" idx=\"10\"/>";
const FOOTER: &str = "<p:ph type=\"ftr\" sz=\"quarter\" idx=\"11\"/>";
const NUMBER: &str = "<p:ph type=\"sldNum\" sz=\"quarter\" idx=\"12\"/>";

struct Slot<'t> {
    name: &'t str,
    placeholder: &'static str,
    place: Place,
    align: &'t str,
}

fn slot_xml(page: &mut Page, slot: &Slot, runs: &str, look: &Look) -> String {
    let body = Body { plain: body(&Frame::even(0.0, "ctr"), &text::paragraph(slot.align, runs, look)), math: None };
    let shape = Shape { identity: page.anonymous(slot.name), placeholder: slot.placeholder, geometry: preset("rect"), fill: "<a:noFill/>".to_owned(), body, ..Shape::default() };
    shape.xml(&slot.place)
}

fn estimated_width(text: &str, size: f64) -> f64 {
    let unit = |character: char| match character {
        _ if character.is_uppercase() || character.is_ascii_digit() => 0.68,
        _ if character.is_whitespace() => 0.3,
        _ => 0.55,
    };
    text.chars().map(unit).sum::<f64>() * size
}

impl<'a> Page<'a> {
    pub fn furniture(&mut self) -> String {
        let presentation = self.deck.presentation;
        let master = presentation.part("slideMaster").filter(|master| master.flag("enabled"));
        let settings = self.slide.part("headerFooter").or_else(|| presentation.part("headerFooter"));
        let on_title = settings.is_some_and(|settings| settings.flag("hideOnTitle")) && self.slide.text("layout") == Some("title");
        if self.slide.flag("hideBackgroundGraphics") || on_title {
            return String::new();
        }
        let mut xml = master.and_then(|master| master.filled("headerText")).map(|text| self.header(text)).unwrap_or_default();
        let date = settings.filter(|settings| settings.flag("showDate"));
        let dated = date.and_then(|settings| self.date(settings));
        let footer = match settings.filter(|settings| settings.flag("showFooter")) {
            Some(settings) => settings.filled("footerText"),
            None => master.and_then(|master| master.filled("footerText")),
        };
        xml += &footer.map(|text| self.footer(text, dated.is_some())).unwrap_or_default();
        xml += &master.and_then(|master| self.logo(master.filled("logoUrl")?)).unwrap_or_default();
        xml += &dated.unwrap_or_default();
        let numbered = settings.and_then(|settings| settings.get("showSlideNumber")?.as_bool()).unwrap_or_else(|| master.is_some_and(|master| master.flag("showSlideNumber")));
        xml + &if numbered { self.slide_number() } else { String::new() }
    }

    fn row(&self) -> f64 {
        self.deck.size()[1] - RISE
    }

    fn header(&mut self, value: &str) -> String {
        let place = Place::at(EDGE, 8.0, self.deck.size()[0] - EDGE * 2.0, ROW);
        let identity = self.anonymous("Text");
        label(place, identity, ["l", value], &Look::plain(MUTED, 11.0).bold())
    }

    fn footer(&mut self, value: &str, centred: bool) -> String {
        const MARGINS: f64 = 94.0;
        let width = self.deck.size()[0];
        let (x, w, align) = if centred { (width * 0.35, width * 0.3, "ctr") } else { (EDGE, width - MARGINS, "l") };
        let look = Look::plain(FAINT, 10.0);
        let slot = Slot { name: "Footer Placeholder", placeholder: FOOTER, place: Place::at(x, self.row(), w, ROW), align };
        slot_xml(self, &slot, &look.run(value), &look)
    }

    fn date(&mut self, settings: &Object) -> Option<String> {
        let look = Look::plain(MUTED, 10.0);
        let runs = if settings.text("dateMode") == Some("fixed") {
            look.run(settings.filled("fixedDate")?)
        } else {
            let format = settings.filled("dateFormat").unwrap_or(DEFAULT_DATE);
            date_field(Some(format), &look, &self.deck.date_text(format))
        };
        let width = self.deck.size()[0];
        let slot = Slot { name: "Date Placeholder", placeholder: DATE, place: Place::at(width * 0.04, self.row(), width * 0.3, ROW), align: "l" };
        Some(slot_xml(self, &slot, &runs, &look))
    }

    fn slide_number(&mut self) -> String {
        let look = Look::plain(ACCENT, 11.0).bold();
        let runs = look.run("Trang ") + &number_field(&look, &self.number().to_string());
        let slot = Slot { name: "Slide Number Placeholder", placeholder: NUMBER, place: Place::at(self.deck.size()[0] - 104.0, self.row(), 80.0, ROW), align: "r" };
        slot_xml(self, &slot, &runs, &look)
    }

    fn logo(&mut self, url: &str) -> Option<String> {
        let (blip, bytes) = self.blip(url, 1.0)?;
        let [w, h] = files::fit(files::size(&bytes).unwrap_or(LOGO), LOGO);
        let place = Place::at(self.deck.size()[0] - EDGE - w, LOGO_TOP, w, h);
        Some(self.still("Picture", blip, &place))
    }

    fn still(&mut self, name: &str, blip: String, place: &Place) -> String {
        let identity = self.anonymous(name);
        Picture { identity, properties: String::new(), blip, sides: [0.0; 4], geometry: preset("rect"), effects: String::new() }.xml(place)
    }

    pub fn watermark(&mut self) -> Option<String> {
        const OPACITY: f64 = 0.15;
        let mark = self.deck.presentation.part("watermark").filter(|mark| mark.get("enabled") == Some(&Value::Bool(true)))?;
        let opacity = mark.float("opacity").unwrap_or(OPACITY).clamp(0.02, 1.0);
        let rotation = if mark.text("layout") == Some("horizontal") { 0.0 } else { TILT };
        let [width, height] = self.deck.size();
        let page = Place { rotation, ..Place::at(0.0, 0.0, width, height) };
        if mark.text("kind") == Some("image") {
            let (blip, bytes) = self.blip(mark.filled("image")?, opacity)?;
            let [w, h] = files::fit(files::size(&bytes).unwrap_or([4.0, 3.0]), [width * PICTURE_SHARE, height * PICTURE_SHARE]);
            return Some(self.still(WATERMARK, blip, &page.centred(w, h)));
        }
        let shown = mark.text("text").map(str::trim).filter(|text| !text.is_empty())?;
        let size = mark.float("size").filter(|size| *size > 0.0).unwrap_or(48.0);
        let hex = mark.text("color").and_then(css::parse).unwrap_or_else(|| MUTED.to_owned());
        let look = Look { paint: paint::solid(&hex, opacity), ..Look::plain(MUTED, size).bold().face(&font_face(mark.text("font"))) };
        let wide = (estimated_width(shown, size) * 1.1 + 14.4).min(width);
        let identity = self.anonymous(WATERMARK);
        Some(label(page.centred(wide, size * 1.4), identity, ["ctr", shown], &look))
    }
}
