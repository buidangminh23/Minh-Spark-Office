use crate::color::{self, from_hex, Rgba, FULL_CIRCLE, PERCENT};
use crate::js;
use crate::xml::Node;
use std::collections::BTreeMap;

pub const EMU_PER_POINT: f64 = 12_700.0;
const DEFAULT_COLORS: [(&str, &str); 12] = [
    ("dk1", "000000"),
    ("lt1", "FFFFFF"),
    ("dk2", "44546A"),
    ("lt2", "E7E6E6"),
    ("accent1", "4472C4"),
    ("accent2", "ED7D31"),
    ("accent3", "A5A5A5"),
    ("accent4", "FFC000"),
    ("accent5", "5B9BD5"),
    ("accent6", "70AD47"),
    ("hlink", "0563C1"),
    ("folHlink", "954F72"),
];
const DEFAULT_MAP: [(&str, &str); 4] = [("bg1", "lt1"), ("tx1", "dk1"), ("bg2", "lt2"), ("tx2", "dk2")];

pub type Names = BTreeMap<String, String>;

#[derive(Clone, Debug)]
pub struct Theme {
    pub colors: Names,
    pub major_font: String,
    pub minor_font: String,
    pub line_widths: Vec<f64>,
}

impl Default for Theme {
    fn default() -> Self {
        Self { colors: names(&DEFAULT_COLORS), major_font: "Calibri Light".into(), minor_font: "Calibri".into(), line_widths: vec![0.5, 1.0, 1.5] }
    }
}

fn names(pairs: &[(&str, &str)]) -> Names {
    pairs.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect()
}

pub fn default_map() -> Names {
    names(&DEFAULT_MAP)
}

impl Theme {
    pub fn read(root: Option<&Node>) -> Self {
        let mut theme = Self::default();
        let Some(root) = root else { return theme };
        let Some(scheme) = root.first("a:clrScheme") else { return theme };
        for entry in &scheme.children {
            let Some(value) = entry.children.first() else { continue };
            let shown = value.attr("val").filter(|value| from_hex(value).is_some()).or(value.attr("lastClr"));
            if let Some(shown) = shown {
                theme.colors.insert(entry.local().to_owned(), shown.to_uppercase());
            }
        }
        theme.read_styles(root);
        theme
    }

    fn read_styles(&mut self, root: &Node) {
        if let Some(fonts) = root.first("a:fontScheme") {
            let face = |kind: &str| fonts.path(&[kind, "a:latin"])?.attr("typeface").filter(|face| !face.is_empty()).map(str::to_owned);
            self.major_font = face("a:majorFont").unwrap_or_else(|| self.major_font.clone());
            self.minor_font = face("a:minorFont").unwrap_or_else(|| self.minor_font.clone());
        }
        let width = |node: &Node| js::parse_int(node.attr("w").unwrap_or("12700")).unwrap_or(EMU_PER_POINT) / EMU_PER_POINT;
        let widths: Vec<f64> = root.first("a:lnStyleLst").map(|list| list.named("a:ln").map(width).collect()).unwrap_or_default();
        if !widths.is_empty() {
            self.line_widths = widths;
        }
    }
}

#[derive(Clone, Copy)]
pub struct Palette<'a> {
    pub theme: &'a Theme,
    pub map: &'a Names,
    pub placeholder: Option<Rgba>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Fill {
    None,
    Solid(Rgba),
    Gradient(String),
    Picture(String),
}

#[derive(Clone, Debug, Default)]
pub struct Line {
    pub color: Option<Rgba>,
    pub width: Option<f64>,
    pub dash: Option<&'static str>,
    pub head: bool,
    pub tail: bool,
    pub none: bool,
}

impl<'a> Palette<'a> {
    pub fn with_placeholder(self, placeholder: Option<Rgba>) -> Self {
        Self { placeholder, ..self }
    }

    pub fn color_in(&self, parent: Option<&Node>) -> Option<Rgba> {
        self.color(parent?.children.iter().find(|node| node.name.ends_with("Clr"))?)
    }

    pub fn color(&self, node: &Node) -> Option<Rgba> {
        let is_placeholder = node.attr("val") == Some("phClr");
        let base = if is_placeholder && node.local() == "schemeClr" { self.placeholder? } else { Rgba { rgb: self.base(node)?, alpha: 1.0 } };
        let Rgba { mut rgb, mut alpha } = base;
        for modifier in &node.children {
            let amount = js::parse_int(modifier.attr("val").unwrap_or("100000")).unwrap_or(PERCENT) / PERCENT;
            match modifier.local() {
                "alpha" if !is_placeholder => alpha = amount,
                "alpha" | "alphaMod" => alpha *= amount,
                "alphaOff" => alpha = (alpha + amount).clamp(0.0, 1.0),
                name => rgb = color::modify(rgb, name, modifier.attr("val")),
            }
        }
        Some(Rgba { rgb: color::whole(rgb), alpha })
    }

