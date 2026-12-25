use super::tidy::{ids, retain};
use crate::error::WordError;
use crate::names::NAMESPACES;
use crate::package::{revised, Builder, Package};
use crate::relations::{main_part, relations_path, Relations};
use crate::write::attrs::Attrs;
use crate::write::links::Links;
use crate::write::order::{place, put, remove, SETTINGS};
use crate::write::parts::{core, declare, dressed, numbering, place as store, rooted, separators, settings, switches, CORE_LINK, EXTENDED_LINK};
use crate::write::Writer;
use crate::xml::{Element, Node};
use std::collections::HashSet;

const TYPES: &str = "[Content_Types].xml";
const CORE: &str = "docProps/core.xml";
const LOOSE: [&str; 6] = ["numbering", "styles", "settings", "footnotes", "endnotes", "comments"];
const DUBLIN: &str = "http://purl.org/dc/elements/1.1/";
const PROPERTIES: &str = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
const FIELDS: [(&str, &str, &str); 3] = [("subject", "dc", DUBLIN), ("creator", "dc", DUBLIN), ("keywords", "cp", PROPERTIES)];

pub struct Book<'a> {
    original: &'a [u8],
    package: Package<'a>,
    relations: Relations,
    pub main: String,
    out: Builder,
}

pub fn whole(root: Element) -> Element {
    let mut root = dressed(root);
    let declared = |prefix: &&str| NAMESPACES.iter().any(|known| known.0 == *prefix) || root.get(&format!("xmlns:{prefix}")).is_some();
    let kept = root.get("mc:Ignorable").map(|list| list.split_whitespace().filter(declared).collect::<Vec<_>>().join(" "));
    kept.into_iter().for_each(|kept| root.set("mc:Ignorable", kept));
    root
}

fn key_of(name: &str) -> &str {
    if name == "creator" { "author" } else { name }
}

fn renewed(root: &mut Element, name: &str, text: &str, space: (&str, &str)) {
    remove(root, name);
    if text.is_empty() {
        return;
    }
    let declared = format!("xmlns:{}", space.0);
    let own = Element::new(&format!("{}:{name}", space.0)).with(&declared, space.1).saying(text);
    root.push(own);
}

fn insert_before(root: &mut Element, fresh: Vec<Element>, later: &[&str]) {
    let at = root.children.iter().position(|node| matches!(node, Node::Element(child) if later.contains(&child.local())));
    let at = at.unwrap_or(root.children.len());
    root.children.splice(at..at, fresh.into_iter().map(Node::Element));
}

impl<'a> Book<'a> {
    pub fn open(original: &'a [u8]) -> Result<Self, WordError> {
        let mut package = Package::open(original)?;
        let main = main_part(&mut package)?;
        let relations = Relations::of(&mut package, &main)?;
        Ok(Self { original, package, relations, main, out: Builder::default() })
    }

    pub fn names(&self) -> &[String] {
        self.package.names()
    }

    pub fn is_typed(&self) -> bool {
        self.package.actual_name(TYPES).is_some()
    }

    pub fn main_text(&mut self) -> Result<Vec<u8>, WordError> {
        Ok(self.package.part(&self.main)?.unwrap_or_default())
    }

    pub fn links(&mut self) -> Result<Links, WordError> {
        Ok(Links::over(self.package.xml(&relations_path(&self.main))?))
    }

    pub fn root(&mut self, kind: &str) -> Result<Option<(String, Element)>, WordError> {
        let linked = self.relations.path_of_kind(kind).and_then(|path| self.package.actual_name(&path));
        let loose = || self.package.actual_name(&format!("word/{kind}.xml")).filter(|_| LOOSE.contains(&kind));
        let Some(path) = linked.or_else(loose) else { return Ok(None) };
        Ok(self.package.xml(&path)?.map(|root| (path, root)))
    }

    fn save(&mut self, path: &str, root: Element) {
        self.out.add(path, whole(root).to_document());
    }

    pub fn number(&mut self, writer: &mut Writer<'_>) -> Result<(), WordError> {
        let parts = writer.numbers.parts();
        if parts.1.is_empty() {
            return Ok(());
        }
        let Some((path, mut root)) = self.root("numbering")? else {
            writer.part("numbering", numbering(parts));
            return Ok(());
        };
        insert_before(&mut root, parts.0, &["num", "numIdMacAtCleanup"]);
        insert_before(&mut root, parts.1, &["numIdMacAtCleanup"]);
        self.save(&path, root);
        Ok(())
    }

    pub fn note(&mut self, writer: &mut Writer<'_>, body: &Element) -> Result<Vec<Element>, WordError> {
        let mut fresh = Vec::new();
        for shelf in writer.shelves() {
            let name = format!("{}s", shelf.kind);
            let Some((path, mut root)) = self.root(&name)? else {
                if !shelf.notes.is_empty() {
                    fresh.push(separators(shelf.kind));
                    writer.part(&name, shelf.document());
                }
                continue;
            };
            let used = ids(body, &format!("{}Reference", shelf.kind));
            let count = root.children.len();
            root.children.retain(|node| !matches!(node, Node::Element(note) if matches!(note.attr("type"), None | Some("normal")) && !used.contains(note.attr("id").unwrap_or_default())));
            if count != root.children.len() || !shelf.notes.is_empty() {
                self.save(&path, root.holding_all(shelf.notes));
            }
        }
        Ok(fresh)
    }

