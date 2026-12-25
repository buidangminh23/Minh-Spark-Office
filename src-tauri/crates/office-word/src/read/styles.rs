use super::theme::{safe_font, Theme};
use crate::xml::{Element, Node};
use std::collections::HashMap;

const MAX_CHAIN: usize = 12;
const PAGE_LEVEL: [&str; 4] = ["rFonts", "sz", "szCs", "lang"];

#[derive(Clone, Debug, Default)]
pub struct Style {
    pub name: String,
    pub based_on: Option<String>,
    pub paragraph: Option<Element>,
    pub run: Option<Element>,
    pub table: Option<Element>,
}

#[derive(Debug, Default)]
pub struct Styles {
    entries: HashMap<String, Style>,
    default_paragraph: Option<String>,
    default_table: Option<String>,
    page_level: Vec<Style>,
    pub base_run: Option<Element>,
    pub base_paragraph: Option<Element>,
    pub theme: Theme,
}

fn is_true(value: Option<&str>) -> bool {
    matches!(value, Some("1" | "true" | "on"))
}

fn without_page_level(style: &Style) -> Style {
    let mut style = style.clone();
    if let Some(run) = &mut style.run {
        run.children.retain(|node| !matches!(node, Node::Element(element) if PAGE_LEVEL.contains(&element.local())));
    }
    style
}

impl Styles {
    pub fn read(root: Option<Element>, theme: Theme) -> Self {
        let mut styles = Self { theme, ..Self::default() };
        let Some(root) = root else { return styles };
        styles.base_run = root.find("rPrDefault").and_then(|defaults| defaults.child("rPr")).cloned();
        styles.base_paragraph = root.find("pPrDefault").and_then(|defaults| defaults.child("pPr")).cloned();
        for element in root.children("style") {
            let Some(id) = element.attr("styleId") else { continue };
            if is_true(element.attr("default")) {
                match element.attr("type") {
                    Some("paragraph") => styles.default_paragraph = Some(id.to_owned()),
                    Some("table") => styles.default_table = Some(id.to_owned()),
                    _ => {}
                }
            }
            let part = |name: &str| element.child(name).cloned();
            let name = element.child_attr("name", "val").unwrap_or(id).to_owned();
            styles.entries.insert(id.to_owned(), Style { name, based_on: element.child_attr("basedOn", "val").map(str::to_owned), paragraph: part("pPr"), run: part("rPr"), table: part("tblPr") });
        }
        styles.page_level = styles.chain_of(styles.default_paragraph.as_deref()).into_iter().map(without_page_level).collect();
        styles
    }

    fn chain_of(&self, id: Option<&str>) -> Vec<&Style> {
        let mut chain = Vec::new();
        let mut current = id;
        while let Some(style) = current.and_then(|id| self.entries.get(id)) {
            if chain.len() >= MAX_CHAIN {
                break;
            }
            chain.push(style);
            current = style.based_on.as_deref();
        }
        chain.reverse();
        chain
    }

    pub fn chain(&self, id: Option<&str>) -> Vec<&Style> {
        self.chain_of(id)
    }

    pub fn paragraph_chain(&self, id: Option<&str>) -> Vec<&Style> {
        match id {
            Some(_) => self.chain_of(id),
            None => self.page_level.iter().collect(),
        }
    }

    pub fn table_chain(&self, id: Option<&str>) -> Vec<&Style> {
        self.chain_of(id.or(self.default_table.as_deref()))
    }

    pub fn id_of(&self, name: &str) -> Option<&str> {
        self.entries.iter().filter(|(_, style)| style.name.eq_ignore_ascii_case(name)).map(|(id, _)| id.as_str()).min()
    }

    pub fn by_name(&self, name: &str) -> Option<&Style> {
        self.entries.get(self.id_of(name)?)
    }

    pub fn font(&self, fonts: Option<&Element>) -> Option<String> {
        let fonts = fonts?;
        let themed = ["asciiTheme", "hAnsiTheme"].iter().find_map(|name| fonts.attr(name)).and_then(|kind| self.theme.font(kind));
        let direct = || ["ascii", "hAnsi", "cs"].iter().find_map(|name| fonts.attr(name)).and_then(safe_font);
        themed.map(str::to_owned).or_else(direct)
    }
}
