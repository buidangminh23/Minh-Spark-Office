use super::animations;
use super::page::Page;
use super::paint::{self, emu};
use super::place::Place;
use super::shapes::Drawn;
use crate::js::{Lookup, Object};
use crate::rels::HEADER;
use crate::transitions;
use serde_json::Value;

pub const NAMESPACES: &str = "xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"";
pub const TREE: &str = "<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>";
pub const SAME_COLORS: &str = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";
const LAYER: f64 = 10.0;
const IMPORTED: &str = "imported-slide-";

struct Member<'a> {
    element: &'a Object,
    drawn: Drawn,
}

pub fn source_number(slide: &Object) -> Option<usize> {
    let (number, _) = slide.text("id")?.strip_prefix(IMPORTED)?.split_once('-')?;
    number.parse().ok()
}

pub fn source_name(number: usize) -> String {
    format!("Source slide {number}")
}

fn ordered(slide: &Object) -> Vec<&Object> {
    let layer = |element: &&Object| element.float("zIndex").unwrap_or(LAYER);
    let mut elements: Vec<&Object> = slide.list("elements").iter().filter_map(Value::as_object).collect();
    elements.sort_by(|left, right| layer(left).total_cmp(&layer(right)));
    elements
}

fn is_animated_text(element: &Object) -> bool {
    animations::of(element).iter().any(|animation| animations::animated_text(element, animation).is_some())
}

impl<'a> Page<'a> {
    fn draw(&mut self, element: &'a Object) -> Vec<Drawn> {
        let place = Place::of(element, self.deck.size());
        let one = match element.text("type").unwrap_or_default() {
            "text" => self.text_box(element, place),
            "shape" => Some(self.shape(element, place)),
            "image" => self.image(element, place),
            "table" => self.table(element, place),
            "chart" => self.chart(element, place),
            "ink" => self.ink(element, place),
            "smartart" => return self.smart_art(element, place),
            "code" => Some(self.code(element, place)),
            "math" => Some(self.formula(element, place)),
            "zoom" => Some(self.zoom(element, place)),
            "video" => Some(self.video(element, place)),
            "audio" => self.audio(element, place),
            "icon" => Some(self.icon(element, place)),
            _ => self.widget(element, place),
        };
        one.into_iter().collect()
    }

    fn background(&mut self) -> String {
        let background = self.slide.part("background");
        let picture = background.filter(|background| background.text("type") == Some("image")).and_then(|background| {
            let value = background.text("value")?;
            let source = value.split_once("url(").map_or(value, |(_, rest)| rest.rsplit_once(')').map_or(rest, |(inside, _)| inside));
            self.blip(source.trim_matches(['"', '\'', ' ']), 1.0)
        });
        let fill = match picture {
            Some((blip, _)) => format!("<a:blipFill dpi=\"0\" rotWithShape=\"1\">{blip}<a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill>"),
            None => paint::background_fill(background),
        };
        format!("<p:bg><p:bgPr>{fill}<a:effectLst/></p:bgPr></p:bg>")
    }

    fn can_group(&self, members: &[Member]) -> bool {
        let first = members[0].element;
        let is_trigger = |element: &Object| self.slide.list("elements").iter().filter_map(Value::as_object).flat_map(animations::of).any(|animation| animation.text("triggerElementId").is_some_and(|id| element.text("id") == Some(id)));
        let several = members.iter().any(|member| member.element.get("id") != first.get("id"));
        let shape = animations::facts(first);
        several && members.iter().all(|member| member.drawn.groupable && animations::facts(member.element) == shape && !is_animated_text(member.element) && !is_trigger(member.element))
    }

    fn group(&mut self, members: &[Member]) -> String {
        let id = self.next_id();
        let edge = |index: usize, pick: fn(f64, f64) -> f64| members.iter().map(|member| member.drawn.bounds[index]).reduce(pick).map_or(0, emu);
        let [left, top, right, bottom] = [edge(0, f64::min), edge(1, f64::min), edge(2, f64::max), edge(3, f64::max)];
        let (offset, extent) = (format!("x=\"{left}\" y=\"{top}\""), format!("cx=\"{}\" cy=\"{}\"", right - left, bottom - top));
        for member in members {
            if let Some(shapes) = member.element.text("id").and_then(|id| self.shapes.get_mut(id)) {
                shapes.clear();
            }
        }
        if let Some(shapes) = members[0].element.text("id").and_then(|id| self.shapes.get_mut(id)) {
            shapes.push(id);
        }
        let inside: String = members.iter().map(|member| member.drawn.xml.as_str()).collect();
        format!("<p:grpSp><p:nvGrpSpPr><p:cNvPr id=\"{id}\" name=\"Group {id}\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off {offset}/><a:ext {extent}/><a:chOff {offset}/><a:chExt {extent}/></a:xfrm></p:grpSpPr>{inside}</p:grpSp>")
    }

    fn elements(&mut self) -> String {
        let mut members = Vec::new();
        for element in ordered(self.slide) {
            members.extend(self.draw(element).into_iter().map(|drawn| Member { element, drawn }));
        }
        let mut xml = String::new();
        let groups = members.chunk_by(|left, right| left.element.filled("groupId").is_some() && left.element.text("groupId") == right.element.text("groupId"));
        for group in groups {
            if self.can_group(group) {
                xml += &self.group(group);
            } else {
                xml.extend(group.iter().map(|member| member.drawn.xml.as_str()));
            }
        }
        xml
    }

    pub fn xml(&mut self) -> String {
        let background = self.background();
        let shapes = self.watermark().unwrap_or_default() + &self.furniture() + &self.elements();
        let hidden = if self.slide.flag("hidden") { " show=\"0\"" } else { "" };
        let name = source_number(self.slide).map_or_else(|| format!("Slide {}", self.number()), source_name);
        let transition = transitions::write(self.slide.part("transition"));
        let timing = self.timing();
        format!("{HEADER}<p:sld {NAMESPACES}{hidden}><p:cSld name=\"{name}\">{background}<p:spTree>{TREE}{shapes}</p:spTree></p:cSld>{SAME_COLORS}{transition}{timing}</p:sld>")
    }
}
