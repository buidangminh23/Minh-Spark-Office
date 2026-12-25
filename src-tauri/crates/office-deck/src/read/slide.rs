use super::animations::{self, Scene};
use super::comments;
use super::deck::Deck;
use super::env::{Env, Layer, ShapeIds};
use super::frame::Transform;
use super::shapes::Place;
use super::{footer, frames, tree};
use crate::error::DeckError;
use crate::js::{Fields, Lookup, Object};
use crate::theme::{default_map, Fill, Names, Palette, Theme};
use crate::transitions;
use crate::xml::Node;
use std::cell::RefCell;
use std::collections::VecDeque;

const LAYER_MEDIA_LIMIT: usize = 300 * 1024;
const FIRST_LEVEL: usize = 10;
const WHITE: &str = "#FFFFFF";

pub struct Slide {
    pub fields: Object,
    pub watermark: Option<Object>,
    pub footer: Option<Object>,
}

pub struct Source<'a> {
    pub number: usize,
    pub root: Node,
    pub own: Layer,
    pub layout: Option<&'a Layer>,
    pub master: Option<&'a Layer>,
    pub theme: &'a Theme,
}

struct Maps {
    master: Names,
    layout: Names,
    slide: Names,
}

fn override_map(base: &Names, layer: Option<&Node>) -> Names {
    let own = layer.and_then(|root| root.path(&["p:clrMapOvr", "a:overrideClrMapping"]));
    base.clone().into_iter().chain(own.into_iter().flat_map(|node| node.attrs.clone())).collect()
}

impl Maps {
    fn read(source: &Source) -> Self {
        let own = source.master.and_then(|layer| layer.root.child("p:clrMap"));
        let master: Names = default_map().into_iter().chain(own.into_iter().flat_map(|node| node.attrs.clone())).collect();
        let layout = override_map(&master, source.layout.map(|layer| &layer.root));
        let slide = override_map(&layout, Some(&source.root));
        Self { master, layout, slide }
    }
}

pub fn read(mut source: Source, deck: &Deck) -> Result<Slide, DeckError> {
    let maps = Maps::read(&source);
    let shape_ids = RefCell::new(ShapeIds::default());
    let diagrams: RefCell<VecDeque<String>> = RefCell::new(frames::drawings(&source.own).collect());
    let animated = animated(&source.root);
    let mut tree_node = tree_of(&mut source.root).map(std::mem::take).ok_or(DeckError::InvalidSlide(source.number))?;
    let env = Env {
        shared: &deck.shared,
        palette: Palette { theme: source.theme, map: &maps.slide, placeholder: None },
        rels: &source.own.rels,
        layout: source.layout,
        master: source.master,
        slide_number: source.number,
        media_limit: None,
        diagrams: &diagrams,
        shape_ids: Some(&shape_ids),
    };
    let mut elements = layer_elements(&source, &maps, &env);
    let watermark = take_watermark(&mut tree_node, &env);
    let footer = footer::take(&mut tree_node, &env, &animated);
    elements.extend(tree::elements(&tree_node, &env, &whole(false)));
    let shapes = shape_ids.borrow();
    let ratio = deck.shared.slide[0] / deck.shared.slide[1];
    animations::read(&source.root, Scene { elements: &mut elements, shapes: &shapes, ratio });
    put_shape_ids(&mut elements, &shapes);
    let mut fields = fields_of(&source, deck, &env);
    let comments = comments_of(&source, deck, &shapes)?;
    fields.put_some("comments", Some(comments).filter(|comments| !comments.is_empty()));
    elements.iter_mut().enumerate().for_each(|(order, element)| element.put("zIndex", FIRST_LEVEL + order));
    fields.put("elements", elements);
    Ok(Slide { fields, watermark, footer })
}

fn animated(root: &Node) -> Vec<String> {
    root.first("p:timing").map(|timing| timing.descendants("p:spTgt").iter().filter_map(|node| node.attr("spid")).map(str::to_owned).collect()).unwrap_or_default()
}

