use crate::error::DeckError;
use crate::links::safe_url;
use crate::package::Package;
use crate::xml::escape;

const NAMESPACE: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
pub const HEADER: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Relation {
    pub id: String,
    pub kind: String,
    pub target: String,
    pub external: bool,
}

#[derive(Clone, Debug, Default)]
pub struct Rels {
    pub items: Vec<Relation>,
}

pub fn rels_path(part: &str) -> String {
    let (folder, name) = part.rsplit_once('/').unwrap_or(("", part));
    if folder.is_empty() {
        return format!("_rels/{name}.rels");
    }
    format!("{folder}/_rels/{name}.rels")
}

pub fn resolve(base: &str, target: &str) -> String {
    if let Some(absolute) = target.strip_prefix('/') {
        return absolute.to_owned();
    }
    let mut segments: Vec<&str> = base.split('/').collect();
    segments.pop();
    for piece in target.split('/') {
        match piece {
            ".." => {
                segments.pop();
            }
            "." | "" => {}
            _ => segments.push(piece),
        }
    }
    segments.join("/")
}

impl Rels {
    pub fn raw(package: &Package, part: &str) -> Result<Self, DeckError> {
        let Some(root) = package.xml(&rels_path(part))? else { return Ok(Self::default()) };
        let read = |name: &str, node: &crate::xml::Node| node.attr(name).unwrap_or_default().to_owned();
        let items = root.descendants("Relationship").into_iter().map(|node| Relation {
            id: read("Id", node),
            kind: read("Type", node),
            target: read("Target", node),
            external: node.attr("TargetMode") == Some("External"),
        });
        Ok(Self { items: items.collect() })
    }

    pub fn read(package: &Package, part: &str) -> Result<Self, DeckError> {
        let mut rels = Self::raw(package, part)?;
        rels.items.retain(|item| !item.external || usable_link(item));
        for item in rels.items.iter_mut().filter(|item| !item.external) {
            item.target = resolve(part, &item.target);
        }
        Ok(rels)
    }

    pub fn get(&self, id: &str) -> Option<&Relation> {
        self.items.iter().rev().find(|item| item.id == id)
    }

    pub fn part(&self, id: &str) -> Option<&str> {
        self.get(id).filter(|item| !item.external).map(|item| item.target.as_str())
    }

    pub fn by_kind(&self, suffix: &str) -> Option<&str> {
        self.items.iter().find(|item| !item.external && item.kind.ends_with(suffix)).map(|item| item.target.as_str())
    }

    pub fn of_kind<'a>(&'a self, suffix: &'a str) -> impl Iterator<Item = &'a Relation> {
        self.items.iter().filter(move |item| !item.external && item.kind.ends_with(suffix))
    }

    pub fn add(&mut self, kind: &str, target: &str) -> String {
        self.push(kind, target, false)
    }

    pub fn add_external(&mut self, kind: &str, target: &str) -> String {
        self.push(kind, target, true)
    }

    fn push(&mut self, kind: &str, target: &str, external: bool) -> String {
        if let Some(known) = self.items.iter().find(|item| item.kind == kind && item.target == target && item.external == external) {
            return known.id.clone();
        }
        let id = format!("rId{}", self.free_number());
        self.items.push(Relation { id: id.clone(), kind: kind.to_owned(), target: target.to_owned(), external });
        id
    }

    pub fn free_number(&self) -> u32 {
        self.items.iter().filter_map(|item| item.id.strip_prefix("rId")?.parse::<u32>().ok()).max().unwrap_or(0).saturating_add(1)
    }

    pub fn put(&mut self, id: &str, kind: &str, target: &str) {
        self.items.push(Relation { id: id.to_owned(), kind: kind.to_owned(), target: target.to_owned(), external: false });
    }

    pub fn xml(&self) -> String {
        let items: String = self.items.iter().map(|item| {
            let mode = if item.external { " TargetMode=\"External\"" } else { "" };
            format!("<Relationship Id=\"{}\" Type=\"{}\" Target=\"{}\"{mode}/>", escape(&item.id), escape(&item.kind), escape(&item.target))
        }).collect();
        format!("{HEADER}<Relationships xmlns=\"{NAMESPACE}\">{items}</Relationships>")
    }
}

fn usable_link(item: &Relation) -> bool {
    let media = ["/hyperlink", "/video", "/audio"].iter().any(|kind| item.kind.ends_with(kind));
    item.kind.ends_with("/image") || (media && safe_url(&item.target).is_some())
}
