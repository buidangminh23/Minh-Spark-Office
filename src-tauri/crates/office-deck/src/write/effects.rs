use crate::js;
use crate::motion;

const FALLBACK_PATH: &str = "M 0 0 L 0.2 0 E";
const FOUR_SIDES: [u32; 4] = [1, 2, 4, 8];
const ALL_SIDES: [u32; 8] = [1, 2, 4, 8, 9, 3, 12, 6];
const CORNERS: [u32; 4] = [3, 6, 9, 12];

type Tween = [&'static str; 3];

const GROW: [Tween; 2] = [["ppt_w", "0", "#ppt_w"], ["ppt_h", "0", "#ppt_h"]];
const STILL_X: Tween = ["ppt_x", "#ppt_x", "#ppt_x"];
const STILL_H: Tween = ["ppt_h", "#ppt_h", "#ppt_h"];

pub struct Visibility {
    pub preset: u32,
    pub subtype: u32,
    pub filter: Option<String>,
    pub tweens: Vec<Tween>,
}

pub struct Body {
    pub preset: u32,
    pub class: &'static str,
    pub subtype: u32,
    pub xml: String,
    pub span: f64,
}

pub struct Request<'a> {
    pub kind: &'a str,
    pub category: &'a str,
    pub direction: Option<&'a str>,
    pub path_end: Option<[f64; 2]>,
    pub duration: f64,
    pub ratio: f64,
}

fn bits(direction: Option<&str>, fallback: u32, allowed: &[u32]) -> u32 {
    let bits = match direction {
        Some("top") => 1,
        Some("right") => 2,
        Some("bottom") => 4,
        Some("left") => 8,
        Some("top-left") => 9,
        Some("top-right") => 3,
        Some("bottom-left") => 12,
        Some("bottom-right") => 6,
        _ => fallback,
    };
    if allowed.contains(&bits) { bits } else { fallback }
}

impl Visibility {
    fn plain(preset: u32, subtype: u32) -> Self {
        Self { preset, subtype, filter: None, tweens: Vec::new() }
    }

    fn filter(preset: u32, subtype: u32, filter: impl Into<String>) -> Self {
        Self { filter: Some(filter.into()), ..Self::plain(preset, subtype) }
    }

    fn moving(self, tweens: &[Tween]) -> Self {
        Self { tweens: tweens.to_vec(), ..self }
    }

    fn across(preset: u32, name: &str, direction: Option<&str>) -> Self {
        let (subtype, way) = if direction == Some("vertical") { (5, "vertical") } else { (10, "horizontal") };
        Self::filter(preset, subtype, format!("{name}({way})"))
    }

    fn radial(preset: u32, name: &str, outward: bool) -> Self {
        let (subtype, way) = if outward { (32, "out") } else { (16, "in") };
        Self::filter(preset, subtype, format!("{name}({way})"))
    }

    fn fly(direction: Option<&str>) -> Self {
        let bits = bits(direction, 4, &ALL_SIDES);
        let x = if bits & 8 > 0 { "0-#ppt_w/2" } else if bits & 2 > 0 { "1+#ppt_w/2" } else { "#ppt_x" };
        let y = if bits & 1 > 0 { "0-#ppt_h/2" } else if bits & 4 > 0 { "1+#ppt_h/2" } else { "#ppt_y" };
        Self::plain(2, bits).moving(&[["ppt_x", x, "#ppt_x"], ["ppt_y", y, "#ppt_y"]])
    }

    fn peek(direction: Option<&str>, exit: bool) -> Self {
        let bits = bits(direction, 4, &FOUR_SIDES);
        let (tween, entering) = match bits {
            1 => (["ppt_y", "#ppt_y-#ppt_h*1.125000", "#ppt_y"], "down"),
            2 => (["ppt_x", "#ppt_x+#ppt_w*1.125000", "#ppt_x"], "left"),
            8 => (["ppt_x", "#ppt_x-#ppt_w*1.125000", "#ppt_x"], "right"),
            _ => (["ppt_y", "#ppt_y+#ppt_h*1.125000", "#ppt_y"], "up"),
        };
        Self::filter(12, bits, format!("wipe({})", if exit { side_name(bits) } else { entering })).moving(&[tween])
    }

