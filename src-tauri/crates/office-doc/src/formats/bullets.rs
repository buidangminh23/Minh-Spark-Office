use crate::markers::{Bullet, ListPlace};
use crate::node::{Kind, Node};
use crate::units::MarkerShape;

pub(super) const CHECKED: &str = "\u{2611}";
pub(super) const UNCHECKED: &str = "\u{2610}";
const DISC: &str = "\u{2022}";
const CIRCLE: &str = "\u{25e6}";
const SQUARE: &str = "\u{25aa}";

pub(super) fn label(place: &ListPlace, index: usize, item: &Node) -> String {
    if place.kind == Kind::TaskList {
        return (if item.flag("checked") { CHECKED } else { UNCHECKED }).to_owned();
    }
    match place.bullet(index) {
        Bullet::Shape(MarkerShape::Circle) => CIRCLE.to_owned(),
        Bullet::Shape(MarkerShape::Square) => SQUARE.to_owned(),
        Bullet::Shape(_) => DISC.to_owned(),
        Bullet::Words(words) | Bullet::Prefix(words) => words.trim().to_owned(),
    }
}

pub(super) fn entered(list: &Node, outer: &[ListPlace]) -> Vec<ListPlace> {
    let mut places = outer.to_vec();
    places.push(ListPlace::of(list, outer));
    places
}

pub(super) fn step(places: &mut [ListPlace], index: usize) {
    if let Some(place) = places.last_mut() {
        place.current = place.first + index;
    }
}
