use super::env::ShapeIds;
use crate::js::{self, Fields, Lookup, Object};
use crate::motion;
use crate::xml::Node;
use serde_json::Value;
use std::collections::BTreeMap;

const ENTRANCES: [(u32, &str); 29] = [
    (1, "appear"),
    (2, "fly-in"),
    (3, "blinds-in"),
    (4, "box-in"),
    (5, "checkerboard-in"),
    (6, "circle-in"),
    (8, "diamond-in"),
    (9, "dissolve-in"),
    (10, "fade-in"),
    (12, "peek-in"),
    (13, "plus-in"),
    (14, "random-bars-in"),
    (16, "split-in"),
    (17, "stretch-in"),
    (18, "strips-in"),
    (20, "wedge-in"),
    (21, "wheel-in"),
    (22, "wipe-in"),
    (23, "zoom-in"),
    (26, "bounce-in"),
    (28, "credits-in"),
    (31, "grow-turn"),
    (37, "rise-up-in"),
    (42, "float-in"),
    (47, "float-in"),
    (49, "spinner-in"),
    (50, "compress-in"),
    (53, "basic-zoom-in"),
    (55, "expand-in"),
];
const EMPHASES: [(u32, &str); 24] = [
    (1, "fill-color"),
    (3, "font-color"),
    (6, "grow-shrink"),
    (7, "line-color"),
    (8, "spin"),
    (9, "transparency"),
    (10, "bold-flash"),
    (15, "bold-reveal"),
    (16, "brush-color"),
    (18, "underline"),
    (19, "object-color"),
    (21, "complementary-color"),
    (22, "complementary-color-2"),
    (23, "contrasting-color"),
    (24, "darken"),
    (25, "desaturate"),
    (26, "pulse"),
    (27, "color-pulse"),
    (28, "grow-with-color"),
    (30, "lighten"),
    (32, "teeter"),
    (34, "wave"),
    (35, "blink"),
    (36, "shimmer"),
];
const DIRECTIONAL: [&str; 10] = ["fly", "wipe", "peek", "split", "float", "stretch", "strips", "blinds", "checkerboard", "random-bars"];
const LINE_PRESETS: [u32; 4] = [35, 42, 63, 64];
const DEFAULT_MILLIS: f64 = 500.0;
const VOLUME_UNIT: f64 = 100_000.0;
const STILL: f64 = 0.001;

pub struct Scene<'a> {
    pub elements: &'a mut [Object],
    pub shapes: &'a ShapeIds,
    pub ratio: f64,
}

#[derive(Default)]
struct Preset {
    kind: String,
    direction: Option<&'static str>,
    path: Option<[f64; 2]>,
}

struct Effect<'a> {
    node: &'a Node,
    preset: Preset,
    category: &'static str,
    trigger: Option<String>,
}

fn whole(node: &Node, name: &str) -> Option<u32> {
    node.attr(name).and_then(js::parse_int).filter(|value| (0.0..1e9).contains(value)).map(|value| value as u32)
}

fn category(node: &Node) -> Option<&'static str> {
    match node.attr("presetClass")? {
        "entr" => Some("entrance"),
        "exit" => Some("exit"),
        "emph" => Some("emphasis"),
        "path" => Some("motion-path"),
        _ => None,
    }
}

fn millis(text: Option<&str>) -> Option<f64> {
    text.filter(|text| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())).and_then(|text| text.parse().ok())
}

fn delay(node: &Node) -> f64 {
    millis(node.path(&["p:stCondLst", "p:cond"]).and_then(|cond| cond.attr("delay"))).unwrap_or(0.0) / 1000.0
}

fn duration(node: &Node) -> f64 {
    let longest = node.descendants("p:cTn").into_iter().filter_map(|node| millis(node.attr("dur"))).reduce(f64::max);
    (longest.unwrap_or(DEFAULT_MILLIS) / 1000.0).max(0.1)
}

fn direction(subtype: u32) -> Option<&'static str> {
    Some(match subtype {
        1 => "top",
        2 => "right",
        3 => "top-right",
        4 => "bottom",
        5 | 21 | 37 => "vertical",
        6 => "bottom-right",
        8 => "left",
        9 => "top-left",
        10 | 26 | 42 => "horizontal",
        12 => "bottom-left",
        16 => "in",
        32 => "out",
        _ => return None,
    })
}

