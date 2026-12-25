use super::comments::Writers;
use super::files::Files;
use super::text::DEFAULT_DATE;
use super::timing::Player;
use crate::js::{Lookup, Object};
use crate::links::safe_url;
use crate::rels::Rels;
use crate::sizes::{self, Aspect};
use crate::xml::escape_attribute;
use chrono::{DateTime, Datelike, Local, Timelike};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::BTreeMap;

pub const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const LINK_COLOR: &str = "<a:extLst><a:ext uri=\"{A12FA001-AC4F-418D-AE19-62706E023703}\"><ahyp:hlinkClr xmlns:ahyp=\"http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor\" val=\"tx\"/></a:ext></a:extLst>";
const WEEKDAYS: [&str; 7] = ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const TOKENS: [&str; 11] = ["EEEE", "MMMM", "yyyy", "yy", "MM", "dd", "HH", "mm", "ss", "M", "d"];
const JUMPS: [(&str, &str); 5] = [("next", "nextslide"), ("prev", "previousslide"), ("first", "firstslide"), ("last", "lastslide"), ("end", "endshow")];

pub struct Deck<'a> {
    pub presentation: &'a Object,
    pub slides: Vec<&'a Object>,
    pub aspect: &'static Aspect,
    pub now: DateTime<Local>,
    pub files: RefCell<Files>,
    pub writers: RefCell<Writers>,
}

pub struct Page<'a> {
    pub deck: &'a Deck<'a>,
    pub index: usize,
    pub slide: &'a Object,
    pub rels: Rels,
    pub shapes: BTreeMap<String, Vec<u32>>,
    pub marks: BTreeMap<String, u32>,
    pub players: Vec<Player<'a>>,
    last_id: u32,
}

fn token(now: &DateTime<Local>, name: &str) -> String {
    match name {
        "EEEE" => WEEKDAYS[now.weekday().num_days_from_sunday() as usize].to_owned(),
        "MMMM" => format!("tháng {}", now.month()),
        "yyyy" => format!("{:04}", now.year()),
        "yy" => format!("{:02}", now.year().rem_euclid(100)),
        "MM" => format!("{:02}", now.month()),
        "dd" => format!("{:02}", now.day()),
        "HH" => format!("{:02}", now.hour()),
        "mm" => format!("{:02}", now.minute()),
        "ss" => format!("{:02}", now.second()),
        "M" => now.month().to_string(),
        _ => now.day().to_string(),
    }
}

pub fn date_text(now: &DateTime<Local>, format: &str) -> String {
    let (mut text, mut rest) = (String::new(), format);
    while let Some(first) = rest.chars().next() {
        if let Some(name) = TOKENS.iter().find(|name| rest.starts_with(**name)) {
            text += &token(now, name);
            rest = &rest[name.len()..];
        } else {
            text.push(first);
            rest = &rest[first.len_utf8()..];
        }
    }
    text
}

impl<'a> Deck<'a> {
    pub fn new(presentation: &'a Object) -> Self {
        Self {
            presentation,
            slides: presentation.list("slides").iter().filter_map(Value::as_object).collect(),
            aspect: sizes::named(presentation.text("aspectRatio")),
            now: Local::now(),
            files: RefCell::default(),
            writers: RefCell::default(),
        }
    }

    pub fn size(&self) -> [f64; 2] {
        const POINTS: f64 = 72.0;
        [self.aspect.inches * POINTS, sizes::HEIGHT]
    }

    pub fn date_text(&self, format: &str) -> String {
        date_text(&self.now, if format.is_empty() { DEFAULT_DATE } else { format })
    }

    pub fn position(&self, slide: Option<&str>) -> Option<usize> {
        let id = slide?;
        self.slides.iter().position(|slide| slide.text("id") == Some(id))
    }
}

impl<'a> Page<'a> {
    pub fn new(deck: &'a Deck<'a>, index: usize, slide: &'a Object) -> Self {
        Self { deck, index, slide, rels: Rels::default(), shapes: BTreeMap::new(), marks: BTreeMap::new(), players: Vec::new(), last_id: 1 }
    }

    pub fn number(&self) -> usize {
        self.index + 1
    }

