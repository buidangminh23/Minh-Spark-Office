use super::attrs::Attrs;
use super::build::run;
use super::drawing::{offset, sized, wrap, Anchor, Holder, BASE_LAYER, GAP, LAYER_STEP};
use super::frame::Frame;
use super::media::Picture;
use super::Writer;
use crate::svg;
use crate::xml::Element;
use serde_json::Value;

const PICTURE: &str = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const VECTOR: &str = "http://schemas.microsoft.com/office/drawing/2016/SVG/main";
const VECTOR_ID: &str = "{96DAC541-7B7A-43D3-8B79-37D633B846F1}";
const BLANK: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const MISSING: (f64, f64) = (240.0, 160.0);
const DEGREE: f64 = 60_000.0;

enum Source {
    Kept(Picture),
    Linked(String, Option<(f64, f64)>),
}

fn source(text: &str) -> Option<Source> {
    let picture = Picture::read(text);
    if let Some(target) = svg::linked_target(text) {
        return Some(Source::Linked(target, picture.and_then(|picture| picture.size())));
    }
    if ["http://", "https://"].iter().any(|scheme| text.starts_with(scheme)) {
        return Some(Source::Linked(text.to_owned(), None));
    }
    picture.map(Source::Kept)
}

fn size_of(attrs: Attrs<'_>, natural: (f64, f64), room: f64) -> (f64, f64) {
    let percent = attrs.text("width").strip_suffix('%').and_then(super::attrs::leading_number).filter(|percent| *percent > 0.0);
    let ratio = natural.1 / natural.0;
    let own = attrs.given("width").filter(|width| percent.is_none() && *width > 0.0);
    let (mut width, mut height) = (own.unwrap_or(natural.0), attrs.number("height"));
    if height <= 0.0 {
        height = (width * ratio).round();
    }
    let goal = percent.map_or(width, |percent| (room * percent / 100.0).round()).min(room);
    if goal != width {
        height = (height * goal / width).round();
        width = goal;
    }
    (width.max(1.0), height.max(1.0))
}

fn side(align: &str) -> Element {
    Element::new("wp:positionH").with("relativeFrom", "margin").holding(Element::new("wp:align").saying(align))
}

fn anchor(attrs: Attrs<'_>, room: f64) -> Option<Anchor> {
    let align = attrs.text("align");
    let gaps = || vec![("distB".to_owned(), GAP.to_owned()), ("distL".to_owned(), GAP.to_owned()), ("distR".to_owned(), GAP.to_owned())];
    let kind = attrs.text("wrap");
    if !["square", "tight", "through", "topBottom", "behind", "front"].contains(&kind) {
        let across = ["left", "right"].contains(&align).then(|| side(align))?;
        return Some(Anchor { attrs: gaps(), across, down: offset("wp:positionV", "paragraph", 0.0), wrap: wrap("square"), spot: None });
    }
    let free = ["behind", "front"].contains(&kind);
    let share = match align {
        "right" if !free => 1.0,
        "center" if kind == "topBottom" => 0.5,
        _ => 0.0,
    };
    let mut own = if free { Vec::new() } else { gaps() };
    own.push(("relativeHeight".to_owned(), ((BASE_LAYER + attrs.number("zIndex").max(0.0) * LAYER_STEP) as i64).to_string()));
    own.push(("behindDoc".to_owned(), if kind == "behind" { "1" } else { "0" }.to_owned()));
    let across = offset("wp:positionH", "column", room * share + attrs.number("offsetX"));
    Some(Anchor { attrs: own, across, down: offset("wp:positionV", "paragraph", attrs.number("offsetY")), wrap: wrap(kind), spot: None })
}

fn shape(attrs: Attrs<'_>, size: (f64, f64)) -> Element {
    let mut frame = Element::new("a:xfrm");
    let angle = attrs.number("rotate");
    if angle != 0.0 {
        frame.set("rot", ((angle * DEGREE).round() as i64).to_string());
    }
    for name in ["flipH", "flipV"].into_iter().filter(|name| attrs.flag(name)) {
        frame.set(name, "1");
    }
    let frame = frame.holding(Element::new("a:off").with("x", "0").with("y", "0")).holding(sized("a:ext", size));
    Element::new("pic:spPr").holding(frame).holding(Element::new("a:prstGeom").with("prst", "rect").holding(Element::new("a:avLst")))
}

impl Writer<'_> {
    fn stored(&mut self, picture: Picture) -> String {
        let target = self.media.store(picture);
        self.links.add("image", &target)
    }

    pub fn blip(&mut self, picture: Picture) -> Element {
        if picture.kind != "svg" {
            return Element::new("a:blip").with("r:embed", self.stored(picture));
        }
        let vector = self.stored(picture);
        let plain = Picture::read(BLANK).map(|blank| self.stored(blank)).unwrap_or_default();
        let link = Element::new("asvg:svgBlip").with("xmlns:asvg", VECTOR).with("r:embed", vector);
        let extension = Element::new("a:ext").with("uri", VECTOR_ID).holding(link);
        Element::new("a:blip").with("r:embed", plain).holding(Element::new("a:extLst").holding(extension))
    }

    pub fn linked_blip(&mut self, target: &str) -> Element {
        Element::new("a:blip").with("r:link", self.links.outside("image", target))
    }

    pub fn image(&mut self, node: &Value, frame: &Frame) -> Option<Element> {
        let attrs = Attrs::of(node);
        let (blip, natural) = match source(attrs.text("src"))? {
            Source::Kept(picture) => {
                let natural = picture.size();
                (self.blip(picture), natural)
            }
            Source::Linked(target, natural) => (self.linked_blip(&target), natural),
        };
        let size = size_of(attrs, natural.unwrap_or(MISSING), frame.width);
        let id = self.drawing_id();
        let name = attrs.shown("name").map_or_else(|| format!("Picture {id}"), str::to_owned);
        let info = Element::new("pic:nvPicPr").holding(Element::new("pic:cNvPr").with("id", id.to_string()).with("name", &name)).holding(Element::new("pic:cNvPicPr"));
        let fill = Element::new("pic:blipFill").holding(blip).holding(Element::new("a:stretch").holding(Element::new("a:fillRect")));
        let picture = Element::new("pic:pic").holding(info).holding(fill).holding(shape(attrs, size));
        let holder = Holder { size, id, name: &name, alt: attrs.text("alt"), anchor: anchor(attrs, (frame.width - size.0).max(0.0)) };
        Some(run(None, [holder.drawing(PICTURE, picture)]))
    }
}
