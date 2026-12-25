use crate::js::{self, Fields, Lookup, Object};
use crate::xml::Node;

const DIRECTIONS: [(&str, &str); 8] = [
    ("from-right", "l"),
    ("from-left", "r"),
    ("from-bottom", "u"),
    ("from-top", "d"),
    ("horizontal", "horz"),
    ("vertical", "vert"),
    ("in", "in"),
    ("out", "out"),
];
const SIDES: &[&str] = &["l", "r", "u", "d"];
const ENDS: &[&str] = &["l", "r"];
const AXES: &[&str] = &["horz", "vert"];
const FACES: &[&str] = &["in", "out"];

struct Effect {
    kind: &'static str,
    tag: &'static str,
    extra: &'static str,
    codes: &'static [&'static str],
    fallback: &'static str,
}

const fn effect(kind: &'static str, tag: &'static str, codes: &'static [&'static str], fallback: &'static str) -> Effect {
    Effect { kind, tag, extra: "", codes, fallback }
}

const fn detailed(kind: &'static str, tag: &'static str, extra: &'static str, side: (&'static [&'static str], &'static str)) -> Effect {
    Effect { kind, tag, extra, codes: side.0, fallback: side.1 }
}

const BASIC: [Effect; 15] = [
    effect("fade", "p:fade", &[], ""),
    effect("cut", "p:cut", &[], ""),
    effect("push", "p:push", SIDES, "u"),
    effect("wipe", "p:wipe", SIDES, "l"),
    effect("cover", "p:cover", SIDES, "l"),
    effect("uncover", "p:pull", SIDES, "l"),
    effect("random-bars", "p:randomBar", AXES, "vert"),
    effect("dissolve", "p:dissolve", &[], ""),
    effect("checkerboard", "p:checker", AXES, "horz"),
    effect("blinds", "p:blinds", AXES, "vert"),
    detailed("clock", "p:wheel", " spokes=\"1\"", (&[], "")),
    effect("zoom", "p:zoom", FACES, "in"),
    effect("shape", "p:circle", &[], ""),
    effect("comb", "p:comb", AXES, "horz"),
    effect("random", "p:random", &[], ""),
];
const EXTENDED: [Effect; 21] = [
    effect("vortex", "p14:vortex", SIDES, "r"),
    effect("switch", "p14:switch", ENDS, "r"),
    effect("flip", "p14:flip", ENDS, "r"),
    effect("ripple", "p14:ripple", &[], ""),
    effect("honeycomb", "p14:honeycomb", &[], ""),
    effect("cube", "p14:prism", SIDES, "l"),
    detailed("rotate", "p14:prism", " isContent=\"1\"", (SIDES, "l")),
    detailed("box", "p14:prism", " isInverted=\"1\"", (SIDES, "l")),
    detailed("orbit", "p14:prism", " isContent=\"1\" isInverted=\"1\"", (SIDES, "l")),
    effect("doors", "p14:doors", AXES, "vert"),
    effect("window", "p14:window", AXES, "horz"),
    effect("ferris", "p14:ferris", ENDS, "l"),
    effect("gallery", "p14:gallery", ENDS, "l"),
    effect("carousel", "p14:gallery", ENDS, "l"),
    effect("conveyor", "p14:conveyor", ENDS, "l"),
    effect("pan", "p14:pan", SIDES, "u"),
    detailed("glitter", "p14:glitter", " pattern=\"hexagon\"", (SIDES, "l")),
    effect("fly-through", "p14:flythrough", FACES, "in"),
    effect("flash", "p14:flash", &[], ""),
    detailed("shred", "p14:shred", " pattern=\"strip\"", (FACES, "in")),
    effect("reveal", "p14:reveal", ENDS, "l"),
];
const PRESETS: [(&str, &str); 11] = [
    ("fall-over", "fallOver"),
    ("drape", "drape"),
    ("curtains", "curtains"),
    ("wind", "wind"),
    ("prestige", "prestige"),
    ("fracture", "fracture"),
    ("crush", "crush"),
    ("peel-off", "peelOff"),
    ("page-curl", "pageCurlDouble"),
    ("airplane", "airplane"),
    ("origami", "origami"),
];
const FROM_LEFT: [&str; 3] = ["wind", "airplane", "origami"];
const OTHER_NAMES: [(&str, &str); 9] = [
    ("wheelReverse", "clock"),
    ("diamond", "shape"),
    ("plus", "shape"),
    ("wedge", "shape"),
    ("newsflash", "zoom"),
    ("strips", "wipe"),
    ("warp", "zoom"),
    ("split", "split"),
    ("pageCurlSingle", "page-curl"),
];
const MC: &str = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const P14: &str = "http://schemas.microsoft.com/office/powerpoint/2010/main";
const P15: &str = "http://schemas.microsoft.com/office/powerpoint/2012/main";
const P159: &str = "http://schemas.microsoft.com/office/powerpoint/2015/09/main";
const PLAIN_SECONDS: f64 = 0.5;
const FADE: &str = "<p:fade/>";

