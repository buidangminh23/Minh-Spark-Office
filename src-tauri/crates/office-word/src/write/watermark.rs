use super::attrs::{color, Attrs};
use super::build::run;
use super::media::Picture;
use super::section::content_width;
use super::Writer;
use crate::read::{IMAGE_ID, TEXT_ID};
use crate::xml::Element;

const PT_PER_PX: f64 = 0.75;
const FIXED_UNIT: f64 = 65536.0;
const COLOR: &str = "0F172A";
const PLAIN_COLOR: &str = "C0C0C0";
const OPACITY: f64 = 0.15;
const IMAGE_OPACITY: f64 = 0.2;
const SIZE: f64 = 64.0;
const NATURAL_IMAGE: (f64, f64) = (400.0, 300.0);
const TEXT_SHARE: f64 = 0.95;
const IMAGE_SHARE: f64 = 0.7;
const PLACE: &str = "z-index:-251657216;mso-position-horizontal:center;mso-position-horizontal-relative:margin;mso-position-vertical:center;mso-position-vertical-relative:margin";
const SQUARE: &str = "21600,21600";
const TEXT_PATH: &str = "m@7,l@8,m@5,21600l@6,21600e";
const TEXT_FORMULAS: [&str; 14] = [
    "sum #0 0 10800", "prod #0 2 1", "sum 21600 0 @1", "sum 0 0 @2", "sum 21600 0 @3", "if @0 @3 0", "if @0 21600 @1", "if @0 0 @2", "if @0 @4 21600", "mid @5 @6", "mid @8 @5", "mid @7 @8", "mid @6 @7", "sum @6 0 @5",
];
const IMAGE_PATH: &str = "m@4@5l@4@11@9@11@9@5xe";
const IMAGE_FORMULAS: [&str; 12] = [
    "if lineDrawn pixelLineWidth 0", "sum @0 1 0", "sum 0 0 @1", "prod @2 1 2", "prod @3 21600 pixelWidth", "prod @3 21600 pixelHeight", "sum @0 0 1", "prod @6 1 2", "prod @7 21600 pixelWidth", "sum @8 21600 0",
    "prod @7 21600 pixelHeight", "sum @10 21600 0",
];

fn formulas(list: &[&str]) -> Element {
    Element::new("v:formulas").holding_all(list.iter().map(|formula| Element::new("v:f").with("eqn", formula)))
}

fn text_type() -> Element {
    let path = Element::new("v:path").with("textpathok", "t").with("o:connecttype", "custom").with("o:connectlocs", "@9,0;@10,10800;@11,21600;@12,10800").with("o:connectangles", "270,180,90,0");
    let handles = Element::new("v:handles").holding(Element::new("v:h").with("position", "#0,bottomRight").with("xrange", "6629,14971"));
    let lock = Element::new("o:lock").with("v:ext", "edit").with("text", "t").with("shapetype", "t");
    let out = Element::new("v:shapetype").with("id", "_x0000_t136").with("coordsize", SQUARE).with("o:spt", "136").with("adj", "10800").with("path", TEXT_PATH);
    out.holding(formulas(&TEXT_FORMULAS)).holding(path).holding(Element::new("v:textpath").with("on", "t").with("fitshape", "t")).holding(handles).holding(lock)
}

fn image_type() -> Element {
    let path = Element::new("v:path").with("o:extrusionok", "f").with("gradientshapeok", "t").with("o:connecttype", "rect");
    let lock = Element::new("o:lock").with("v:ext", "edit").with("aspectratio", "t");
    let out = Element::new("v:shapetype").with("id", "_x0000_t75").with("coordsize", SQUARE).with("o:spt", "75").with("o:preferrelative", "t").with("path", IMAGE_PATH).with("filled", "f").with("stroked", "f");
    out.holding(Element::new("v:stroke").with("joinstyle", "miter")).holding(formulas(&IMAGE_FORMULAS)).holding(path).holding(lock)
}