    fn split(direction: Option<&str>) -> Self {
        match direction {
            Some("horizontal") => Self::filter(16, 26, "barn(inHorizontal)"),
            Some("out") => Self::filter(16, 37, "barn(outVertical)"),
            _ => Self::filter(16, 21, "barn(inVertical)"),
        }
    }

    fn strips(direction: Option<&str>) -> Self {
        let bits = bits(direction, 12, &CORNERS);
        let way = match bits {
            9 => "upLeft",
            3 => "upRight",
            6 => "downRight",
            _ => "downLeft",
        };
        Self::filter(18, bits, format!("strips({way})"))
    }

    fn of(base: &str, direction: Option<&str>, exit: bool) -> Self {
        let outward = direction.map_or(exit, |direction| direction == "out");
        let size = if exit { 32 } else { 16 };
        match base {
            "appear" => Self::plain(1, 0),
            "fly" => Self::fly(direction),
            "blinds" => Self::across(3, "blinds", direction),
            "box" => Self::radial(4, "box", outward),
            "checkerboard" if direction == Some("vertical") => Self::filter(5, 5, "checkerboard(down)"),
            "checkerboard" => Self::filter(5, 10, "checkerboard(across)"),
            "circle" => Self::radial(6, "circle", outward),
            "diamond" => Self::radial(8, "diamond", outward),
            "dissolve" => Self::filter(9, 0, "dissolve"),
            "peek" => Self::peek(direction, exit),
            "plus" => Self::radial(13, "plus", outward),
            "random-bars" => Self::across(14, "randombar", direction),
            "split" => Self::split(direction),
            "stretch" => Self::plain(17, 10).moving(&[["ppt_w", "0", "#ppt_w"], STILL_H]),
            "strips" => Self::strips(direction),
            "wedge" => Self::filter(20, 0, "wedge"),
            "wheel" => Self::filter(21, 1, "wheel(1)"),
            "wipe" => {
                let bits = bits(direction, 4, &FOUR_SIDES);
                Self::filter(22, bits, format!("wipe({})", side_name(bits)))
            }
            "zoom" => Self::plain(23, size).moving(&GROW),
            "basic-zoom" => Self::filter(53, size, "fade").moving(&GROW),
            _ => Self::faded(base, direction),
        }
    }

    fn faded(base: &str, direction: Option<&str>) -> Self {
        let fade = |preset: u32| Self::filter(preset, 0, "fade");
        let turn = |from: &'static str| [GROW[0], GROW[1], ["style.rotation", from, "0"]];
        match base {
            "credits" => Self::plain(28, 0).moving(&[STILL_X, ["ppt_y", "#ppt_y+1", "#ppt_y"]]),
            "grow-turn" => fade(31).moving(&turn("90")),
            "rise-up" => fade(37).moving(&[STILL_X, ["ppt_y", "#ppt_y+1", "#ppt_y"]]),
            "float" if direction == Some("top") => fade(47).moving(&[STILL_X, ["ppt_y", "#ppt_y-.1", "#ppt_y"]]),
            "float" => fade(42).moving(&[STILL_X, ["ppt_y", "#ppt_y+.1", "#ppt_y"]]),
            "spinner" => fade(49).moving(&turn("360")),
            "compress" => fade(50).moving(&[["ppt_w", "#ppt_w+.3", "#ppt_w"], STILL_H]),
            "expand" => fade(55).moving(&[["ppt_w", "#ppt_w*0.70", "#ppt_w"], STILL_H]),
            _ => fade(10),
        }
    }
}

fn side_name(bits: u32) -> &'static str {
    match bits {
        1 => "up",
        2 => "right",
        8 => "left",
        _ => "down",
    }
}

pub struct Behaviour<'t> {
    pub timing: &'t str,
    pub attribute: &'t str,
    pub extra: &'t str,
    pub delay: Option<f64>,
}

impl<'t> Behaviour<'t> {
    pub fn on(timing: &'t str, attribute: &'t str) -> Self {
        let extra = if matches!(attribute, "style.color") { " override=\"childStyle\"" } else { "" };
        Self { timing, attribute, extra, delay: None }
    }
}

pub struct Writer<'w> {
    pub counter: &'w mut u32,
    pub target: &'w str,
}

