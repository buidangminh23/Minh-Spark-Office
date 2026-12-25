use super::effects::{Request, Writer};
use crate::js::{self, Lookup, Object};
use serde_json::Value;

const DEFAULT_SECONDS: f64 = 0.5;
const PARAGRAPH_DELAY: f64 = 1.0;
const UNIT_DELAY: f64 = 0.1;
const SHAPE_FACTS: [&str; 8] = ["type", "category", "duration", "delay", "direction", "repeat", "autoReverse", "motionPathCoords"];

pub struct AnimatedText {
    mode: String,
    paragraphs: Vec<usize>,
    background: bool,
}

pub struct Target {
    pub animation: Object,
    pub shapes: Vec<u32>,
    pub trigger: Option<u32>,
    pub text: Option<AnimatedText>,
}

struct Step {
    start: f64,
    end: f64,
    effects: String,
}

pub struct Group {
    auto: bool,
    steps: Vec<Step>,
}

pub struct Builder {
    pub counter: u32,
    pub ratio: f64,
    builds: Vec<(u32, String)>,
}

fn legacy(element: &Object) -> Option<Object> {
    let mut animation = element.part("animation").filter(|animation| animation.text("type") != Some("none"))?.clone();
    animation.insert("order".to_owned(), 1.into());
    Some(animation)
}

pub fn of(element: &Object) -> Vec<Object> {
    let own = element.list("animations");
    if own.is_empty() {
        return legacy(element).into_iter().collect();
    }
    own.iter().filter_map(Value::as_object).filter(|animation| animation.text("type") != Some("none")).cloned().collect()
}

pub fn facts(element: &Object) -> Vec<Vec<Option<Value>>> {
    of(element).iter().map(|animation| SHAPE_FACTS.iter().map(|name| animation.get(*name).cloned()).collect()).collect()
}

fn category(animation: &Object) -> &str {
    let kind = animation.text("type").unwrap_or_default();
    animation.filled("category").unwrap_or(match kind {
        _ if kind.starts_with("path-") => "motion-path",
        "disappear" | "shrink-turn" => "exit",
        _ if kind.ends_with("-out") => "exit",
        _ => "entrance",
    })
}

pub fn animated_text(element: &Object, animation: &Object) -> Option<AnimatedText> {
    let mode = animation.filled("animateText").filter(|mode| *mode != "all" && category(animation) != "motion-path")?;
    let kind = element.text("type").filter(|kind| matches!(*kind, "text" | "shape"))?;
    let text = element.text("text").filter(|text| !text.trim().is_empty())?;
    let paragraphs = text.split('\n').enumerate().filter(|(_, line)| !line.trim().is_empty()).map(|(index, _)| index).collect();
    Some(AnimatedText { mode: mode.to_owned(), paragraphs, background: kind == "shape" })
}

fn seconds(animation: &Object) -> f64 {
    animation.float("duration").filter(|seconds| *seconds > 0.0).unwrap_or(DEFAULT_SECONDS)
}

fn times(animation: &Object) -> f64 {
    animation.float("repeat").filter(|repeat| *repeat > 0.0).unwrap_or(1.0) * if animation.flag("autoReverse") { 2.0 } else { 1.0 }
}

fn repeat(animation: &Object) -> String {
    let count = match animation.get("repeat") {
        Some(Value::String(_)) => " repeatCount=\"indefinite\"".to_owned(),
        Some(Value::Number(count)) => count.as_f64().filter(|count| *count > 1.0).map(|count| format!(" repeatCount=\"{}\"", js::round(count * 1000.0))).unwrap_or_default(),
        _ => String::new(),
    };
    count + if animation.flag("autoReverse") { " autoRev=\"1\"" } else { "" }
}

fn request(animation: &Object, ratio: f64) -> Request<'_> {
    let typed = animation.text("type").unwrap_or_default();
    let kind = match typed {
        "fly-in-up" | "fly-in-left" => "fly-in",
        "bounce" => "bounce-in",
        kind => kind,
    };
    let coords = animation.part("motionPathCoords");
    let coord = |name: &str| coords.and_then(|coords| coords.float(name)).unwrap_or(0.0);
    Request {
        kind,
        category: category(animation),
        direction: animation.text("direction").or((typed == "fly-in-left").then_some("left")),
        path_end: coords.map(|_| [coord("dx"), coord("dy")]),
        duration: js::round(seconds(animation) * 1000.0).max(1.0),
        ratio,
    }
}

impl AnimatedText {
    fn targets(&self, shape: u32) -> Vec<String> {
        if self.mode != "paragraph" {
            return vec![format!("<p:spTgt spid=\"{shape}\"/>")];
        }
        let back = self.background.then(|| format!("<p:spTgt spid=\"{shape}\"><p:bg/></p:spTgt>"));
        let lines = self.paragraphs.iter().map(|line| format!("<p:spTgt spid=\"{shape}\"><p:txEl><p:pRg st=\"{line}\" end=\"{line}\"/></p:txEl></p:spTgt>"));
        back.into_iter().chain(lines).collect()
    }