fn text_width(text: &str, size: f64) -> f64 {
    let share = |letter: char| match letter {
        ' ' => 0.3,
        letter if letter.is_uppercase() || letter.is_ascii_digit() => 0.68,
        _ => 0.55,
    };
    text.chars().map(share).sum::<f64>() * size
}

fn shape(id: &str, kind: &str, size: (f64, f64), options: Attrs<'_>) -> Element {
    let turn = if options.text("layout") == "horizontal" { "" } else { "rotation:325;" };
    let style = format!("position:absolute;margin-left:0;margin-top:0;width:{:.1}pt;height:{:.1}pt;{turn}{PLACE}", size.0 * PT_PER_PX, size.1 * PT_PER_PX);
    Element::new("v:shape").with("id", format!("{id}1")).with("o:spid", if kind == "136" { "_x0000_s2049" } else { "_x0000_s2050" }).with("type", format!("#_x0000_t{kind}")).with("style", style).with("o:allowincell", "f")
}

fn wrap() -> Element {
    Element::new("w10:wrap").with("anchorx", "margin").with("anchory", "margin")
}

fn text_shape(text: &str, options: Attrs<'_>, room: f64) -> Element {
    let size = options.given("size").unwrap_or(SIZE).round().clamp(8.0, 400.0);
    let natural = text_width(text, size);
    let scale = (room * TEXT_SHARE / natural.max(1.0)).min(1.0);
    let tint = options.shown("color").map_or_else(|| COLOR.to_owned(), |own| color(own).unwrap_or_else(|| PLAIN_COLOR.to_owned()));
    let opacity = options.given("opacity").unwrap_or(OPACITY).clamp(0.02, 1.0);
    let font = options.shown("font").unwrap_or("Arial").replace(['"', ';'], "");
    let path = Element::new("v:textpath").with("style", format!("font-family:\"{font}\";font-size:1pt")).with("string", text);
    let out = shape(TEXT_ID, "136", (natural * scale, size * scale), options).with("fillcolor", format!("#{tint}")).with("stroked", "f");
    out.holding(Element::new("v:fill").with("opacity", format!("{opacity:.2}"))).holding(path).holding(wrap())
}

impl Writer<'_> {
    pub fn watermarked(&self) -> bool {
        let options = Attrs(self.page.get("watermarkOptions"));
        if options.text("kind") == "image" { options.shown("image").is_some() } else { !self.page.text("watermark").trim().is_empty() }
    }

    fn image_shape(&mut self, options: Attrs<'_>, room: f64) -> Option<Element> {
        let picture = Picture::read(options.text("image"))?;
        let natural = picture.size().unwrap_or(NATURAL_IMAGE);
        let scale = (room * IMAGE_SHARE / natural.0.max(natural.1)).min(1.0);
        let target = self.media.store(picture);
        let opacity = options.given("opacity").unwrap_or(IMAGE_OPACITY).clamp(0.02, 1.0);
        let fixed = |share: f64| format!("{}f", (share * FIXED_UNIT).round());
        let data = Element::new("v:imagedata").with("r:id", self.links.add("image", &target)).with("o:title", "").with("gain", fixed(opacity)).with("blacklevel", fixed((1.0 - opacity) * 0.5));
        Some(shape(IMAGE_ID, "75", (natural.0 * scale, natural.1 * scale), options).holding(data).holding(wrap()))
    }

    pub fn watermark(&mut self) -> Option<Element> {
        if !self.watermarked() {
            return None;
        }
        let options = Attrs(self.page.get("watermarkOptions"));
        let room = content_width(self.page);
        let (kind, shape) = if options.text("kind") == "image" { (image_type(), self.image_shape(options, room)?) } else { (text_type(), text_shape(self.page.text("watermark").trim(), options, room)) };
        let look = Element::new("w:rPr").holding(Element::new("w:noProof"));
        Some(run(Some(look), [Element::new("w:pict").holding(kind).holding(shape)]))
    }
}
