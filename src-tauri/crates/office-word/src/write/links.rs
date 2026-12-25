use crate::names::relationship;
use crate::xml::Element;
use std::collections::{HashMap, HashSet};

const SPACE: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

#[derive(Clone, Debug)]
pub struct Links {
    root: Element,
    known: HashMap<(String, String), String>,
    taken: HashSet<String>,
    next: usize,
}

impl Default for Links {
    fn default() -> Self {
        Self::over(None)
    }
}

impl Links {
    pub fn over(root: Option<Element>) -> Self {
        let root = root.unwrap_or_else(|| Element::new("Relationships").with("xmlns", SPACE));
        let taken = root.elements().filter_map(|link| link.get("Id")).map(str::to_owned).collect();
        Self { root, known: HashMap::new(), taken, next: 1 }
    }

    fn fresh(&mut self) -> String {
        loop {
            let id = format!("rId{}", self.next);
            self.next += 1;
            if self.taken.insert(id.clone()) {
                return id;
            }
        }
    }

    fn link(&mut self, kind: String, target: &str, external: bool) -> String {
        let key = (kind, target.to_owned());
        if let Some(id) = self.known.get(&key) {
            return id.clone();
        }
        let id = self.fresh();
        let link = Element::new("Relationship").with("Id", &id).with("Type", &key.0).with("Target", target);
        self.root.push(if external { link.with("TargetMode", "External") } else { link });
        self.known.insert(key, id.clone());
        id
    }

    pub fn add(&mut self, kind: &str, target: &str) -> String {
        self.link(relationship(kind), target, false)
    }

    pub fn typed(&mut self, kind: &str, target: &str) -> String {
        self.link(kind.to_owned(), target, false)
    }

    pub fn outside(&mut self, kind: &str, target: &str) -> String {
        self.link(relationship(kind), target, true)
    }

    pub fn is_empty(&self) -> bool {
        self.root.children.is_empty()
    }

    pub fn target_of(&self, kind: &str) -> Option<&str> {
        let ending = format!("/{kind}");
        self.root.elements().find(|link| link.get("Type").is_some_and(|own| own.ends_with(&ending)) && link.get("TargetMode") != Some("External"))?.get("Target")
    }

    pub fn to_document(&self) -> Vec<u8> {
        self.root.to_document()
    }
}