fn exit_name(kind: &str) -> String {
    match kind {
        "appear" => "disappear".to_owned(),
        "grow-turn" => "shrink-turn".to_owned(),
        _ => kind.strip_suffix("-in").map_or_else(|| kind.to_owned(), |base| format!("{base}-out")),
    }
}

fn named(list: &[(u32, &'static str)], id: Option<u32>) -> Option<&'static str> {
    list.iter().find(|(own, _)| Some(*own) == id).map(|(_, kind)| *kind)
}

fn preset(node: &Node, category: &str, ratio: f64) -> Option<Preset> {
    let id = whole(node, "presetID");
    if category == "motion-path" {
        return motion_preset(node, id, ratio);
    }
    if category == "emphasis" {
        let pulse = id == Some(6) && node.attr("autoRev") == Some("1");
        let kind = if pulse { "pulse" } else { named(&EMPHASES, id).unwrap_or("pulse") };
        return Some(Preset { kind: kind.to_owned(), ..Preset::default() });
    }
    let kind = named(&ENTRANCES, id).unwrap_or("fade-in");
    let direction = match id {
        Some(42) => Some("bottom"),
        Some(47) => Some("top"),
        _ => whole(node, "presetSubtype").and_then(direction).filter(|_| DIRECTIONAL.contains(&kind.trim_end_matches("-in"))),
    };
    let kind = if category == "exit" { exit_name(kind) } else { kind.to_owned() };
    Some(Preset { kind, direction, path: None })
}

fn motion_preset(node: &Node, id: Option<u32>, ratio: f64) -> Option<Preset> {
    let path = node.first("p:animMotion")?.attr("path").filter(|path| !path.is_empty())?;
    let by_id = || motion::PRESETS.iter().find(|(_, own)| Some(*own) == id && !LINE_PRESETS.contains(own)).map(|(name, _)| *name);
    if let Some(kind) = motion::named(path, ratio).or_else(by_id) {
        return Some(Preset { kind: kind.to_owned(), ..Preset::default() });
    }
    let [x, y] = motion::end(path)?;
    if x.abs() < STILL && y.abs() < STILL {
        return Some(Preset { kind: "path-circle".to_owned(), ..Preset::default() });
    }
    Some(Preset { kind: "path-custom".to_owned(), direction: None, path: Some([js::hundredth(x * 100.0), js::hundredth(y * 100.0)]) })
}

impl Effect<'_> {
    fn text_mode(&self) -> Option<&'static str> {
        if self.is_paragraph() {
            return Some("paragraph");
        }
        match self.node.child("p:iterate")?.attr("type")? {
            "wd" => Some("word"),
            "lt" => Some("letter"),
            _ => None,
        }
    }

    fn is_paragraph(&self) -> bool {
        self.node.first("p:spTgt").is_some_and(|target| target.child("p:txEl").is_some())
    }

    fn fields(&self, follows: bool) -> Object {
        let node = self.node;
        let mut animation = Object::new();
        animation.put("type", self.preset.kind.as_str());
        animation.put("category", self.category);
        animation.put_number("duration", duration(node));
        animation.put_number("delay", delay(node));
        animation.put("trigger", match node.attr("nodeType") {
            _ if follows => "with-previous",
            Some("withEffect") => "with-previous",
            Some("afterEffect") => "after-previous",
            _ => "on-click",
        });
        animation.put_some("direction", self.preset.direction);
        if let Some([dx, dy]) = self.preset.path {
            let coords: Object = [("dx", dx), ("dy", dy)].into_iter().map(|(name, value)| (name.to_owned(), js::number(value))).collect();
            animation.put("motionPathCoords", coords);
        }
        animation.put_some("triggerElementId", self.trigger.clone());
        match node.attr("repeatCount").filter(|count| !count.is_empty()) {
            Some("indefinite") => animation.put("repeat", "until-end-of-slide"),
            Some(count) => animation.put_some("repeat", js::parse_int(count).map(|count| js::number(js::round(count / 1000.0).max(1.0)))),
            None => {}
        }
        animation.put_flag("autoReverse", node.attr("autoRev") == Some("1"));
        animation.put_some("animateText", self.text_mode());
        animation
    }
}

fn triggers(timing: &Node, shapes: &ShapeIds) -> BTreeMap<*const Node, String> {
    let mut found = BTreeMap::new();
    for sequence in timing.descendants("p:seq") {
        let Some(node) = sequence.child("p:cTn").filter(|node| node.attr("nodeType") == Some("interactiveSeq")) else { continue };
        let start = node.child("p:stCondLst").or_else(|| sequence.child("p:nextCondLst"));
        let Some(id) = start.and_then(|start| shapes.first(start.first("p:spTgt")?.attr("spid")?)) else { continue };
        found.extend(node.descendants("p:cTn").into_iter().map(|node| (std::ptr::from_ref(node), id.to_owned())));
    }
    found
}

pub fn read(root: &Node, mut scene: Scene) {
    let Some(timing) = root.first("p:timing") else { return };
    read_media(timing, &mut scene);
    let triggers = triggers(timing, scene.shapes);
    let mut lists: BTreeMap<String, Vec<Object>> = BTreeMap::new();
    let mut order = 0;
    for node in timing.descendants("p:cTn") {
        let Some(category) = category(node) else { continue };
        let Some(preset) = preset(node, category, scene.ratio) else { continue };
        let effect = Effect { node, preset, category, trigger: triggers.get(&std::ptr::from_ref(node)).cloned() };
        let members = node.first("p:spTgt").and_then(|target| target.attr("spid")).map_or(&[][..], |id| scene.shapes.members(id));
        for (position, element) in members.iter().enumerate() {
            let list = lists.entry(element.clone()).or_default();
            let known = list.iter_mut().find(|item| item.text("category") == Some(category) && item.text("type") == Some(effect.preset.kind.as_str()));
            if let Some(known) = known.filter(|_| effect.is_paragraph()) {
                known.put("animateText", "paragraph");
                continue;
            }
            order += 1;
            let mut animation = effect.fields(position > 0);
            animation.put("id", format!("anim-{element}-{}", list.len() + 1));
            animation.put("order", order);
            list.push(animation);
        }
    }
    for element in scene.elements.iter_mut() {
        let list = element.text("id").and_then(|id| lists.remove(id));
        element.put_some("animations", list);
    }
}

impl Scene<'_> {
    fn target(&mut self, node: &Node) -> Option<&mut Object> {
        let id = self.shapes.first(node.first("p:spTgt")?.attr("spid")?)?;
        self.elements.iter_mut().find(|element| element.text("id") == Some(id))
    }
}