struct Timing {
    attrs: String,
    seconds: f64,
}

impl Timing {
    fn alternate(&self, namespace: &str, prefix: &str, [effect, fallback]: [&str; 2]) -> String {
        let millis = js::text_of(js::round(self.seconds * 1000.0).max(0.0));
        let p14 = if prefix == "p14" { String::new() } else { format!(" xmlns:p14=\"{P14}\"") };
        let attrs = &self.attrs;
        format!(
            "<mc:AlternateContent xmlns:mc=\"{MC}\"><mc:Choice xmlns:{prefix}=\"{namespace}\" Requires=\"{prefix}\"><p:transition {attrs} p14:dur=\"{millis}\"{p14}>{effect}</p:transition></mc:Choice><mc:Fallback><p:transition {attrs}>{fallback}</p:transition></mc:Fallback></mc:AlternateContent>"
        )
    }
}

impl Effect {
    fn xml(&self, code: Option<&str>) -> String {
        let code = code.filter(|code| self.codes.contains(code)).unwrap_or(self.fallback);
        let direction = if self.codes.is_empty() { String::new() } else { format!(" dir=\"{code}\"") };
        format!("<{}{}{direction}/>", self.tag, self.extra)
    }
}

fn split(code: Option<&str>) -> String {
    let orient = code.filter(|code| AXES.contains(code)).unwrap_or("vert");
    format!("<p:split orient=\"{orient}\" dir=\"{}\"/>", if code == Some("in") { "in" } else { "out" })
}

fn plain(kind: &str, code: Option<&str>, through_black: bool) -> String {
    if kind == "split" {
        return split(code);
    }
    let effect = BASIC.iter().find(|effect| effect.kind == kind).unwrap_or(&BASIC[0]);
    if through_black && matches!(effect.kind, "fade" | "cut") {
        return format!("<{} thruBlk=\"1\"/>", effect.tag);
    }
    effect.xml(code)
}

fn advance(transition: &Object) -> String {
    let mut parts = Vec::new();
    if transition.get("advanceOnClick").and_then(serde_json::Value::as_bool) == Some(false) {
        parts.push("advClick=\"0\"".to_owned());
    }
    if let Some(seconds) = transition.float("advanceAfterSeconds").filter(|seconds| *seconds > 0.0) {
        parts.push(format!("advTm=\"{}\"", js::text_of(js::round(seconds * 1000.0))));
    }
    parts.join(" ")
}

fn morph(mode: Option<&str>) -> String {
    let option = match mode {
        Some("words") => "byWord",
        Some("characters") => "byChar",
        _ => "byObject",
    };
    format!("<p159:morph option=\"{option}\"/>")
}

pub fn write(transition: Option<&Object>) -> String {
    let Some(transition) = transition else { return String::new() };
    let advance = advance(transition);
    let kind = transition.text("type").unwrap_or("fade");
    if kind == "none" {
        return if advance.is_empty() { advance } else { format!("<p:transition {advance}/>") };
    }
    let seconds = transition.float("duration").unwrap_or(PLAIN_SECONDS);
    let speed = if seconds >= 1.0 { "slow" } else if seconds >= 0.7 { "med" } else { "fast" };
    let timing = Timing { attrs: format!("spd=\"{speed}\" {advance}").trim_end().to_owned(), seconds };
    let direction = transition.text("direction");
    let code = DIRECTIONS.iter().find(|(name, _)| Some(*name) == direction).map(|(_, code)| *code);
    if kind == "morph" {
        return timing.alternate(P159, "p159", [&morph(transition.text("morphMode")), FADE]);
    }
    if let Some((_, preset)) = PRESETS.iter().find(|(name, _)| *name == kind) {
        let inverted = code == Some(if FROM_LEFT.contains(preset) { "r" } else { "l" });
        let mirror = if inverted { " invX=\"1\"" } else { "" };
        return timing.alternate(P15, "p15", [&format!("<p15:prstTrans prst=\"{preset}\"{mirror}/>"), FADE]);
    }
    if let Some(effect) = EXTENDED.iter().find(|effect| effect.kind == kind) {
        return timing.alternate(P14, "p14", [&effect.xml(code), FADE]);
    }
    let basic = plain(kind, code, transition.flag("throughBlack"));
    if seconds == PLAIN_SECONDS {
        return format!("<p:transition {}>{basic}</p:transition>", timing.attrs);
    }
    timing.alternate(P14, "p14", [&basic, &basic])
}

