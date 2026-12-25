use crate::fields::Fields;
use crate::inline::Inline;
use serde_json::Value as Json;
use std::sync::Arc;

pub type Blocks = Vec<Arc<Node>>;
pub type Attrs = Option<Arc<Fields>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Paragraph,
    Heading,
    CodeBlock,
    BulletList,
    OrderedList,
    TaskList,
    ListItem,
    TaskItem,
    Quote,
    Rule,
    PageBreak,
    Table,
    Row,
    Cell,
    HeaderCell,
    Contents,
    Figures,
    Sources,
    Index,
    EndNotes,
    Authorities,
    Video,
    TextBox,
    Columns,
    ShapeGroup,
}

const NAMES: [(Kind, &str); 25] = [
    (Kind::Paragraph, "paragraph"),
    (Kind::Heading, "heading"),
    (Kind::CodeBlock, "codeBlock"),
    (Kind::BulletList, "bulletList"),
    (Kind::OrderedList, "orderedList"),
    (Kind::TaskList, "taskList"),
    (Kind::ListItem, "listItem"),
    (Kind::TaskItem, "taskItem"),
    (Kind::Quote, "blockquote"),
    (Kind::Rule, "horizontalRule"),
    (Kind::PageBreak, "pageBreak"),
    (Kind::Table, "table"),
    (Kind::Row, "tableRow"),
    (Kind::Cell, "tableCell"),
    (Kind::HeaderCell, "tableHeader"),
    (Kind::Contents, "tableOfContents"),
    (Kind::Figures, "figureList"),
    (Kind::Sources, "bibliography"),
    (Kind::Index, "docIndex"),
    (Kind::EndNotes, "endnoteList"),
    (Kind::Authorities, "authorityList"),
    (Kind::Video, "videoEmbed"),
    (Kind::TextBox, "textBox"),
    (Kind::Columns, "columnSection"),
    (Kind::ShapeGroup, "shapeGroup"),
];

impl Kind {
    pub fn parse(name: &str) -> Option<Self> {
        NAMES.iter().find(|entry| entry.1 == name).map(|entry| entry.0)
    }

    pub fn name(self) -> &'static str {
        NAMES.iter().find(|entry| entry.0 == self).map_or("", |entry| entry.1)
    }

    pub fn is_text(self) -> bool {
        matches!(self, Self::Paragraph | Self::Heading | Self::CodeBlock)
    }

    pub fn is_leaf(self) -> bool {
        matches!(self, Self::Rule | Self::PageBreak | Self::Video) || self.is_generated()
    }

    pub fn is_generated(self) -> bool {
        matches!(self, Self::Contents | Self::Figures | Self::Sources | Self::Index | Self::EndNotes | Self::Authorities)
    }

    pub fn is_list(self) -> bool {
        matches!(self, Self::BulletList | Self::OrderedList | Self::TaskList)
    }

    pub fn is_item(self) -> bool {
        matches!(self, Self::ListItem | Self::TaskItem)
    }

    pub fn is_cell(self) -> bool {
        matches!(self, Self::Cell | Self::HeaderCell)
    }

    pub fn is_box(self) -> bool {
        matches!(self, Self::TextBox | Self::Columns | Self::ShapeGroup)
    }

    pub fn isolates(self) -> bool {
        self.is_cell() || self == Self::TextBox
    }

    pub fn holds_group(self) -> bool {
        self.is_cell() || self.is_box() || self == Self::Quote
    }

    pub fn item(self) -> Self {
        if self == Self::TaskList { Self::TaskItem } else { Self::ListItem }
    }

    pub fn holds(self, child: Self) -> bool {
        match self {
            Self::TaskList => child == Self::TaskItem,
            Self::BulletList | Self::OrderedList => child == Self::ListItem,
            Self::Table => child == Self::Row,
            Self::Row => child.is_cell(),
            Self::ShapeGroup => child == Self::TextBox,
            _ => !child.is_item() && !child.is_cell() && child != Self::Row,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Body {
    Text(Inline),
    Blocks(Blocks),
    Leaf,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Node {
    pub kind: Kind,
    pub attrs: Attrs,
    pub rest: Attrs,
    pub body: Body,
}

impl Node {
    pub fn text(kind: Kind, text: Inline) -> Arc<Self> {
        Arc::new(Self { kind, attrs: None, rest: None, body: Body::Text(text) })
    }

    pub fn paragraph() -> Arc<Self> {
        Self::text(Kind::Paragraph, Inline::default())
    }

    pub fn group(kind: Kind, children: Blocks) -> Arc<Self> {
        Arc::new(Self { kind, attrs: None, rest: None, body: Body::Blocks(children) })
    }

    pub fn leaf(kind: Kind) -> Arc<Self> {
        Arc::new(Self { kind, attrs: None, rest: None, body: Body::Leaf })
    }

    pub fn with(self: Arc<Self>, attrs: Fields) -> Arc<Self> {
        let mut node = Arc::unwrap_or_clone(self);
        node.attrs = Some(Arc::new(attrs));
        Arc::new(node)
    }

    pub fn like(&self, children: Blocks) -> Arc<Self> {
        Arc::new(Self { kind: self.kind, attrs: self.attrs.clone(), rest: self.rest.clone(), body: Body::Blocks(children) })
    }

    pub fn children(&self) -> &[Arc<Self>] {
        match &self.body {
            Body::Blocks(children) => children,
            _ => &[],
        }
    }

    pub fn children_mut(&mut self) -> Option<&mut Blocks> {
        match &mut self.body {
            Body::Blocks(children) => Some(children),
            _ => None,
        }
    }

    pub fn inline(&self) -> Option<&Inline> {
        match &self.body {
            Body::Text(inline) => Some(inline),
            _ => None,
        }
    }

    pub fn inline_mut(&mut self) -> Option<&mut Inline> {
        match &mut self.body {
            Body::Text(inline) => Some(inline),
            _ => None,
        }
    }

    pub fn number(&self, key: &str) -> Option<f64> {
        self.attrs.as_ref()?.number(key)
    }

    pub fn word(&self, key: &str) -> Option<String> {
        self.attrs.as_ref()?.text(key).filter(|text| !text.is_empty())
    }

    pub fn flag(&self, key: &str) -> bool {
        self.attrs.as_ref().is_some_and(|attrs| attrs.flag(key))
    }

    pub fn set(&mut self, key: &str, value: &Json) {
        if value.is_null() && self.attrs.as_ref().is_none_or(|attrs| attrs.raw(key).is_none()) {
            return;
        }
        Arc::make_mut(self.attrs.get_or_insert_with(Arc::default)).set(key, value);
    }

    pub fn level(&self) -> u8 {
        self.number("level").map_or(1, |level| level.clamp(1.0, 6.0) as u8)
    }
}
