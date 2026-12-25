mod animations;
mod charts;
mod comments;
mod deck;
mod env;
mod footer;
mod frame;
mod frames;
mod links;
mod notes;
mod pictures;
mod placeholder;
mod shapes;
mod slide;
mod tables;
mod text;
mod text_fields;
mod text_style;
mod tree;

use crate::error::DeckError;
use crate::js::Object;
use crate::package::Package;
use crate::Notice;

pub fn presentation(package: &Package, title: &str) -> Result<(Object, Vec<Notice>), DeckError> {
    deck::Deck::open(package)?.read(title)
}