    pub fn latest_id(&self) -> u32 {
        self.last_id
    }

    pub fn next_id(&mut self) -> u32 {
        self.last_id += 1;
        self.last_id
    }

    pub fn relate(&mut self, kind: &str, target: &str) -> String {
        self.rels.add(&format!("{OFFICE}/{kind}"), target)
    }

    pub fn relate_out(&mut self, kind: &str, target: &str) -> String {
        self.rels.add_external(&format!("{OFFICE}/{kind}"), target)
    }

    pub fn slide_link(&mut self, slide: Option<&str>) -> Option<String> {
        let index = self.deck.position(slide)?;
        Some(self.relate("slide", &format!("slide{}.xml", index + 1)))
    }

    pub fn text_link(&mut self, link: &Object, colored: bool) -> String {
        let url = link.text("url").and_then(safe_url);
        let (id, action) = match url {
            Some(url) => (self.relate_out("hyperlink", url), ""),
            None => match self.slide_link(link.text("slideId")) {
                Some(id) => (id, " action=\"ppaction://hlinksldjump\""),
                None => return String::new(),
            },
        };
        let tooltip = link.filled("tooltip").map(|text| format!(" tooltip=\"{}\"", escape_attribute(text))).unwrap_or_default();
        format!("<a:hlinkClick r:id=\"{id}\"{action}{tooltip}>{}</a:hlinkClick>", if colored { LINK_COLOR } else { "" })
    }

    fn element_link(&mut self, link: &Object) -> Option<String> {
        let kind = link.text("kind")?;
        let (id, action) = if let Some((_, jump)) = JUMPS.iter().find(|(name, _)| *name == kind) {
            (String::new(), format!(" action=\"ppaction://hlinkshowjump?jump={jump}\""))
        } else if kind == "slide" {
            (self.slide_link(link.text("slideId"))?, " action=\"ppaction://hlinksldjump\"".to_owned())
        } else {
            let typed = link.text("url")?.trim();
            let bare_mail = kind == "email" && !typed.to_ascii_lowercase().starts_with("mailto:");
            let url = if bare_mail { format!("mailto:{typed}") } else { typed.to_owned() };
            (self.relate_out("hyperlink", safe_url(&url)?), String::new())
        };
        let tag = if link.text("trigger") == Some("hover") { "a:hlinkHover" } else { "a:hlinkClick" };
        let tooltip = link.filled("tooltip").map(|text| format!(" tooltip=\"{}\"", escape_attribute(text))).unwrap_or_default();
        Some(format!("<{tag} r:id=\"{id}\"{action}{tooltip}/>"))
    }

    pub fn identity(&mut self, element: &Object, own_link: Option<String>) -> String {
        let id = self.next_id();
        if let Some(element) = element.text("id") {
            self.shapes.entry(element.to_owned()).or_default().push(id);
            self.marks.entry(element.to_owned()).or_insert(id);
        }
        let name = element.filled("name").map_or_else(|| format!("Shape {id}"), str::to_owned);
        let alt = element.text("altText").or_else(|| element.text("alt")).filter(|alt| !alt.is_empty());
        let alt = alt.map(|alt| format!(" descr=\"{}\"", escape_attribute(alt))).unwrap_or_default();
        let hidden = if element.flag("hidden") { " hidden=\"1\"" } else { "" };
        let link = element.part("link").and_then(|link| self.element_link(link)).or(own_link).unwrap_or_default();
        format!("<p:cNvPr id=\"{id}\" name=\"{}\"{alt}{hidden}>{link}</p:cNvPr>", escape_attribute(&name))
    }

    pub fn anonymous(&mut self, name: &str) -> String {
        let id = self.next_id();
        format!("<p:cNvPr id=\"{id}\" name=\"{} {id}\"/>", escape_attribute(name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn dates_follow_the_web_formats() {
        let now = Local.with_ymd_and_hms(2026, 12, 5, 7, 8, 9).single().expect("time");
        assert_eq!(date_text(&now, "EEEE, dd MMMM yyyy"), "Thứ Bảy, 05 tháng 12 2026");
        assert_eq!(date_text(&now, "d/M/yy HH:mm:ss"), "5/12/26 07:08:09");
    }
}