    fn base(&self, node: &Node) -> Option<color::Rgb> {
        let value = node.attr("val").unwrap_or_default();
        let part = |name: &str, whole: f64| js::parse_int(node.attr(name).unwrap_or("0")).unwrap_or(0.0) / whole;
        match node.local() {
            "srgbClr" => from_hex(value),
            "sysClr" => from_hex(node.attr("lastClr").unwrap_or(if value == "window" { "FFFFFF" } else { "000000" })),
            "prstClr" => Some(color::preset(value)),
            "scrgbClr" => Some(color::whole(color::gamma(["r", "g", "b"].map(|name| part(name, PERCENT) * 255.0)))),
            "hslClr" => Some(color::whole(color::from_hsl([part("hue", FULL_CIRCLE), part("sat", PERCENT), part("lum", PERCENT)]))),
            "schemeClr" => from_hex(self.theme.colors.get(self.map.get(value).map_or(value, String::as_str))?),
            _ => None,
        }
    }

    pub fn fill(&self, container: Option<&Node>) -> Option<Fill> {
        for node in &container?.children {
            match node.local() {
                "noFill" => return Some(Fill::None),
                "solidFill" => return self.color_in(Some(node)).map(Fill::Solid),
                "gradFill" => return self.gradient(node),
                "blipFill" => return node.child("a:blip")?.attr("r:embed").filter(|id| !id.is_empty()).map(|id| Fill::Picture(id.to_owned())),
                "pattFill" => return self.color_in(node.child("a:fgClr")).map(Fill::Solid),
                _ => {}
            }
        }
        None
    }

    fn gradient(&self, node: &Node) -> Option<Fill> {
        const RIGHT_ANGLE: f64 = 90.0;
        let list = node.child("a:gsLst")?;
        let position = |stop: &Node| js::parse_int(stop.attr("pos").unwrap_or("0")).unwrap_or(0.0) / 1000.0;
        let mut stops: Vec<(f64, Rgba)> = list.named("a:gs").filter_map(|stop| Some((position(stop), self.color_in(Some(stop))?))).collect();
        stops.sort_by(|a, b| a.0.total_cmp(&b.0));
        if stops.len() < 2 {
            return stops.first().map(|(_, color)| Fill::Solid(*color));
        }
        let shown: Vec<String> = stops.iter().map(|(at, color)| format!("{} {}%", color.css(), js::text_of(js::round(*at)))).collect();
        let shown = shown.join(", ");
        if node.child("a:path").is_some() {
            return Some(Fill::Gradient(format!("radial-gradient(circle, {shown})")));
        }
        let angle = node.child("a:lin").and_then(|line| line.attr("ang")).unwrap_or("5400000");
        let degrees = js::round(js::parse_int(angle).unwrap_or(0.0) / 60_000.0 + RIGHT_ANGLE) % 360.0;
        Some(Fill::Gradient(format!("linear-gradient({}deg, {shown})", js::text_of(degrees))))
    }

    pub fn line(&self, node: Option<&Node>) -> Option<Line> {
        let node = node?;
        let fill = self.fill(Some(node));
        let dash = node.child("a:prstDash").and_then(|dash| dash.attr("val")).unwrap_or_default().to_ascii_lowercase();
        let end = |name: &str| node.child(name).and_then(|end| end.attr("type")).is_some_and(|kind| kind != "none");
        Some(Line {
            color: if let Some(Fill::Solid(color)) = fill { Some(color) } else { None },
            width: node.attr("w").and_then(js::parse_int).map(|width| width / EMU_PER_POINT),
            dash: if dash.contains("dot") { Some("dotted") } else { dash.contains("dash").then_some("dashed") },
            head: end("a:headEnd"),
            tail: end("a:tailEnd"),
            none: fill == Some(Fill::None),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    #[test]
    fn scheme_colours_follow_the_map_and_transforms() {
        let (theme, map) = (Theme::default(), default_map());
        let palette = Palette { theme: &theme, map: &map, placeholder: None };
        let root = parse("<a:solidFill><a:schemeClr val=\"tx2\"><a:alpha val=\"50000\"/></a:schemeClr></a:solidFill>").expect("xml");
        assert_eq!(palette.fill(Some(&root)), Some(Fill::Solid(Rgba { rgb: [68.0, 84.0, 106.0], alpha: 0.5 })));
        assert_eq!(palette.color_in(root.child("a:solidFill")).map(|color| color.css()).as_deref(), Some("rgba(68, 84, 106, 0.5)"));
    }

    #[test]
    fn gradients_become_css() {
        let (theme, map) = (Theme::default(), default_map());
        let palette = Palette { theme: &theme, map: &map, placeholder: None };
        let root = parse("<a:gradFill><a:gsLst><a:gs pos=\"100000\"><a:srgbClr val=\"FFFFFF\"/></a:gs><a:gs pos=\"0\"><a:srgbClr val=\"FF0000\"/></a:gs></a:gsLst><a:lin ang=\"0\"/></a:gradFill>").expect("xml");
        assert_eq!(palette.fill(Some(&root)), Some(Fill::Gradient("linear-gradient(90deg, #FF0000 0%, #FFFFFF 100%)".into())));
    }
}
