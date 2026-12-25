use crate::units::EMU_PER_PX;
use crate::xml::Element;

pub const BASE_LAYER: f64 = 251_658_240.0;
pub const LAYER_STEP: f64 = 1024.0;
pub const GAP: &str = "91440";
const ANCHOR: [(&str, &str); 10] = [
    ("distT", "0"), ("distB", "0"), ("distL", "0"), ("distR", "0"), ("simplePos", "0"), ("relativeHeight", "251658240"), ("behindDoc", "0"), ("locked", "0"), ("layoutInCell", "1"), ("allowOverlap", "1"),
];

#[derive(Debug, Default)]
pub struct Anchor {
    pub attrs: Vec<(String, String)>,
    pub spot: Option<Element>,
    pub across: Element,
    pub down: Element,
    pub wrap: Element,
}

#[derive(Debug)]
pub struct Holder<'a> {
    pub size: (f64, f64),
    pub id: usize,
    pub name: &'a str,
    pub alt: &'a str,
    pub anchor: Option<Anchor>,
}

pub fn emu(px: f64) -> String {
    ((px * EMU_PER_PX).round() as i64).to_string()
}

pub fn sized(name: &str, size: (f64, f64)) -> Element {
    Element::new(name).with("cx", emu(size.0.max(0.0))).with("cy", emu(size.1.max(0.0)))
}

pub fn offset(name: &str, from: &str, px: f64) -> Element {
    Element::new(name).with("relativeFrom", from).holding(Element::new("wp:posOffset").saying(&emu(px)))
}

pub fn wrap(kind: &str) -> Element {
    match kind {
        "square" | "tight" | "through" => Element::new("wp:wrapSquare").with("wrapText", "bothSides"),
        "topBottom" => Element::new("wp:wrapTopAndBottom"),
        _ => Element::new("wp:wrapNone"),
    }
}

impl Anchor {
    fn attributes(&self) -> Vec<(&str, &str)> {
        let own = |name: &str| self.attrs.iter().find(|entry| entry.0 == name).map(|entry| entry.1.as_str());
        ANCHOR.iter().map(|(name, value)| (*name, own(name).unwrap_or(value))).collect()
    }
}

impl Holder<'_> {
    fn info(&self) -> Element {
        let info = Element::new("wp:docPr").with("id", self.id.to_string()).with("name", self.name);
        if self.alt.is_empty() { info } else { info.with("descr", self.alt) }
    }

    pub fn drawing(self, uri: &str, graphic: Element) -> Element {
        let extent = sized("wp:extent", self.size);
        let effect = ["l", "t", "r", "b"].iter().fold(Element::new("wp:effectExtent"), |out, side| out.with(side, "0"));
        let data = Element::new("a:graphic").holding(Element::new("a:graphicData").with("uri", uri).holding(graphic));
        let tail = [self.info(), Element::new("wp:cNvGraphicFramePr"), data];
        let held = match self.anchor {
            None => ["distT", "distB", "distL", "distR"].iter().fold(Element::new("wp:inline"), |out, side| out.with(side, "0")).holding(extent).holding(effect),
            Some(anchor) => {
                let outer = anchor.attributes().into_iter().fold(Element::new("wp:anchor"), |out, (name, value)| out.with(name, value));
                let spot = anchor.spot.unwrap_or_else(|| Element::new("wp:simplePos").with("x", "0").with("y", "0"));
                outer.holding_all([spot, anchor.across, anchor.down, extent, effect, anchor.wrap])
            }
        };
        Element::new("w:drawing").holding(held.holding_all(tail))
    }
}
