mod arrange;
mod background;
mod clones;
mod color;
mod dates;
mod document;
mod editing;
mod element;
mod elements;
mod error;
mod fields;
mod filters;
mod formatting;
mod gestures;
mod ids;
mod image_paint;
mod layer;
mod layout_table;
mod layouts;
mod links;
mod markers;
mod master;
mod paint;
mod pictures;
mod ranges;
mod runs;
mod scene;
mod shape_paint;
mod shape_table;
mod shapes;
mod slide;
mod slides;
mod support;
mod svg_path;
mod table;
mod text;
mod text_paint;
mod theme_table;
mod themes;
mod turn;
mod typing;
mod view;
mod words;

pub use arrange::{Align, Order, Spread};
pub use clones::Clip;
pub use document::{Aspect, Document, Focus, Grouping, Opened, SLIDE_HEIGHT};
pub use editing::{Erase, Motion};
pub use element::{Element, ElementId, Frame, Kind};
pub use elements::{ElementChange, LineStyle};
pub use error::SlideError;
pub use fields::Fields;
pub use formatting::TextLook;
pub use gestures::{Guides, Handle, Hit, Pointer};
pub use layouts::Layout;
pub use markers::Bullet;
pub use paint::{paint_slide, Painter};
pub use pictures::{data_url, Pictures};
pub use runs::Caps;
pub use shapes::{Heads, Shape, ShapeGroup, SHAPES};
pub use slide::Slide;
pub use support::Missing;
pub use text::{style_of, text_align, vertical_align, weight};
pub use themes::{themes, Look, Theme};
pub use turn::Direction;
pub use typing::{TextAlign, TextChange, VerticalAlign};
pub use view::View;
pub use words::{TextCase, WORD_ARTS};

#[cfg(test)]
mod paint_tests;
#[cfg(test)]
mod run_tests;
#[cfg(test)]
mod samples;
#[cfg(test)]
mod tests;
#[cfg(test)]
mod view_tests;
