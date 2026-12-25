use crate::node::Node;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BreakKind {
    Page,
    Next,
    Column,
    Continuous,
    Even,
    Odd,
    Wrap,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Turn {
    Page,
    Column,
    Even,
    Odd,
}

const NAMES: [(BreakKind, &str); 7] = [
    (BreakKind::Page, "page"),
    (BreakKind::Next, "next"),
    (BreakKind::Column, "column"),
    (BreakKind::Continuous, "continuous"),
    (BreakKind::Even, "even"),
    (BreakKind::Odd, "odd"),
    (BreakKind::Wrap, "wrap"),
];

impl BreakKind {
    pub fn of(node: &Node) -> Self {
        let name = node.word("kind").unwrap_or_default();
        Self::parse(&name).unwrap_or(Self::Page)
    }

    pub fn parse(name: &str) -> Option<Self> {
        NAMES.iter().find(|entry| entry.1 == name).map(|entry| entry.0)
    }

    pub fn name(self) -> &'static str {
        NAMES.iter().find(|entry| entry.0 == self).map_or("page", |entry| entry.1)
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Page => "NGẮT TRANG (PAGE BREAK)",
            Self::Next => "Ngắt phần: trang kế tiếp",
            Self::Column => "Ngắt cột",
            Self::Continuous => "Ngắt phần: liên tục",
            Self::Even => "Ngắt phần: trang chẵn",
            Self::Odd => "Ngắt phần: trang lẻ",
            Self::Wrap => "",
        }
    }

    pub fn turn(self) -> Option<Turn> {
        match self {
            Self::Page | Self::Next => Some(Turn::Page),
            Self::Column => Some(Turn::Column),
            Self::Even => Some(Turn::Even),
            Self::Odd => Some(Turn::Odd),
            Self::Continuous | Self::Wrap => None,
        }
    }

    pub fn starts_section(self) -> bool {
        matches!(self, Self::Next | Self::Continuous | Self::Even | Self::Odd)
    }

    pub fn margin(self) -> f32 {
        match self {
            Self::Continuous => 8.0,
            Self::Wrap => 0.0,
            _ => 24.0,
        }
    }

    pub fn height(self) -> f32 {
        match self {
            Self::Page => 2.0,
            Self::Wrap => 0.0,
            _ => 14.0,
        }
    }
}
