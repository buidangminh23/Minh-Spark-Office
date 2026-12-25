use super::comments::AUTHORS;
use super::files;
use crate::error::DeckError;
use crate::package::{extension, Package, CONTENT_TYPES};
use crate::rels::HEADER;
use crate::xml::escape_attribute;
use std::collections::BTreeMap;

const APPLICATION: &str = "application/vnd.openxmlformats-officedocument";
const FAMILIES: [(&str, &str); 15] = [
    ("ppt/slides/", "presentationml.slide+xml"),
    ("ppt/slideLayouts/", "presentationml.slideLayout+xml"),
    ("ppt/slideMasters/", "presentationml.slideMaster+xml"),
    ("ppt/notesSlides/", "presentationml.notesSlide+xml"),
    ("ppt/notesMasters/", "presentationml.notesMaster+xml"),
    ("ppt/theme/", "theme+xml"),
    ("ppt/charts/", "drawingml.chart+xml"),
    ("ppt/presProps.xml", "presentationml.presProps+xml"),
    ("ppt/viewProps.xml", "presentationml.viewProps+xml"),
    ("ppt/tableStyles.xml", "presentationml.tableStyles+xml"),
    ("ppt/presentation.xml", "presentationml.presentation.main+xml"),
    ("docProps/app.xml", "extended-properties+xml"),
    ("docProps/core.xml", "application/vnd.openxmlformats-package.core-properties+xml"),
    ("ppt/comments/", "application/vnd.ms-powerpoint.comments+xml"),
    (AUTHORS, "application/vnd.ms-powerpoint.authors+xml"),
];

pub struct Types {
    defaults: BTreeMap<String, String>,
    parts: BTreeMap<String, String>,
}

impl Default for Types {
    fn default() -> Self {
        let defaults = [("rels", "application/vnd.openxmlformats-package.relationships+xml"), ("xml", "application/xml")];
        Self { defaults: defaults.map(|(name, kind)| (name.to_owned(), kind.to_owned())).into(), parts: BTreeMap::new() }
    }
}

fn family(path: &str) -> Option<String> {
    let (_, name) = FAMILIES.iter().find(|(family, _)| path.starts_with(family))?;
    Some(if name.starts_with("application/") { (*name).to_owned() } else { format!("{APPLICATION}.{name}") })
}

fn mime(extension: &str) -> Option<String> {
    if extension == "xlsx" { Some(format!("{APPLICATION}.spreadsheetml.sheet")) } else { files::kind_of(extension).map(str::to_owned) }
}

impl Types {
    pub fn read(package: &Package) -> Result<Self, DeckError> {
        let mut types = Self::default();
        let Some(root) = package.xml(CONTENT_TYPES)? else { return Ok(types) };
        let pairs = |tag: &str, key: &str| -> Vec<(String, String)> {
            root.descendants(tag).into_iter().filter_map(|node| Some((node.attr(key)?.to_owned(), node.attr("ContentType")?.to_owned()))).collect()
        };
        types.defaults.extend(pairs("Default", "Extension").into_iter().map(|(name, kind)| (name.to_ascii_lowercase(), kind)));
        types.parts.extend(pairs("Override", "PartName").into_iter().map(|(path, kind)| (path.trim_start_matches('/').to_owned(), kind)));
        Ok(types)
    }

    fn learn(&mut self, path: &str) {
        let kind = extension(path);
        if self.parts.contains_key(path) || path == CONTENT_TYPES {
            return;
        }
        if !self.defaults.contains_key(&kind) {
            self.defaults.extend(mime(&kind).map(|mime| (kind.clone(), mime)));
        }
        if kind == "xml" {
            self.parts.extend(family(path).map(|name| (path.to_owned(), name)));
        }
    }

    pub fn put(mut self, package: &mut Package) {
        self.parts.retain(|path, _| package.has(path));
        package.paths().for_each(|path| self.learn(path));
        let defaults: String = self.defaults.iter().map(|(name, kind)| format!("<Default Extension=\"{}\" ContentType=\"{}\"/>", escape_attribute(name), escape_attribute(kind))).collect();
        let parts: String = self.parts.iter().map(|(path, kind)| format!("<Override PartName=\"/{}\" ContentType=\"{}\"/>", escape_attribute(path), escape_attribute(kind))).collect();
        package.put(CONTENT_TYPES, format!("{HEADER}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">{defaults}{parts}</Types>"));
    }
}