fn data<'a>(element: &'a mut Object, name: &str) -> Option<&'a mut Object> {
    element.get_mut(name).and_then(Value::as_object_mut)
}

fn read_media(timing: &Node, scene: &mut Scene) {
    for node in ["p:video", "p:audio"].into_iter().flat_map(|name| timing.descendants(name)) {
        let Some(media) = node.child("p:cMediaNode") else { continue };
        let Some(element) = scene.target(media) else { continue };
        let looped = media.child("p:cTn").is_some_and(|node| node.attr("repeatCount") == Some("indefinite"));
        if let Some(video) = data(element, "videoData") {
            video.put_flag("loop", looped);
        }
        if let Some(audio) = data(element, "audioData") {
            audio.put_flag("loop", looped);
            audio.put_flag("hideDuringShow", media.is_off("showWhenStopped"));
            audio.put_flag("playAcrossSlides", media.attr("numSld").and_then(js::to_number).is_some_and(|count| count > 1.0));
            let volume = media.attr("vol").and_then(js::parse_int).map(|volume| volume / VOLUME_UNIT);
            audio.put_some("volume", volume.filter(|volume| (0.0..1.0).contains(volume)).map(js::number));
        }
    }
    for node in timing.descendants("p:cTn").into_iter().filter(|node| node.attr("presetClass") == Some("mediacall") && node.attr("nodeType") != Some("clickEffect")) {
        if !node.descendants("p:cmd").iter().any(|node| node.attr("cmd").is_some_and(|command| command.starts_with("playFrom"))) {
            continue;
        }
        let Some(element) = scene.target(node) else { continue };
        let name = if element.contains_key("videoData") { "videoData" } else { "audioData" };
        if let Some(data) = data(element, name) {
            data.put("autoplay", true);
        }
    }
}
