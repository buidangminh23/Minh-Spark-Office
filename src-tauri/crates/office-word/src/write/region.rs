use super::attrs::Attrs;
use super::build::{field, paragraph, pieces, run, twips, valued};
use super::order::{ordered, PARAGRAPH};
use super::run::sized;
use super::section::content_width;
use super::watermark::watermarked;
use super::Writer;
use crate::xml::Element;

const COLOR: &str = "6B7280";
const SIZE: i64 = 18;
const SLOTS: usize = 3;
const GAP: &str = "  ";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Zone {
    Header,
    Footer,
}

impl Zone {
    pub fn name(self) -> &'static str {
        if self == Self::Header { "header" } else { "footer" }
    }

    pub fn root(self) -> &'static str {
        if self == Self::Header { "w:hdr" } else { "w:ftr" }
    }

    pub fn tag(self) -> &'static str {
        if self == Self::Header { "w:headerReference" } else { "w:footerReference" }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Area<'a> {
    pub zone: Zone,
    pub kind: &'static str,
    pub text: &'a str,
    pub number: Option<usize>,
}

impl Area<'_> {
    pub fn is_filled(&self, page: Attrs<'_>) -> bool {
        !self.text.is_empty() || self.number.is_some() || (self.zone == Zone::Header && watermarked(page))
    }
}

pub fn areas(page: Attrs<'_>) -> Vec<Area<'_>> {
    let mut out = Vec::new();
    for zone in [Zone::Header, Zone::Footer] {
        let number = number_of(page, zone);
        for (kind, suffix, shown) in [("default", "", true), ("first", "First", page.flag("differentFirstPage")), ("even", "Even", page.flag("differentOddEven"))] {
            let area = Area { zone, kind, text: page.text(&format!("{}{suffix}", zone.name())), number: number.filter(|_| kind != "first") };
            if shown && (kind != "default" || area.is_filled(page)) {
                out.push(area);
            }
        }
    }
    out
}

pub fn number_of(page: Attrs<'_>, zone: Zone) -> Option<usize> {
    let position = page.shown("pageNumberPosition").unwrap_or("bottom-right");
    let (own, side) = position.split_once('-').unwrap_or(("bottom", position));
    let here = if zone == Zone::Header { "top" } else { "bottom" };
    (page.flag("pageNumbers") && own == here).then_some(match side {
        "left" => 0,
        "center" => 1,
        _ => 2,
    })
}

fn number_text(format: &str) -> &'static str {
    match format {
        "plain" | "roman" => "{page}",
        "page" => "Trang {page}",
        "dash" => "– {page} –",
        _ => "Trang {page} / {pages}",
    }
}

fn today(now: i64) -> String {
    let date = crate::time::iso(now);
    let mut parts = date[..10].split('-').map(|part| part.trim_start_matches('0'));
    let (year, month, day) = (parts.next(), parts.next(), parts.next());
    [day, month, year].into_iter().flatten().collect::<Vec<_>>().join("/")
}

impl Writer<'_> {
    fn tokens(&self, text: &str) -> Vec<Element> {
        let text = text.replace("{title}", self.title).replace("{date}", &today(self.now));
        let look = Element::new("w:rPr").holding(valued("w:color", COLOR)).holding_all(sized(SIZE));
        let mut out = Vec::new();
        let mut rest = text.as_str();
        while !rest.is_empty() {
            let found = [("{page}", "PAGE"), ("{pages}", "NUMPAGES")].into_iter().filter_map(|token| Some((rest.find(token.0)?, token))).min();
            let end = found.map_or(rest.len(), |found| found.0);
            if end > 0 {
                out.push(run(Some(look.clone()), pieces(&rest[..end], false)));
            }
            let Some((_, token)) = found else { break };
            out.extend(field(token.1, "1", Some(&look)));
            rest = &rest[end + token.0.len()..];
        }
        out
    }

    fn line(&self, text: &str, number: Option<usize>) -> Element {
        let mut slots: Vec<String> = text.splitn(SLOTS, '\t').map(str::to_owned).collect();
        slots.resize(SLOTS, String::new());
        if let Some(at) = number {
            let own = number_text(self.page.text("pageNumberFormat"));
            slots[at] = if slots[at].is_empty() { own.to_owned() } else { format!("{}{GAP}{own}", slots[at]) };
        }
        let width = twips(content_width(self.page));
        let stop = |kind: &str, at: i64| valued("w:tab", kind).with("w:pos", at.to_string());
        let tabs = Element::new("w:tabs").holding(stop("center", width / 2)).holding(stop("right", width));
        let spacing = Element::new("w:spacing").with("w:before", "0").with("w:after", "0");
        paragraph(ordered("w:pPr", [tabs, spacing], PARAGRAPH), self.tokens(&slots.join("\t")))
    }

    pub fn region(&mut self, zone: Zone, text: &str, number: Option<usize>) -> String {
        let outer = std::mem::take(&mut self.links);
        let mut line = self.line(text, number);
        if zone == Zone::Header {
            line.children.extend(self.watermark().into_iter().map(crate::xml::Node::Element));
        }
        let links = std::mem::replace(&mut self.links, outer);
        let name = self.files.fresh(zone.name());
        self.files.add(&name, super::parts::rooted(zone.root()).holding(line), (!links.is_empty()).then_some(links));
        self.links.add(zone.name(), &format!("{name}.xml"))
    }
}
