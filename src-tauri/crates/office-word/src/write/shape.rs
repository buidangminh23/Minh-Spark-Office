use super::attrs::Attrs;
use super::build::run;
use super::drawing::{offset, sized, wrap, Anchor, Holder, BASE_LAYER, GAP, LAYER_STEP};
use super::frame::Frame;
use super::media::Picture;
use super::Writer;
use crate::json::{content, kind};
use crate::svg;
use crate::xml::Element;
use serde_json::Value;

const SHAPE: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
const GROUP: &str = "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup";
const LEAST_WIDTH: f64 = 16.0;
const MAX_DEPTH: usize = 40;

type Texts<'a> = Vec<(String, f64, &'a Value)>;

fn is_safe(name: &str) -> bool {
    let word = |part: &str| part.starts_with(|letter: char| letter.is_ascii_alphabetic()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    let mut parts = name.split(':');
    parts.next().is_some_and(word) && parts.next().is_none_or(word) && parts.next().is_none()
}

fn children(node: &Value) -> &[Value] {
    node["children"].as_array().map_or(&[], Vec::as_slice)
}

fn name(node: &Value) -> &str {
    node["name"].as_str().unwrap_or_default()
}

fn part<'a>(node: &'a Value, wanted: &str) -> Option<&'a Value> {
    children(node).iter().find(|child| name(child).rsplit(':').next() == Some(wanted))
}

fn shown(value: &Value) -> Option<String> {
    value.as_str().map(str::to_owned).or_else(|| value.as_number().map(ToString::to_string))
}

fn attributes(node: &Value) -> Vec<(String, String)> {
    node["attrs"].as_object().into_iter().flatten().filter(|entry| is_safe(entry.0)).filter_map(|(name, value)| Some((name.clone(), shown(value)?))).collect()
}

fn plain(node: &Value, depth: usize) -> Element {
    let out = attributes(node).into_iter().fold(Element::new(&format!("wp:{}", name(node))), |out, (name, value)| out.with(&name, value));
    let inner = children(node).iter().filter(|child| depth < MAX_DEPTH && is_safe(name(child))).map(|child| plain(child, depth + 1));
    let out = out.holding_all(inner);
    if ["posOffset", "align"].contains(&name(node)) { out.saying(node["text"].as_str().unwrap_or_default()) } else { out }
}

fn moved(place: Attrs<'_>, width: f64) -> Anchor {
    let kind = place.text("wrap");
    let square = kind == "square";
    let gap = if square { GAP } else { "0" };
    let layer = ((BASE_LAYER + place.number("zIndex") * LAYER_STEP).max(0.0) as i64).to_string();
    let attrs = [("distL", gap), ("distR", gap), ("relativeHeight", layer.as_str()), ("behindDoc", if kind == "behind" { "1" } else { "0" })];
    let edge = square && place.text("align") == "right";
    let across = offset("wp:positionH", if edge { "rightMargin" } else { "column" }, place.number("offsetX") - if edge { width } else { 0.0 });
    Anchor { attrs: attrs.map(|(name, value)| (name.to_owned(), value.to_owned())).into(), spot: None, across, down: offset("wp:positionV", "paragraph", place.number("offsetY")), wrap: wrap(kind) }
}

fn anchor(place: Attrs<'_>, width: f64) -> Option<Anchor> {
    let known = place.get("anchor");
    if !known.is_object() {
        return place.shown("wrap").map(|_| moved(place, width));
    }
    let pick = |wanted: &str| children(known).iter().find(|child| name(child).starts_with(wanted)).map(|child| plain(child, 0));
    Some(Anchor { attrs: attributes(known), spot: pick("simplePos"), across: pick("positionH")?, down: pick("positionV")?, wrap: pick("wrap").unwrap_or_else(|| wrap(place.text("wrap"))) })
}

fn texts(node: &Value, width: f64) -> Texts<'_> {
    if kind(node) != "shapeGroup" {
        return vec![("1".to_owned(), width, node)];
    }
    let area = |inner: &Value| serde_json::from_str::<Value>(Attrs::of(inner).text("wordShape")).unwrap_or_default();
    let entry = |inner| {
        let area = area(inner);
        (shown(&area["member"]).unwrap_or_default(), Attrs(&area).number("width"), inner)
    };
    content(node).iter().map(entry).collect()
}

