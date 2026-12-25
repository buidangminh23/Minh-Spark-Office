use crate::atom::AtomKind;
use crate::backdrop::is_unreadable;
use crate::fields::Fields;
use crate::inline::Picture;
use crate::node::{Kind, Node};
use crate::vector;
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Missing {
    Html,
    Structure,
    Shape,
    Equation,
    TrackedChanges,
    Comments,
    Protection,
    Ink,
    Watermark,
    FloatingImage,
    LinkedImage,
    Unknown,
}

pub type Found = BTreeSet<Missing>;

const PICTURE_TYPES: [&str; 6] = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/jpg;base64,", "data:image/webp;base64,", "data:image/gif;base64,", "data:image/bmp;base64,"];

pub fn is_embedded(source: &str) -> bool {
    source.starts_with(vector::PREFIX) || PICTURE_TYPES.iter().any(|kind| source.starts_with(kind))
}

pub fn unknown_node(name: &str) -> Missing {
    match name {
        "shapeGroup" => Missing::Shape,
        _ => Missing::Unknown,
    }
}

pub fn check_atom(kind: AtomKind, found: &mut Found) {
    note(found, &[(kind == AtomKind::Equation, Missing::Equation)]);
}

pub fn unknown_mark(name: &str) -> Missing {
    match name {
        "comment" => Missing::Comments,
        "insertion" | "deletion" | "formatChange" => Missing::TrackedChanges,
        _ => Missing::Unknown,
    }
}

fn is_not(attrs: &Fields, key: &str, plain: &[&str]) -> bool {
    attrs.has(key) && attrs.text(key).is_none_or(|value| !plain.contains(&value.as_str()))
}

fn note(found: &mut Found, checks: &[(bool, Missing)]) {
    found.extend(checks.iter().filter(|check| check.0).map(|check| check.1));
}

pub fn check_block(attrs: &Fields, found: &mut Found) {
    note(found, &[
        (attrs.has("insertedBreak") || attrs.has("deletedBreak"), Missing::TrackedChanges),
        (attrs.has("locked"), Missing::Protection),
    ]);
}

pub fn check_box(node: &Node, found: &mut Found) {
    note(found, &[
        (node.word("wordShape").is_some(), Missing::Shape),
        (node.kind == Kind::TextBox && node.flag("hidden"), Missing::Shape),
    ]);
}

pub fn check_picture(picture: &Picture, found: &mut Found) {
    let attrs = &picture.attrs;
    let over = matches!(attrs.text("wrap").as_deref(), Some("front" | "behind"));
    note(found, &[
        (over && attrs.text("position").as_deref() == Some("column"), Missing::FloatingImage),
        (!picture.source().is_some_and(is_embedded), Missing::LinkedImage),
    ]);
}

pub fn check_page(page: &Fields, found: &mut Found) {
    note(found, &[
        (page.has("ink"), Missing::Ink),
        (page.has("protectHash") || page.has("protectMode") || page.has("trackLock"), Missing::Protection),
        (is_unreadable(page), Missing::Watermark),
    ]);
}