fn fields_of(source: &Source, deck: &Deck, env: &Env) -> Object {
    let mut fields = Object::new();
    fields.put("id", deck.shared.slide_ids[&deck.slide_paths[source.number - 1]].as_str());
    fields.put("layout", if source.number == 1 { "title" } else { "title-content" });
    fields.put("background", background(source, env));
    fields.put("transition", transitions::read(&source.root));
    fields.put_flag("hidden", source.root.is_off("show"));
    fields
}

const IDENTITY: &Transform = &Transform::IDENTITY;

fn whole(skip_placeholders: bool) -> Place<'static> {
    Place { transform: IDENTITY, group: None, skip_placeholders }
}

fn tree_of(root: &mut Node) -> Option<&mut Node> {
    let data = root.children.iter_mut().find(|node| node.name == "p:cSld")?;
    data.children.iter_mut().find(|node| node.name == "p:spTree")
}

fn layer_elements(source: &Source, maps: &Maps, env: &Env) -> Vec<Object> {
    let hidden = source.root.is_off("showMasterSp");
    let layout = source.layout.filter(|_| !hidden);
    let master = source.master.filter(|_| !hidden && !source.layout.is_some_and(|layer| layer.root.is_off("showMasterSp")));
    let none = RefCell::new(VecDeque::new());
    let read = |(layer, map): (&Layer, &Names)| {
        let own = Env { palette: Palette { map, ..env.palette }, rels: &layer.rels, media_limit: Some(LAYER_MEDIA_LIMIT), diagrams: &none, shape_ids: None, ..*env };
        layer.root.path(&["p:cSld", "p:spTree"]).map(|tree| tree::elements(tree, &own, &whole(true))).unwrap_or_default()
    };
    master.map(|layer| (layer, &maps.master)).into_iter().chain(layout.map(|layer| (layer, &maps.layout))).flat_map(read).collect()
}

fn take_watermark(tree: &mut Node, env: &Env) -> Option<Object> {
    let index = tree.children.iter().position(footer::is_watermark)?;
    let found = footer::watermark(&tree.children[index], env)?;
    tree.children.remove(index);
    Some(found)
}

fn put_shape_ids(elements: &mut [Object], shapes: &ShapeIds) {
    let owners: std::collections::BTreeMap<&str, u64> = shapes.items.iter().rev().filter_map(|(id, members)| Some((id.trim().parse::<u64>().ok().filter(|id| *id > 0)?, members))).flat_map(|(id, members)| members.iter().map(move |member| (member.as_str(), id))).collect();
    for element in elements {
        let owner = element.text("id").and_then(|id| owners.get(id)).copied();
        element.put_some("sourceShapeId", owner);
    }
}

fn comments_of(source: &Source, deck: &Deck, shapes: &ShapeIds) -> Result<Vec<Object>, DeckError> {
    let context = comments::Context { authors: &deck.authors, size: deck.shared.slide, shapes };
    let mut found = Vec::new();
    for relation in source.own.rels.of_kind("/comments") {
        found.extend(comments::read(deck.shared.package.xml(&relation.target)?.as_ref(), &context));
    }
    Ok(found)
}

fn background(source: &Source, env: &Env) -> Object {
    let own = own_background(&source.root, env);
    let layer = |layer: Option<&Layer>| layer.and_then(|layer| own_background(&layer.root, &Env { rels: &layer.rels, ..*env }));
    own.or_else(|| layer(source.layout)).or_else(|| layer(source.master)).unwrap_or_else(|| paint("solid", WHITE.to_owned()))
}

fn paint(kind: &str, value: String) -> Object {
    let mut background = Object::new();
    background.put("type", kind);
    background.put("value", value);
    background
}

fn own_background(root: &Node, env: &Env) -> Option<Object> {
    let node = root.path(&["p:cSld", "p:bg"])?;
    match env.palette.fill(node.child("p:bgPr")) {
        Some(Fill::Solid(color)) => return Some(paint("solid", color.css())),
        Some(Fill::Gradient(css)) => return Some(paint("gradient", css)),
        Some(Fill::Picture(id)) => {
            if let Some(source) = env.picture(Some(&id)) {
                return Some(paint("image", format!("url(\"{source}\") center / cover no-repeat")));
            }
        }
        _ => {}
    }
    env.palette.color_in(node.child("p:bgRef")).map(|color| paint("solid", color.css()))
}
