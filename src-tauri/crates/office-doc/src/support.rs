use crate::backdrop::is_unreadable;
use crate::fields::Fields;
use crate::ink;
use crate::inline::Picture;
use crate::vector;
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Missing {
    Html,
    Structure,
    Shape,
    Comments,
    Ink,
    Watermark,
    LinkedImage,
    Unknown,
}

pub type Found = BTreeSet<Missing>;

const PICTURE_TYPES: [&str; 6] = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/jpg;base64,", "data:image/webp;base64,", "data:image/gif;base64,", "data:image/bmp;base64,"];

pub fn is_embedded(source: &str) -> bool {
    source.starts_with(vector::PREFIX) || PICTURE_TYPES.iter().any(|kind| source.starts_with(kind))
}

fn note(found: &mut Found, checks: &[(bool, Missing)]) {
    found.extend(checks.iter().filter(|check| check.0).map(|check| check.1));
}

pub fn check_picture(picture: &Picture, found: &mut Found) {
    note(found, &[(!picture.source().is_some_and(is_embedded), Missing::LinkedImage)]);
}

pub fn check_page(page: &Fields, found: &mut Found) {
    note(found, &[
        (ink::read(page).is_none(), Missing::Ink),
        (is_unreadable(page), Missing::Watermark),
    ]);
}