    pub fn comment(&mut self, writer: &mut Writer<'_>, gone: &HashSet<String>) -> Result<(), WordError> {
        let fresh = writer.comments.documents(writer.now);
        let Some((path, mut root)) = self.root("comments")? else {
            fresh.into_iter().for_each(|documents| writer.annotate(documents));
            return Ok(());
        };
        let (main, extended) = fresh.map(|documents| (documents.0.children, documents.1)).unwrap_or_default();
        if gone.is_empty() && main.is_empty() {
            return Ok(());
        }
        let is_gone = |own: &Element| gone.contains(own.attr("id").unwrap_or_default());
        let lost: HashSet<String> = root.children("comment").filter(|own| is_gone(own)).flat_map(|own| own.descendants("p")).filter_map(|own| own.get("w14:paraId")).map(str::to_owned).collect();
        root.children.retain(|node| !matches!(node, Node::Element(own) if is_gone(own)));
        root.children.extend(main);
        self.save(&path, root);
        match self.root("commentsExtended")? {
            Some((path, mut root)) => {
                retain(&mut root, &mut |own| !lost.contains(own.get("w15:paraId").unwrap_or_default()));
                root.children.extend(extended.children);
                self.save(&path, root);
            }
            None if !extended.children.is_empty() => {
                writer.links.typed(EXTENDED_LINK, "commentsExtended.xml");
                writer.files.add("commentsExtended", extended, None);
            }
            None => {}
        }
        Ok(())
    }

    pub fn set_up(&mut self, writer: &mut Writer<'_>, old: Attrs<'_>, notes: Vec<Element>) -> Result<(), WordError> {
        let known = switches(old);
        let changed: Vec<(&str, bool)> = switches(writer.page).into_iter().filter(|entry| !known.contains(entry)).collect();
        if changed.is_empty() && notes.is_empty() {
            return Ok(());
        }
        let Some((path, mut root)) = self.root("settings")? else {
            let noted = |kind: &str| notes.iter().any(|own| own.local().starts_with(kind));
            writer.part("settings", settings(writer.page, (noted("footnote"), noted("endnote"))));
            return Ok(());
        };
        for (name, on) in changed {
            remove(&mut root, crate::xml::local_name(name));
            if on {
                place(&mut root, Element::new(name), SETTINGS);
            }
        }
        notes.into_iter().for_each(|own| put(&mut root, own, SETTINGS));
        self.save(&path, root);
        Ok(())
    }

    pub fn style(&mut self, writer: &mut Writer<'_>, old: Attrs<'_>) -> Result<(), WordError> {
        let known = self.root("styles")?;
        let mut root = known.as_ref().map_or_else(|| rooted("w:styles"), |known| known.1.clone());
        let restyled = super::restyle::restyled(&mut root, old, writer);
        let added = writer.sheet.added(writer.page);
        if !restyled && added.is_empty() {
            return Ok(());
        }
        let root = root.holding_all(added);
        match known {
            Some((path, _)) => self.save(&path, root),
            None => writer.part("styles", root),
        }
        Ok(())
    }

    pub fn describe(&mut self, writer: &Writer<'_>, old: Attrs<'_>) -> Result<(), WordError> {
        let (old, new) = (Attrs(old.get("properties")), Attrs(writer.page.get("properties")));
        let changed = FIELDS.iter().any(|field| old.text(key_of(field.0)) != new.text(key_of(field.0)));
        let Some(mut root) = self.package.xml(CORE)? else {
            if !changed {
                return Ok(());
            }
            let mut links = Links::over(self.package.xml(&relations_path(""))?);
            links.typed(CORE_LINK, CORE);
            self.out.add(&relations_path(""), links.to_document());
            self.out.add(CORE, core(writer.page, writer.title, writer.now).to_document());
            return Ok(());
        };
        for (name, prefix, space) in FIELDS {
            let key = key_of(name);
            if old.text(key) != new.text(key) {
                renewed(&mut root, name, new.text(key), (prefix, space));
            }
        }
        for node in &mut root.children {
            if let Node::Element(own) = node {
                if own.is("modified") {
                    own.children = vec![Node::Text(crate::time::iso(writer.now).into())];
                }
            }
        }
        let path = self.package.actual_name(CORE).unwrap_or_else(|| CORE.to_owned());
        self.out.add(&path, root.to_document());
        Ok(())
    }

    fn link_loose(&self, links: &mut Links) {
        let is_loose = |kind: &&str| self.relations.path_of_kind(kind).is_none() && self.package.actual_name(&format!("word/{kind}.xml")).is_some_and(|path| self.out.has(&path));
        LOOSE.into_iter().filter(is_loose).for_each(|kind| drop(links.add(kind, &format!("{kind}.xml"))));
    }

    pub fn close(mut self, mut writer: Writer<'_>, root: Element) -> Result<Vec<u8>, WordError> {
        let mut types = self.package.xml(TYPES)?.ok_or(WordError::NotWord)?;
        let main = self.main.clone();
        self.save(&main, root);
        self.link_loose(&mut writer.links);
        let media = writer.media.into_files();
        writer.files.list.iter().for_each(|file| declare(&mut types, &format!("word/{}.xml", file.0)));
        media.iter().for_each(|file| declare(&mut types, &format!("word/{}", file.0)));
        declare(&mut types, &relations_path(&main));
        if self.out.has(CORE) {
            declare(&mut types, CORE);
        }
        let links = self.package.actual_name(&relations_path(&main)).unwrap_or_else(|| relations_path(&main));
        self.out.add(&links, writer.links.to_document());
        self.out.add(TYPES, types.to_document());
        store(&mut self.out, writer.files, media);
        revised(self.original, self.out)
    }
}
