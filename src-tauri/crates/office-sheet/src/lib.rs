mod address;
mod axis;
mod book;
mod calc;
mod cell;
mod document;
mod error;
mod filter;
mod format;
mod formula;
mod input;
mod layers;
mod links;
mod look;
mod moves;
mod paint;
mod structure;
mod support;
mod transfer;
mod view;

pub use address::{cell_name, column_name, Area, MAX_COLUMNS, MAX_ROWS};
pub use book::{Freeze, Line, Sheet, SheetId, Style};
pub use cell::{Cell, StyleRef, Value};
pub use document::{flag, set_flag, Change, Document, Focus, Opened};
pub use error::SheetError;
pub use format::{with_decimals, Shown, Tint, GENERAL_PATTERN, TEXT_PATTERN};
pub use formula::{quoted_sheet, references, shifted, Axis, Reference};
pub use links::Target;
pub use moves::Move;
pub use paint::Painter;
pub use structure::NameProblem;
pub use support::Missing;
pub use transfer::{Clip, Paste};
pub use view::{Hit, Picked, View, HEADER_HEIGHT, HEADER_WIDTH};

#[cfg(test)]
mod layer_tests;
#[cfg(test)]
mod link_tests;
#[cfg(test)]
mod review_tests;
#[cfg(test)]
mod tests;
