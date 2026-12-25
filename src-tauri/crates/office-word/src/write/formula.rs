use super::attrs::Attrs;
use super::build::valued;
use super::order::{put, RUN};
use super::run::sized;
use crate::math::from_latex;
use crate::xml::{Element, Node};

const FULL: f64 = 100.0;
const LEAST: f64 = 50.0;
const MOST: f64 = 300.0;
const BASE_SIZE: f64 = 24.0;

fn dress(element: &mut Element, looks: &[Element]) {
    let own = element.name.starts_with("w:") && element.is("rPr");
    if own {
        return looks.iter().for_each(|look| put(element, look.clone(), RUN));
    }
    for node in &mut element.children {
        if let Node::Element(child) = node {
            dress(child, looks);
        }
    }
}

pub fn inline(attrs: Attrs<'_>) -> Element {
    let mut math = from_latex(attrs.text("latex"));
    let mut looks: Vec<Element> = attrs.color("color").map(|color| valued("w:color", color)).into_iter().collect();
    let size = attrs.given("size").unwrap_or(FULL).clamp(LEAST, MOST);
    if size != FULL {
        looks.extend(sized((BASE_SIZE * size / FULL).round() as i64));
    }
    if !looks.is_empty() {
        dress(&mut math, &looks);
    }
    math
}
