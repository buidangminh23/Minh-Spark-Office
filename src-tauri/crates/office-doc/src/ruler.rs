use crate::document::Document;
use crate::tree;
use crate::view::View;

pub const INDENT_STEP: f64 = 48.0;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Edge {
    pub start: f64,
    pub length: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Indents {
    pub first: f64,
    pub left: f64,
    pub right: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Margins {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

impl View {
    pub fn margins(&self) -> Margins {
        let sheet = &self.sheet;
        Margins { top: sheet.top.into(), right: sheet.right.into(), bottom: sheet.bottom.into(), left: sheet.left.into() }
    }

    pub fn page_edges(&self) -> (Edge, Edge) {
        let zoom = f64::from(self.zoom());
        let (across, down) = self.scrolled();
        let page = self.current_page();
        let across = Edge { start: (self.page_left(page) - across) * zoom, length: f64::from(self.sheet.width) * zoom };
        let down = Edge { start: (self.page_top(page) - down) * zoom, length: f64::from(self.paper_height()) * zoom };
        (across, down)
    }
}

impl Document {
    pub fn indents(&self) -> Indents {
        let node = tree::node_at(self.blocks(), &self.selection().head.path);
        let of = |key: &str| node.and_then(|node| node.number(key)).unwrap_or_default();
        Indents { first: of("firstLine"), left: of("indent") * INDENT_STEP, right: of("indentRight") }
    }
}
