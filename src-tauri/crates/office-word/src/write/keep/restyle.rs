use super::patch::merged;
use crate::write::attrs::Attrs;
use crate::write::build::valued;
use crate::write::order::{place, put, PARAGRAPH, RUN, STYLE};
use crate::write::style::{defaults, keyed_style, KEYED};
use crate::write::Writer;
use crate::xml::{Element, Node};

const TOGGLES: [&str; 5] = ["b", "bCs", "i", "iCs", "caps"];
const PARTS: [(&str, &[&str]); 2] = [("w:pPr", PARAGRAPH), ("w:rPr", RUN)];
const DEFAULTS: [(&str, &str, &[&str]); 2] = [("w:pPrDefault", "w:pPr", PARAGRAPH), ("w:rPrDefault", "w:rPr", RUN)];

fn local(name: &str) -> &str {
    crate::xml::local_name(name)
}

fn child_mut<'a>(parent: &'a mut Element, name: &str, order: &[&str]) -> Option<&'a mut Element> {
    if parent.child(local(name)).is_none() {
        place(parent, Element::new(name), order);
    }
    parent.children.iter_mut().find_map(|node| match node {
        Node::Element(child) if child.is(local(name)) => Some(child),
        _ => None,
    })
}

fn style_mut<'a>(root: &'a mut Element, id: &str) -> Option<&'a mut Element> {
    root.children.iter_mut().find_map(|node| match node {
        Node::Element(child) if child.is("style") && child.attr("styleId") == Some(id) => Some(child),
        _ => None,
    })
}

fn blended(parent: &mut Element, name: &str, sides: (&Element, &Element), order: &[&str]) {
    let empty = Element::new(name);
    let (before, after) = (sides.0.child(local(name)).unwrap_or(&empty), sides.1.child(local(name)).unwrap_or(&empty));
    if before == after {
        return;
    }
    let Some(own) = child_mut(parent, name, STYLE) else { return };
    merged(own, before, after, order);
    for toggle in TOGGLES {
        if before.child(toggle).is_some() && after.child(toggle).is_none() {
            put(own, valued(&format!("w:{toggle}"), "0"), order);
        }
    }
}

fn rebased(root: &mut Element, sides: (&Element, &Element), normal: &str) {
    for (holder, name, order) in DEFAULTS {
        let side = |whole: &Element| whole.child(local(holder)).cloned().unwrap_or_default();
        let sides = (side(sides.0), side(sides.1));
        if sides.0 == sides.1 {
            continue;
        }
        let base = child_mut(root, "w:docDefaults", &["docDefaults", "latentStyles", "style"]);
        if let Some(base) = base.and_then(|base| child_mut(base, holder, &["rPrDefault", "pPrDefault"])) {
            blended(base, name, (&sides.0, &sides.1), order);
        }
        if let Some(own) = style_mut(root, normal).filter(|own| own.child(local(name)).is_some()) {
            blended(own, name, (&sides.0, &sides.1), order);
        }
    }
}

pub fn restyled(root: &mut Element, old: Attrs<'_>, writer: &mut Writer<'_>) -> bool {
    let page = writer.page;
    let bases = (defaults(old), defaults(page));
    let mut changed = bases.0 != bases.1;
    if changed {
        let normal = writer.style_id("normal");
        rebased(root, (&bases.0, &bases.1), &normal);
    }
    for entry in KEYED {
        let sides = (keyed_style(entry, old, entry.1), keyed_style(entry, page, entry.1));
        if sides.0 == sides.1 {
            continue;
        }
        changed = true;
        let id = writer.style_id(entry.0);
        if let Some(own) = style_mut(root, &id) {
            PARTS.iter().for_each(|part| blended(own, part.0, (&sides.0, &sides.1), part.1));
        }
    }
    changed
}