impl Writer<'_> {
    fn picture_link(&mut self, source: &str) -> Option<Element> {
        if let Some(target) = svg::linked_target(source) {
            return Some(self.linked_blip(&target));
        }
        Picture::read(source).map(|picture| self.blip(picture))
    }

    fn drawn(&mut self, node: &Value, depth: usize) -> Option<Element> {
        if !is_safe(name(node)) || depth > MAX_DEPTH {
            return None;
        }
        let mut out = Element::new(name(node));
        for (name, value) in attributes(node) {
            if name != "r:embed" {
                out.set(&name, value);
                continue;
            }
            let blip = self.picture_link(&value)?;
            blip.attrs.iter().for_each(|entry| out.set(&entry.0, &*entry.1));
            out.children.extend(blip.children);
        }
        let held = std::mem::take(&mut out.children);
        out.children = self.all_drawn(children(node), depth + 1).into_iter().map(crate::xml::Node::Element).chain(held).collect();
        Some(out)
    }

    fn all_drawn(&mut self, nodes: &[Value], depth: usize) -> Vec<Element> {
        nodes.iter().filter_map(|node| self.drawn(node, depth)).collect()
    }

    fn named(&mut self, name: &str) -> Element {
        let id = self.drawing_id();
        Element::new(name).with("id", id.to_string()).with("name", format!("Shape {id}"))
    }

    fn fitted(&mut self, node: Option<&Value>, root: Option<(f64, f64)>) -> Vec<Element> {
        let parts = node.map(|node| self.all_drawn(children(node), 0)).unwrap_or_default();
        let Some(size) = root else { return parts };
        let (known, rest): (Vec<Element>, Vec<Element>) = parts.into_iter().partition(|part| part.is("xfrm"));
        let known = known.into_iter().next().unwrap_or_default();
        let kept: Vec<Element> = known.elements().filter(|child| child.is("chOff") || child.is("chExt")).cloned().collect();
        let mut frame = Element::new("a:xfrm").holding(Element::new("a:off").with("x", "0").with("y", "0")).holding(sized("a:ext", size)).holding_all(kept);
        frame.attrs = known.attrs;
        std::iter::once(frame).chain(rest).collect()
    }

    fn group(&mut self, node: &Value, root: Option<(f64, f64)>, texts: &Texts<'_>) -> Element {
        let own = self.fitted(part(node, "grpSpPr"), root);
        let own = Element::new("wpg:grpSpPr").holding_all(own);
        let start = if root.is_some() { Element::new("wpg:wgp") } else { Element::new("wpg:grpSp").holding(self.named("wpg:cNvPr")) };
        let inner: Vec<Element> = children(node).iter().filter(|child| !name(child).ends_with("grpSpPr")).filter_map(|child| self.member(child, None, texts)).collect();
        start.holding(Element::new("wpg:cNvGrpSpPr")).holding(own).holding_all(inner)
    }

    fn drawn_picture(&mut self, node: &Value) -> Option<Element> {
        let wanted = part(node, "blipFill").map_or(&[] as &[Value], children);
        let fill = self.all_drawn(wanted, 0);
        if fill.len() < wanted.len() {
            return None;
        }
        let own = self.fitted(part(node, "spPr"), None);
        let info = Element::new("pic:nvPicPr").holding(self.named("pic:cNvPr")).holding(Element::new("pic:cNvPicPr"));
        Some(Element::new("pic:pic").holding(info).holding(Element::new("pic:blipFill").holding_all(fill)).holding(Element::new("pic:spPr").holding_all(own)))
    }

    fn member(&mut self, node: &Value, root: Option<(f64, f64)>, texts: &Texts<'_>) -> Option<Element> {
        match name(node) {
            "wgp" | "grpSp" => Some(self.group(node, root, texts)),
            "pic" => self.drawn_picture(node),
            "wsp" => Some(self.single(node, root, texts)),
            _ => None,
        }
    }

    fn single(&mut self, node: &Value, root: Option<(f64, f64)>, texts: &Texts<'_>) -> Element {
        let text = shown(&node["attrs"]["member"]).and_then(|member| texts.iter().find(|entry| entry.0 == member)).map(|entry| (entry.1, entry.2));
        let connects = !node["attrs"]["connector"].is_null() && text.is_none();
        let mut out = Element::new("wps:wsp").holding_all(root.is_none().then(|| self.named("wps:cNvPr")));
        out.push(Element::new(if connects { "wps:cNvCnPr" } else { "wps:cNvSpPr" }));
        out.push(Element::new("wps:spPr").holding_all(self.fitted(part(node, "spPr"), root)));
        let font = part(node, "style").map(|style| self.all_drawn(children(style), 0)).unwrap_or_default();
        if !font.is_empty() {
            let zero = |name: &str| Element::new(name).with("idx", "0").holding(Element::new("a:srgbClr").with("val", "000000"));
            out.push(Element::new("wps:style").holding_all(["a:lnRef", "a:fillRef", "a:effectRef"].map(zero)).holding_all(font));
        }
        if let Some((width, inner)) = text {
            let story = self.story(content(inner), &Frame::story(width.max(LEAST_WIDTH)));
            out.push(Element::new("wps:txbx").holding(Element::new("w:txbxContent").holding_all(story)));
        }
        let body = part(node, "bodyPr");
        let look = body.map(attributes).unwrap_or_default().into_iter().fold(Element::new("wps:bodyPr"), |out, (name, value)| out.with(&name, value));
        out.holding(look.holding_all(body.map(|body| self.all_drawn(children(body), 0)).unwrap_or_default()))
    }

    pub fn shape(&mut self, node: &Value) -> Option<Element> {
        let own = Attrs::of(node);
        if own.flag("hidden") {
            return None;
        }
        let shape: Value = serde_json::from_str(own.shown("wordShape")?).ok()?;
        let look = Attrs(&shape);
        let size = (look.given("width")?, look.given("height")?);
        let place = Attrs(look.get("place"));
        let graphic = self.member(look.get("tree"), Some(size), &texts(node, size.0))?;
        let (uri, needs) = if graphic.is("wgp") { (GROUP, "wpg") } else { (SHAPE, "wps") };
        let id = self.drawing_id();
        let name = look.shown("name").map_or_else(|| format!("Shape {id}"), str::to_owned);
        let holder = Holder { size, id, name: &name, alt: look.text("alt"), anchor: anchor(place, size.0) };
        let choice = Element::new("mc:Choice").with("Requires", needs).holding(holder.drawing(uri, graphic));
        Some(run(None, [Element::new("mc:AlternateContent").holding(choice).holding(Element::new("mc:Fallback"))]))
    }
}
