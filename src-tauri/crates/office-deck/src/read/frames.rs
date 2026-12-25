use super::env::{Env, Layer};
use super::frame::Frame;
use super::shapes::Place;
use super::{charts, pictures, tables, tree};
use crate::js::{Lookup, Object};
use crate::rels::Rels;
use crate::xml::{self, Node};

const BOX_FIELDS: [&str; 5] = ["x", "y", "width", "height", "rotation"];

pub fn read(node: &Node, env: &Env, place: &Place) -> Vec<Object> {
    let Some(raw) = Frame::read(node.child("p:xfrm")) else { return Vec::new() };
    let frame = place.transform.apply(raw);
    let Some(data) = node.path(&["a:graphic", "a:graphicData"]) else { return Vec::new() };
    if let Some(table) = data.child("a:tbl") {
        return vec![tables::read(table, env, &frame, place.group)];
    }
    if let Some(id) = data.child("c:chart").and_then(|chart| chart.attr("r:id")) {
        let chart = env.rels.part(id).and_then(|path| charts::read(path, env, &frame, place.group));
        if chart.is_none() {
            env.shared.notice("Một biểu đồ có kiểu chưa đọc được");
        }
        return chart.into_iter().collect();
    }
    if let Some(picture) = data.first("p:pic").and_then(|picture| preview(picture, &frame, env, place)) {
        return vec![picture];
    }
    if data.child("dgm:relIds").is_some() {
        let drawing = env.diagrams.borrow_mut().pop_front().and_then(|path| diagram(&path, &raw, env, place)).unwrap_or_default();
        if drawing.is_empty() {
            env.shared.notice("Một sơ đồ SmartArt không có bản vẽ kèm theo");
        }
        return drawing;
    }
    env.shared.notice("Một đối tượng nhúng (OLE) không có ảnh xem trước");
    Vec::new()
}

fn preview(node: &Node, frame: &Frame, env: &Env, place: &Place) -> Option<Object> {
    let mut picture = pictures::read(node, env, &Place { skip_placeholders: false, ..*place })?;
    if picture.part("crop").is_none() {
        let boxed = env.placed("image", frame, place.group);
        let fields = BOX_FIELDS.iter().filter_map(|name| Some(((*name).to_owned(), boxed.get(*name)?.clone())));
        picture.extend(fields);
    }
    Some(picture)
}

fn diagram(path: &str, raw: &Frame, env: &Env, place: &Place) -> Option<Vec<Object>> {
    let source = env.shared.package.text(path)?.replace("<dsp:", "<p:").replace("</dsp:", "</p:");
    let drawing = xml::parse(&source).ok()?;
    let rels = Rels::read(env.shared.package, path).ok()?;
    let own_group = place.group.is_none().then(|| env.group_id());
    let transform = place.transform.shifted(raw.x, raw.y);
    let place = Place { transform: &transform, group: place.group.or(own_group.as_deref()), skip_placeholders: false };
    Some(tree::elements(drawing.first("p:spTree")?, &Env { rels: &rels, ..*env }, &place))
}

pub fn drawings(layer: &Layer) -> impl Iterator<Item = String> + '_ {
    layer.rels.of_kind("/diagramDrawing").map(|relation| relation.target.clone())
}