impl Writer<'_> {
    pub fn behaviour(&mut self, own: &Behaviour) -> String {
        *self.counter += 1;
        let start = own.delay.map_or_else(|| "/>".to_owned(), |delay| format!("><p:stCondLst><p:cond delay=\"{delay}\"/></p:stCondLst></p:cTn>"));
        let names: String = own.attribute.split_terminator(' ').map(|name| format!("<p:attrName>{name}</p:attrName>")).collect();
        let names = if names.is_empty() { names } else { format!("<p:attrNameLst>{names}</p:attrNameLst>") };
        format!("<p:cBhvr{}><p:cTn id=\"{}\" {}{start}<p:tgtEl>{}</p:tgtEl>{names}</p:cBhvr>", own.extra, self.counter, own.timing, self.target)
    }

    pub fn set(&mut self, own: &Behaviour, value: &str) -> String {
        let value = if value.starts_with('<') { format!("<p:clrVal>{value}</p:clrVal>") } else { format!("<p:strVal val=\"{value}\"/>") };
        format!("<p:set>{}<p:to>{value}</p:to></p:set>", self.behaviour(own))
    }

    fn tween(&mut self, [property, from, to]: Tween, duration: f64, exit: bool) -> String {
        let (start, end) = if exit { (to, from) } else { (from, to) };
        let timing = format!("dur=\"{duration}\"{}", if exit { "" } else { " fill=\"hold\"" });
        let own = self.behaviour(&Behaviour { timing: &timing, attribute: property, extra: " additive=\"base\"", delay: None });
        let key = |time: u32, value: &str| format!("<p:tav tm=\"{time}\"><p:val><p:strVal val=\"{value}\"/></p:val></p:tav>");
        format!("<p:anim calcmode=\"lin\" valueType=\"num\">{own}<p:tavLst>{}{}</p:tavLst></p:anim>", key(0, start), key(100_000, end))
    }

    fn visibility(&mut self, request: &Request, exit: bool) -> Body {
        let base = match request.kind {
            "disappear" => "appear",
            "shrink-turn" => "grow-turn",
            kind => kind.strip_suffix("-in").or_else(|| kind.strip_suffix("-out")).unwrap_or(kind),
        };
        let effect = Visibility::of(base, request.direction, exit);
        let instant = effect.preset == 1;
        let duration = request.duration;
        let wait = if exit && !instant { (duration - 1.0).max(0.0) } else { 0.0 };
        let shown = Behaviour { delay: Some(wait), ..Behaviour::on("dur=\"1\" fill=\"hold\"", "style.visibility") };
        let shown = self.set(&shown, if exit { "hidden" } else { "visible" });
        let mut moves: String = effect.tweens.iter().map(|tween| self.tween(*tween, duration, exit)).collect();
        if let Some(filter) = effect.filter {
            let own = self.behaviour(&Behaviour::on(&format!("dur=\"{duration}\""), ""));
            moves += &format!("<p:animEffect transition=\"{}\" filter=\"{filter}\">{own}</p:animEffect>", if exit { "out" } else { "in" });
        }
        let xml = if exit { moves + &shown } else { shown + &moves };
        Body { preset: effect.preset, class: if exit { "exit" } else { "entr" }, subtype: effect.subtype, xml, span: if instant { 1.0 } else { duration } }
    }

    fn path(&mut self, request: &Request) -> Body {
        let path = motion::value(request.kind, request.path_end, request.ratio).unwrap_or_else(|| FALLBACK_PATH.to_owned());
        let preset = motion::PRESETS.iter().find(|(name, _)| *name == request.kind).map_or(0, |(_, preset)| *preset);
        let own = self.behaviour(&Behaviour::on(&format!("dur=\"{}\" fill=\"hold\"", request.duration), "ppt_x ppt_y"));
        let xml = format!("<p:animMotion origin=\"layout\" path=\"{path}\" pathEditMode=\"relative\" ptsTypes=\"\">{own}</p:animMotion>");
        Body { preset, class: "path", subtype: 0, xml, span: request.duration }
    }

    pub fn body(&mut self, request: &Request) -> Body {
        match request.category {
            "motion-path" => self.path(request),
            "emphasis" => {
                let (preset, subtype, xml) = self.emphasis(request);
                Body { preset, class: "emph", subtype, xml, span: request.duration }
            }
            category => self.visibility(request, category == "exit"),
        }
    }
}

pub fn half(duration: f64) -> f64 {
    js::round(duration / 2.0).max(1.0)
}
