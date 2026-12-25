use super::animations::{self, Builder, Target};
use super::page::Page;
use crate::js::{self, Lookup, Object};
use serde_json::Value;

const VOLUME: f64 = 0.8;
const VOLUME_UNIT: f64 = 100_000.0;

pub struct Player<'a> {
    pub kind: &'a str,
    pub shape: u32,
    pub data: &'a Object,
}

impl Player<'_> {
    fn is_set(&self) -> bool {
        let sound = self.kind == "audio";
        self.data.flag("autoplay") || self.data.flag("loop") || (sound && (self.data.flag("hideDuringShow") || self.data.flag("playAcrossSlides") || self.data.contains_key("volume")))
    }

    fn node(&self, id: u32) -> String {
        let sound = self.kind == "audio";
        let volume = js::round(self.data.float("volume").filter(|_| sound).unwrap_or(VOLUME).clamp(0.0, 1.0) * VOLUME_UNIT);
        let across = if sound && self.data.flag("playAcrossSlides") { " numSld=\"999\"" } else { "" };
        let hidden = if sound && self.data.flag("hideDuringShow") { " showWhenStopped=\"0\"" } else { "" };
        let again = if self.data.flag("loop") { " repeatCount=\"indefinite\"" } else { "" };
        let stop = if sound { "<p:endCondLst><p:cond evt=\"onStopAudio\" delay=\"0\"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:endCondLst>" } else { "" };
        format!("<p:{kind}><p:cMediaNode vol=\"{volume}\"{across}{hidden}><p:cTn id=\"{id}\"{again} fill=\"hold\" display=\"0\"><p:stCondLst><p:cond delay=\"indefinite\"/></p:stCondLst>{stop}</p:cTn><p:tgtEl><p:spTgt spid=\"{}\"/></p:tgtEl></p:cMediaNode></p:{kind}>", self.shape, kind = self.kind)
    }
}

fn autoplay(players: &[&Player], builder: &mut Builder) -> String {
    let calls: String = players.iter().filter(|player| player.data.flag("autoplay")).enumerate().map(|(index, player)| {
        let node = if index == 0 { "afterEffect" } else { "withEffect" };
        format!("<p:par><p:cTn id=\"{}\" presetID=\"1\" presetClass=\"mediacall\" presetSubtype=\"0\" fill=\"hold\" nodeType=\"{node}\"><p:stCondLst><p:cond delay=\"0\"/></p:stCondLst><p:childTnLst><p:cmd type=\"call\" cmd=\"playFrom(0.0)\"><p:cBhvr><p:cTn id=\"{}\" dur=\"1\" fill=\"hold\"/><p:tgtEl><p:spTgt spid=\"{}\"/></p:tgtEl></p:cBhvr></p:cmd></p:childTnLst></p:cTn></p:par>", builder.id(), builder.id(), player.shape)
    }).collect();
    if calls.is_empty() {
        return calls;
    }
    format!("<p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst><p:cond delay=\"indefinite\"/><p:cond evt=\"onBegin\" delay=\"0\"><p:tn val=\"2\"/></p:cond></p:stCondLst><p:childTnLst><p:par><p:cTn id=\"{}\" fill=\"hold\"><p:stCondLst><p:cond delay=\"0\"/></p:stCondLst><p:childTnLst>{calls}</p:childTnLst></p:cTn></p:par></p:childTnLst></p:cTn></p:par>", builder.id(), builder.id())
}

fn main_sequence(body: &str) -> String {
    if body.is_empty() {
        return String::new();
    }
    let event = |tag: &str, name: &str| format!("<p:{tag}><p:cond evt=\"{name}\" delay=\"0\"><p:tgtEl><p:sldTgt/></p:tgtEl></p:cond></p:{tag}>");
    format!("<p:seq concurrent=\"1\" nextAc=\"seek\"><p:cTn id=\"2\" dur=\"indefinite\" nodeType=\"mainSeq\"><p:childTnLst>{body}</p:childTnLst></p:cTn>{}{}</p:seq>", event("prevCondLst", "onPrev"), event("nextCondLst", "onNext"))
}

fn click_sequence(shape: u32, targets: &[Target], builder: &mut Builder) -> String {
    let id = builder.id();
    let groups = builder.groups(targets, true);
    let body = builder.groups_xml(&groups, true);
    let click = format!("<p:cond evt=\"onClick\" delay=\"0\"><p:tgtEl><p:spTgt spid=\"{shape}\"/></p:tgtEl></p:cond>");
    format!("<p:seq concurrent=\"1\" nextAc=\"seek\"><p:cTn id=\"{id}\" restart=\"whenNotActive\" fill=\"hold\" evtFilter=\"cancelBubble\" nodeType=\"interactiveSeq\"><p:stCondLst>{click}</p:stCondLst><p:endSync evt=\"end\" delay=\"0\"><p:rtn val=\"all\"/></p:endSync><p:childTnLst>{body}</p:childTnLst></p:cTn><p:nextCondLst>{click}</p:nextCondLst></p:seq>")
}

impl Page<'_> {
    fn targets(&self) -> Vec<Target> {
        let shapes = |id: &str| self.shapes.get(id).cloned().unwrap_or_default();
        let mut targets: Vec<Target> = Vec::new();
        for element in self.slide.list("elements").iter().filter_map(Value::as_object) {
            let own = shapes(element.text("id").unwrap_or_default());
            targets.extend(animations::of(element).into_iter().filter(|_| !own.is_empty()).map(|animation| Target {
                shapes: own.clone(),
                trigger: animation.text("triggerElementId").and_then(|id| shapes(id).first().copied()),
                text: animations::animated_text(element, &animation),
                animation,
            }));
        }
        let order = |target: &Target| target.animation.float("order").unwrap_or(0.0);
        targets.sort_by(|left, right| order(left).total_cmp(&order(right)));
        targets
    }

    pub fn timing(&self) -> String {
        let players: Vec<&Player> = self.players.iter().filter(|player| player.is_set()).collect();
        let (clicked, main): (Vec<Target>, Vec<Target>) = self.targets().into_iter().partition(|target| target.trigger.is_some());
        if clicked.is_empty() && main.is_empty() && players.is_empty() {
            return String::new();
        }
        let [width, height] = self.deck.size();
        let mut builder = Builder::new(width / height);
        let started = autoplay(&players, &mut builder);
        let media: String = players.iter().map(|player| player.node(builder.id())).collect();
        let groups = builder.groups(&main, false);
        let sequence = main_sequence(&(started + &builder.groups_xml(&groups, false)));
        let mut buttons: Vec<(u32, Vec<Target>)> = Vec::new();
        for target in clicked {
            let Some(shape) = target.trigger else { continue };
            match buttons.iter_mut().find(|(known, _)| *known == shape) {
                Some((_, targets)) => targets.push(target),
                None => buttons.push((shape, vec![target])),
            }
        }
        let buttons: String = buttons.iter().map(|(shape, targets)| click_sequence(*shape, targets, &mut builder)).collect();
        format!("<p:timing><p:tnLst><p:par><p:cTn id=\"1\" dur=\"indefinite\" restart=\"never\" nodeType=\"tmRoot\"><p:childTnLst>{sequence}{buttons}{media}</p:childTnLst></p:cTn></p:par></p:tnLst>{}</p:timing>", builder.builds_xml())
    }
}
