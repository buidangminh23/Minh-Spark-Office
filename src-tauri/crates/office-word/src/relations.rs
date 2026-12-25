use crate::error::WordError;
use crate::package::Package;
use std::collections::HashMap;

const MAIN_PART: &str = "word/document.xml";

#[derive(Clone, Debug, PartialEq)]
pub struct Relation {
    pub kind: String,
    pub target: String,
    pub external: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Relations {
    folder: String,
    order: Vec<String>,
    entries: HashMap<String, Relation>,
}

pub fn relations_path(part: &str) -> String {
    let (folder, name) = part.rsplit_once('/').unwrap_or(("", part));
    if folder.is_empty() { format!("_rels/{name}.rels") } else { format!("{folder}/_rels/{name}.rels") }
}

pub fn resolve(folder: &str, target: &str) -> String {
    let joined = if target.starts_with('/') { target.to_owned() } else { format!("{folder}/{target}") };
    let mut parts: Vec<&str> = Vec::new();
    for part in joined.split('/') {
        match part {
            "" | "." => {}
            ".." => drop(parts.pop()),
            part => parts.push(part),
        }
    }
    parts.join("/")
}

impl Relations {
    pub fn of(package: &mut Package<'_>, part: &str) -> Result<Self, WordError> {
        let folder = part.rsplit_once('/').map_or("", |(folder, _)| folder).to_owned();
        let mut relations = Self { folder, ..Self::default() };
        let Some(root) = package.xml(&relations_path(part))? else { return Ok(relations) };
        for element in root.children("Relationship") {
            let get = |name| element.get(name).unwrap_or_default().to_owned();
            let relation = Relation { kind: get("Type").rsplit('/').next().unwrap_or_default().to_owned(), target: get("Target"), external: element.get("TargetMode") == Some("External") };
            let id = get("Id");
            if relations.entries.insert(id.clone(), relation).is_none() {
                relations.order.push(id);
            }
        }
        Ok(relations)
    }

    pub fn get(&self, id: &str) -> Option<&Relation> {
        self.entries.get(id)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &Relation)> {
        self.order.iter().filter_map(|id| Some((id.as_str(), self.entries.get(id)?)))
    }

    pub fn path(&self, relation: &Relation) -> String {
        resolve(&self.folder, &relation.target)
    }

    pub fn path_of_kind(&self, kind: &str) -> Option<String> {
        self.iter().find(|(_, relation)| relation.kind == kind && !relation.external).map(|(_, relation)| self.path(relation))
    }
}

pub fn main_part(package: &mut Package<'_>) -> Result<String, WordError> {
    let root = Relations::of(package, "")?;
    let named = root.path_of_kind("officeDocument").and_then(|path| package.actual_name(&path));
    Ok(named.unwrap_or_else(|| MAIN_PART.to_owned()))
}