pub fn read(root: &Node) -> Object {
    let mut transition = Object::new();
    transition.put("type", "none");
    transition.put_number("duration", 0.7);
    let Some(node) = root.first("p:transition") else { return transition };
    if let Some(effect) = node.children.iter().find(|item| !item.name.ends_with("extLst") && !item.name.ends_with("sndAc")) {
        read_effect(effect, &mut transition);
    }
    let duration = node.attr("p14:dur").or_else(|| node.attr("dur")).filter(|duration| !duration.is_empty());
    let seconds = match (duration, node.attr("spd")) {
        (Some(duration), _) => (js::parse_int(duration).unwrap_or(500.0) / 1000.0).max(0.1),
        (None, Some("slow")) => 1.2,
        (None, Some("med")) => 0.75,
        _ => PLAIN_SECONDS,
    };
    transition.put_number("duration", seconds);
    transition.put_some("advanceAfterSeconds", node.attr("advTm").and_then(js::parse_int).map(|time| js::number(time / 1000.0)));
    if node.is_off("advClick") {
        transition.put("advanceOnClick", false);
    }
    transition
}

fn code_of(effect: &Node) -> Option<&str> {
    let code = match effect.local() {
        "split" if effect.attr("dir") == Some("in") => Some("in"),
        "split" => effect.attr("orient").or(Some("horz")),
        name => effect.attr("dir").or_else(|| default_code(name)),
    };
    match code {
        Some("lu" | "ld") => Some("l"),
        Some("ru" | "rd") => Some("r"),
        code => code,
    }
}

fn read_effect(effect: &Node, transition: &mut Object) {
    let name = effect.local();
    if name == "morph" {
        transition.put("type", "morph");
        transition.put("morphMode", match effect.attr("option") {
            Some("byWord") => "words",
            Some("byChar") => "characters",
            _ => "objects",
        });
        return;
    }
    if name == "prstTrans" {
        let preset = effect.attr("prst").unwrap_or_default();
        transition.put("type", kind_of(preset));
        let direction = if FROM_LEFT.contains(&preset) { "from-left" } else { "from-right" };
        transition.put_some("direction", effect.is_on("invX").then_some(direction));
        return;
    }
    transition.put("type", if name == "prism" { prism(effect) } else { kind_of(name) });
    if effect.is_on("thruBlk") {
        transition.put("throughBlack", true);
        return;
    }
    if matches!(name, "ripple" | "fade" | "cut") {
        return;
    }
    let code = code_of(effect);
    transition.put_some("direction", DIRECTIONS.iter().find(|(_, own)| Some(*own) == code).map(|(name, _)| *name));
}

fn prism(effect: &Node) -> &'static str {
    match (effect.is_on("isContent"), effect.is_on("isInverted")) {
        (true, true) => "orbit",
        (true, false) => "rotate",
        (false, true) => "box",
        (false, false) => "cube",
    }
}

fn kind_of(name: &str) -> &'static str {
    let effects = || BASIC.iter().chain(&EXTENDED).find(|effect| crate::xml::local_name(effect.tag) == name).map(|effect| effect.kind);
    let presets = || PRESETS.iter().find(|(_, preset)| *preset == name).map(|(kind, _)| *kind);
    let others = || OTHER_NAMES.iter().find(|(own, _)| *own == name).map(|(_, kind)| *kind);
    effects().or_else(presets).or_else(others).unwrap_or("fade")
}

fn default_code(name: &str) -> Option<&'static str> {
    match name {
        "push" | "wipe" | "cover" | "pull" | "pan" | "prism" | "vortex" | "glitter" | "reveal" | "ferris" | "gallery" | "conveyor" | "switch" | "flip" => Some("l"),
        "blinds" | "checker" | "comb" | "randomBar" | "doors" | "window" => Some("horz"),
        "zoom" | "warp" => Some("out"),
        "flythrough" | "shred" => Some("in"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    fn sample(kind: &str, direction: Option<&str>, seconds: f64) -> Object {
        let mut transition = Object::new();
        transition.put("type", kind);
        transition.put_some("direction", direction);
        transition.put_number("duration", seconds);
        transition
    }

    #[test]
    fn transitions_survive_a_round_trip() {
        let cases = [
            sample("fade", None, 0.5),
            sample("push", Some("from-left"), 1.5),
            sample("split", Some("in"), 0.8),
            sample("orbit", Some("from-top"), 0.9),
            sample("wind", Some("from-left"), 2.0),
            sample("doors", Some("horizontal"), 1.0),
        ];
        for case in cases {
            let root = parse(&write(Some(&case))).expect("xml");
            assert_eq!(read(&root), case);
        }
        let mut timed = sample("none", None, 0.5);
        timed.put_number("advanceAfterSeconds", 3.0);
        timed.put("advanceOnClick", false);
        assert_eq!(read(&parse(&write(Some(&timed))).expect("xml")), timed);
    }
}