    fn pause(&self, animation: &Object) -> f64 {
        let share = if self.mode == "paragraph" { PARAGRAPH_DELAY } else { UNIT_DELAY };
        js::round(seconds(animation).max(0.01) * share * 1000.0)
    }

    fn iterate(&self) -> &'static str {
        match self.mode.as_str() {
            "word" => "<p:iterate type=\"wd\"><p:tmPct val=\"10000\"/></p:iterate>",
            "letter" => "<p:iterate type=\"lt\"><p:tmPct val=\"10000\"/></p:iterate>",
            _ => "",
        }
    }

    fn lead(&self) -> usize {
        usize::from(self.mode == "paragraph" && self.background)
    }
}

impl Builder {
    pub fn new(ratio: f64) -> Self {
        Self { counter: 2, ratio, builds: Vec::new() }
    }

    pub fn id(&mut self) -> u32 {
        self.counter += 1;
        self.counter
    }

    fn build(&mut self, shape: u32, text: &AnimatedText) -> String {
        let group = self.builds.iter().filter(|(known, _)| *known == shape).count();
        let kind = if text.mode == "paragraph" { " build=\"p\"" } else { "" };
        let back = if text.background { " animBg=\"1\"" } else { "" };
        self.builds.push((shape, format!("<p:bldP spid=\"{shape}\" grpId=\"{group}\"{kind}{back}/>")));
        format!(" grpId=\"{group}\"")
    }

    fn effect(&mut self, target: &Target, node: &str, step: &mut Step) {
        let animation = &target.animation;
        let delay = js::round(animation.float("delay").unwrap_or(0.0) * 1000.0).max(0.0);
        let mut kind = node;
        for shape in &target.shapes {
            let text = target.text.as_ref();
            let group = text.map(|text| self.build(*shape, text)).unwrap_or_default();
            let wanted = text.map_or_else(|| vec![format!("<p:spTgt spid=\"{shape}\"/>")], |text| text.targets(*shape));
            for (unit, place) in wanted.iter().enumerate() {
                let id = self.id();
                let body = Writer { counter: &mut self.counter, target: place }.body(&request(animation, self.ratio));
                let wait = delay + text.map_or(0.0, |text| unit.saturating_sub(text.lead()) as f64 * text.pause(animation));
                step.effects += &format!("<p:par><p:cTn id=\"{id}\" presetID=\"{}\" presetClass=\"{}\" presetSubtype=\"{}\"{} fill=\"hold\"{group} nodeType=\"{kind}\"><p:stCondLst><p:cond delay=\"{wait}\"/></p:stCondLst>{}<p:childTnLst>{}</p:childTnLst></p:cTn></p:par>", body.preset, body.class, body.subtype, repeat(animation), text.map_or("", AnimatedText::iterate), body.xml);
                step.end = step.end.max(step.start + wait + js::round(body.span * times(animation)));
                kind = "withEffect";
            }
        }
    }

    pub fn groups(&mut self, targets: &[Target], interactive: bool) -> Vec<Group> {
        let mut groups: Vec<Group> = Vec::new();
        for (index, target) in targets.iter().enumerate() {
            let wanted = target.animation.filled("trigger").unwrap_or("on-click");
            let trigger = match (interactive, index, wanted) {
                (true, 0, _) => "on-click",
                (true, _, "after-previous") => "after-previous",
                (true, _, _) => "with-previous",
                _ => wanted,
            };
            if groups.is_empty() || trigger == "on-click" {
                groups.push(Group { auto: trigger != "on-click", steps: Vec::new() });
            }
            let Some(group) = groups.last_mut() else { continue };
            if group.steps.is_empty() || trigger == "after-previous" {
                let start = group.steps.last().map_or(0.0, |step| step.end);
                group.steps.push(Step { start, end: start, effects: String::new() });
            }
            let node = match trigger {
                "on-click" => "clickEffect",
                "after-previous" => "afterEffect",
                _ => "withEffect",
            };
            if let Some(step) = group.steps.last_mut() {
                self.effect(target, node, step);
            }
        }
        groups
    }

    pub fn groups_xml(&mut self, groups: &[Group], interactive: bool) -> String {
        groups.iter().map(|group| {
            let steps: String = group.steps.iter().map(|step| format!("<p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst><p:cond delay=\"{}\"/></p:stCondLst><p:childTnLst>{}</p:childTnLst></p:cTn></p:par>", self.id(), step.start, step.effects)).collect();
            let start = match (interactive, group.auto) {
                (true, _) => "<p:cond delay=\"0\"/>",
                (_, true) => "<p:cond delay=\"indefinite\"/><p:cond evt=\"onBegin\" delay=\"0\"><p:tn val=\"2\"/></p:cond>",
                _ => "<p:cond delay=\"indefinite\"/>",
            };
            format!("<p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst>{start}</p:stCondLst><p:childTnLst>{steps}</p:childTnLst></p:cTn></p:par>", self.id())
        }).collect()
    }

    pub fn builds_xml(&self) -> String {
        let list: String = self.builds.iter().map(|(_, xml)| xml.as_str()).collect();
        if list.is_empty() { list } else { format!("<p:bldLst>{list}</p:bldLst>") }
    }
}
