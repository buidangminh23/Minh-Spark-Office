use super::canon::text_of;
use super::stitch::each_section;
use crate::write::attrs::Attrs;
use crate::write::order::{place, put, remove, SECTION};
use crate::write::parts::switches;
use crate::write::region::{areas, number_of, Area, Zone};
use crate::write::section::{columns, line_numbers, note_look, page_borders, page_columns, page_numbering, sheet_margins, sheet_size, vertical, EDGE};
use crate::write::style::{defaults, keyed_style, KEYED};
use crate::write::Writer;
use crate::xml::{Element, Node};

type Look = fn(Attrs<'_>) -> Option<Element>;

const LOOKS: [(&str, Look); 10] = [
    ("pgSz", |page| Some(sheet_size(page))),
    ("pgMar", |page| Some(sheet_margins(page, (EDGE.to_string(), EDGE.to_string())))),
    ("pgBorders", page_borders),
    ("lnNumType", line_numbers),
    ("cols", |page| Some(columns(page, page_columns(page)))),
    ("pgNumType", |page| Some(page_numbering(page, true))),
    ("vAlign", vertical),
    ("titlePg", |page| page.flag("differentFirstPage").then(|| Element::new("w:titlePg"))),
    ("footnotePr", |page| note_look(page, "w:footnotePr")),
    ("endnotePr", |page| note_look(page, "w:endnotePr")),
];
const KINDS: [&str; 3] = ["default", "first", "even"];
const OWN_EDGES: [&str; 2] = ["w:header", "w:footer"];

type Changes = Vec<(&'static str, Option<Element>)>;

pub fn background(page: Attrs<'_>) -> Option<Element> {
    page.color("pageColor").map(|color| Element::new("w:background").with("w:color", color))
}

fn changes(old: Attrs<'_>, new: Attrs<'_>) -> Changes {
    LOOKS.iter().map(|look| (look.0, look.1(old), look.1(new))).filter(|look| look.1 != look.2).map(|look| (look.0, look.2)).collect()
}

fn signature(page: Attrs<'_>, zone: Zone, kind: &str) -> String {
    let suffix = match kind {
        "first" => "First",
        "even" => "Even",
        _ => "",
    };
    let number = number_of(page, zone).filter(|_| kind != "first").map(|at| (at, page.text("pageNumberFormat")));
    let mark = if zone == Zone::Header { format!("{}{}", page.text("watermark"), text_of(page.get("watermarkOptions"))) } else { String::new() };
    format!("{:?}{number:?}{mark}", page.text(&format!("{}{suffix}", zone.name())))
}

pub fn same_look(old: Attrs<'_>, new: Attrs<'_>) -> bool {
    let styled = |page: Attrs<'_>| KEYED.iter().map(|entry| keyed_style(*entry, page, entry.1)).chain([defaults(page)]).chain(background(page)).collect::<Vec<_>>();
    let regions = [Zone::Header, Zone::Footer].into_iter().all(|zone| KINDS.iter().all(|kind| signature(old, zone, kind) == signature(new, zone, kind)));
    let properties = text_of(old.get("properties")) == text_of(new.get("properties"));
    changes(old, new).is_empty() && regions && properties && switches(old) == switches(new) && styled(old) == styled(new)
}

fn is_reference(node: &Node, area: (Zone, &str)) -> bool {
    matches!(node, Node::Element(element) if &*element.name == area.0.tag() && element.attr("type").unwrap_or("default") == area.1)
}

fn relaid(section: &mut Element, first: &Element, changes: &Changes) {
    for (name, look) in changes {
        let own = section.child(name).cloned();
        if own.as_ref() != first.child(name) {
            continue;
        }
        remove(section, name);
        let Some(mut look) = look.clone() else { continue };
        for edge in OWN_EDGES {
            if let Some(kept) = own.as_ref().filter(|_| *name == "pgMar").and_then(|own| own.get(edge)) {
                look.set(edge, kept);
            }
        }
        put(section, look, SECTION);
    }
}

impl Writer<'_> {
    fn wanted(&mut self, old: Attrs<'_>, body: &mut Element) -> Vec<((Zone, &'static str), Option<Element>)> {
        let mut known: Vec<Node> = Vec::new();
        each_section(body, &mut |section| known.extend(section.elements().filter(|child| child.name.ends_with("Reference")).cloned().map(Node::Element)));
        let page = self.page;
        let mut out = Vec::new();
        for zone in [Zone::Header, Zone::Footer] {
            for kind in KINDS {
                let find = |list: Vec<Area<'_>>| list.iter().any(|area| (area.zone, area.kind) == (zone, kind));
                let area = areas(page).into_iter().find(|area| (area.zone, area.kind) == (zone, kind));
                let differs = signature(old, zone, kind) != signature(page, zone, kind);
                let absent = !known.iter().any(|node| is_reference(node, (zone, kind))) && !find(areas(old));
                match area {
                    Some(area) if differs || absent => out.push(((zone, kind), Some(self.reference(&area)))),
                    None if differs && kind == "default" => out.push(((zone, kind), None)),
                    _ => {}
                }
            }
        }
        out
    }

    pub fn repage(&mut self, old: Attrs<'_>, first: &Element, body: &mut Element) {
        let changes = changes(old, self.page);
        let mut references = self.wanted(old, body);
        each_section(body, &mut |section| {
            relaid(section, first, &changes);
            for (area, fresh) in &mut references {
                section.children.retain(|node| !is_reference(node, *area));
                if let Some(own) = fresh.take() {
                    place(section, own, SECTION);
                }
            }
        });
    }
}
