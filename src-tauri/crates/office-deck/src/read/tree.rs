use super::env::Env;
use super::frame::{Frame, Transform};
use super::shapes::{self, Place};
use super::{frames, links, pictures};
use crate::js::{Fields, Lookup, Object};
use crate::omml;
use crate::xml::Node;

const HOLDERS: [&str; 5] = ["p:nvSpPr", "p:nvPicPr", "p:nvGraphicFramePr", "p:nvCxnSpPr", "p:nvGrpSpPr"];
const MORPH_MARK: &str = "!!";

pub fn shape_properties(node: &Node) -> Option<&Node> {
    HOLDERS.iter().find_map(|holder| node.path(&[holder, "p:cNvPr"]))
}

pub fn elements(tree: &Node, env: &Env, place: &Place) -> Vec<Object> {
    let mut found = Vec::new();
    for raw in &tree.children {
        if raw.name == "mc:AlternateContent" {
            found.extend(alternate(raw, env, place));
        } else {
            found.extend(node_elements(raw, env, place));
        }
    }
    found
}

fn alternate(raw: &Node, env: &Env, place: &Place) -> Vec<Object> {
    let fallback = raw.child("mc:Fallback");
    if let Some(equation) = equation_shape(raw) {
        let pictured = fallback.filter(|node| node.first("a:blip").is_some()).map(|node| elements(node, env, place)).unwrap_or_default();
        if let [picture] = &pictured[..] {
            if picture.text("type") == Some("image") {
                let mut picture = picture.clone();
                picture.put_some("equationBody", equation.child("p:txBody").map(omml::serialize));
                return vec![picture];
            }
        }
        return node_elements(equation, env, place);
    }
    let Some(branch) = fallback.or_else(|| raw.child("mc:Choice")) else { return Vec::new() };
    branch.children.iter().flat_map(|node| node_elements(node, env, place)).collect()
}

fn equation_shape(raw: &Node) -> Option<&Node> {
    let [shape] = &raw.child("mc:Choice")?.children[..] else { return None };
    (shape.name == "p:sp" && shape.child("p:txBody")?.first("a14:m").is_some()).then_some(shape)
}

fn node_elements(node: &Node, env: &Env, place: &Place) -> Vec<Object> {
    if env.shared.is_full() {
        return Vec::new();
    }
    let mut parts = match node.name.as_str() {
        "p:sp" | "p:cxnSp" => shapes::read(node, env, place),
        "p:pic" => pictures::read(node, env, place).into_iter().collect(),
        "p:graphicFrame" => frames::read(node, env, place),
        "p:grpSp" => return group_elements(node, env, place),
        _ => return Vec::new(),
    };
    let marked = if node.name == "p:graphicFrame" { parts.len().min(1) } else { parts.len() };
    parts[..marked].iter_mut().for_each(|part| remember(node, part, env));
    keep_shape_id(node, &parts, env);
    parts
}

fn keep_shape_id(node: &Node, parts: &[Object], env: &Env) {
    let id = shape_properties(node).and_then(|node| node.attr("id")).filter(|id| !id.is_empty());
    let (Some(shape_ids), Some(id)) = (env.shape_ids, id) else { return };
    let members: Vec<String> = parts.iter().filter_map(|part| part.text("id")).map(str::to_owned).collect();
    if members.is_empty() {
        return;
    }
    shape_ids.borrow_mut().set(id, members);
}

fn remember(node: &Node, element: &mut Object, env: &Env) {
    element.put_some("link", links::read(node, env));
    let Some(properties) = shape_properties(node) else { return };
    element.put_flag("hidden", properties.is_on("hidden"));
    if element.text("type") != Some("image") {
        element.put_some("altText", properties.attr("descr").filter(|text| !text.is_empty()));
    }
    let name = properties.attr("name").filter(|name| name.starts_with(MORPH_MARK));
    if env.shape_ids.is_some() && element.filled("name").is_none() {
        element.put_some("name", name);
    }
}

fn group_elements(node: &Node, env: &Env, place: &Place) -> Vec<Object> {
    let inner = inner_transform(node, place.transform);
    let own_group = place.group.is_none().then(|| env.group_id());
    let place = Place { transform: &inner, group: place.group.or(own_group.as_deref()), ..*place };
    let mut members = elements(node, env, &place);
    if let Some(link) = links::read(node, env) {
        for member in members.iter_mut().filter(|member| !member.contains_key("link")) {
            member.put("link", link.clone());
        }
    }
    keep_shape_id(node, &members, env);
    members
}

fn inner_transform(node: &Node, transform: &Transform) -> Transform {
    let frame = node.path(&["p:grpSpPr", "a:xfrm"]);
    let child = |name: &str| frame.and_then(|frame| frame.child(name));
    let (Some(outer), Some(offset), Some(extent)) = (Frame::read(frame), child("a:chOff"), child("a:chExt")) else { return *transform };
    let size = |name: &str, own: f64| [super::frame::whole(extent, name), own, 1.0].into_iter().find(|size| *size != 0.0).unwrap_or(1.0);
    let inner = Frame {
        x: super::frame::whole(offset, "x"),
        y: super::frame::whole(offset, "y"),
        cx: size("cx", outer.cx),
        cy: size("cy", outer.cy),
        ..Frame::default()
    };
    transform.group(outer, inner)
}
