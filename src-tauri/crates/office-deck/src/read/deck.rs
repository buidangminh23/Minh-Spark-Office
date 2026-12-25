use super::comments::Authors;
use super::env::{Layer, Shared, MEDIA_BUDGET};
use super::slide::{self, Source};
use super::{footer, notes};
use crate::error::DeckError;
use crate::js::{self, Fields, Object};
use crate::package::Package;
use crate::rels::Rels;
use crate::sizes;
use crate::theme::Theme;
use crate::xml::Node;
use crate::Notice;
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use std::time::{SystemTime, UNIX_EPOCH};

const PRESENTATION: &str = "ppt/presentation.xml";
const TABLE_STYLES: &str = "ppt/tableStyles.xml";
const DEFAULT_SIZE: [f64; 2] = [12_192_000.0, 6_858_000.0];

pub struct Deck<'a> {
    pub shared: Shared<'a>,
    pub slide_paths: Vec<String>,
    pub authors: Authors,
    root: Node,
    rels: Rels,
    layers: BTreeMap<String, Layer>,
    themes: BTreeMap<String, Theme>,
}

struct Section {
    id: String,
    name: String,
    slides: Vec<String>,
}

fn first_child(document: Option<Node>) -> Option<Node> {
    document?.children.into_iter().next()
}

fn slide_paths(package: &Package, root: &Node, rels: &Rels) -> Result<Vec<String>, DeckError> {
    let mut paths = Vec::new();
    for (index, node) in root.child("p:sldIdLst").into_iter().flat_map(|list| list.named("p:sldId")).enumerate() {
        let target = node.attr("r:id").and_then(|id| rels.part(id)).filter(|path| package.has(path));
        paths.push(target.ok_or(DeckError::MissingSlide(index + 1))?.to_owned());
    }
    if paths.is_empty() {
        let number = |path: &str| path.strip_prefix("ppt/slides/slide")?.strip_suffix(".xml")?.parse::<u32>().ok();
        let mut found: Vec<(u32, &str)> = package.paths().filter_map(|path| Some((number(path)?, path))).collect();
        found.sort_unstable();
        paths = found.into_iter().map(|(_, path)| path.to_owned()).collect();
    }
    if paths.is_empty() { Err(DeckError::NoSlides) } else { Ok(paths) }
}

fn slide_size(root: &Node) -> [f64; 2] {
    let side = |name: &str, fallback: f64| root.first("p:sldSz").and_then(|size| js::parse_int(size.attr(name)?)).filter(|size| *size > 0.0).unwrap_or(fallback);
    [side("cx", DEFAULT_SIZE[0]), side("cy", DEFAULT_SIZE[1])]
}

fn stamp() -> String {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis()).to_string()
}

impl<'a> Deck<'a> {
    pub fn open(package: &'a Package) -> Result<Self, DeckError> {
        let root = first_child(package.xml(PRESENTATION)?).filter(|root| root.name == "p:presentation").ok_or(DeckError::NotPresentation)?;
        let rels = Rels::read(package, PRESENTATION)?;
        let slide_paths = slide_paths(package, &root, &rels)?;
        let slide = slide_size(&root);
        let stamp = stamp();
        let part = |kind: &str| rels.by_kind(kind).map_or(Ok(None), |path| package.xml(path));
        let authors = Authors::read(part("/authors")?.as_ref(), part("/commentAuthors")?.as_ref());
        let table_styles = first_child(package.xml(rels.by_kind("/tableStyles").unwrap_or(TABLE_STYLES))?);
        let shared = Shared {
            package,
            table_styles,
            slide_ids: slide_paths.iter().enumerate().map(|(index, path)| (path.clone(), format!("imported-slide-{}-{stamp}", index + 1))).collect(),
            slide,
            canvas: sizes::nearest(slide[0] / slide[1]).canvas(),
            stamp,
            counter: Cell::new(0),
            media_left: Cell::new(MEDIA_BUDGET),
            notices: RefCell::default(),
        };
        Ok(Self { shared, slide_paths, authors, root, rels, layers: BTreeMap::new(), themes: BTreeMap::new() })
    }

    fn load_layer(&mut self, path: Option<&str>) -> Result<Option<String>, DeckError> {
        let Some(path) = path else { return Ok(None) };
        if !self.layers.contains_key(path) {
            let Some(layer) = Layer::read(self.shared.package, path)? else { return Ok(None) };
            self.layers.insert(path.to_owned(), layer);
        }
        Ok(Some(path.to_owned()))
    }

    fn load_theme(&mut self, path: Option<String>) -> Result<String, DeckError> {
        let path = path.unwrap_or_default();
        if !self.themes.contains_key(&path) {
            let theme = Theme::read(self.shared.package.xml(&path)?.as_ref());
            self.themes.insert(path.clone(), theme);
        }
        Ok(path)
    }

    fn slide(&mut self, index: usize, notes_footers: &mut Object) -> Result<slide::Slide, DeckError> {
        let own = Layer::read(self.shared.package, &self.slide_paths[index])?.ok_or(DeckError::InvalidSlide(index + 1))?;
        let layout = self.load_layer(own.rels.by_kind("/slideLayout"))?;
        let master = layout.as_ref().and_then(|path| self.layers[path].rels.by_kind("/slideMaster")).map(str::to_owned);
        let master = self.load_layer(master.as_deref())?;
        let theme = match &master {
            Some(path) => self.layers[path].rels.by_kind("/theme"),
            None => self.rels.by_kind("/theme"),
        };
        let theme = self.load_theme(theme.map(str::to_owned))?;
        let notes_document = own.rels.by_kind("/notesSlide").map_or(Ok(None), |path| self.shared.package.xml(path))?;
        let notes = notes::read(notes_document.as_ref(), notes_footers);
        let Layer { root, rels, placeholders } = own;
        let layer = |path: Option<String>| path.map(|path| &self.layers[&path]);
        let own = Layer { root: Node::default(), rels, placeholders };
        let source = Source { number: index + 1, root, own, layout: layer(layout), master: layer(master), theme: &self.themes[&theme] };
        let mut slide = slide::read(source, self)?;
        slide.fields.put("notes", notes);
        Ok(slide)
    }

    fn sections(&self) -> Vec<Section> {
        let read = |(index, node): (usize, &Node)| Section {
            id: format!("imported-section-{}-{}", index + 1, self.shared.stamp),
            name: node.attr("name").unwrap_or_default().to_owned(),
            slides: node.descendants("p14:sldId").iter().filter_map(|slide| slide.attr("id")).map(str::to_owned).collect(),
        };
        self.root.descendants("p14:section").into_iter().enumerate().map(read).collect()
    }

    fn put_sections(&self, sections: &[Section], slides: &mut [Object]) {
        let nodes = self.root.child("p:sldIdLst").into_iter().flat_map(|list| list.named("p:sldId"));
        for (slide, node) in slides.iter_mut().zip(nodes) {
            let owner = sections.iter().find(|section| node.attr("id").is_some_and(|id| section.slides.iter().any(|own| own == id)));
            slide.put_some("sectionId", owner.map(|section| section.id.as_str()));
        }
    }

    fn custom_shows(&self) -> Vec<Object> {
        let slide_of = |node: &Node| self.shared.slide_ids.get(self.rels.part(node.attr("r:id")?)?).cloned();
        let read = |(index, show): (usize, &Node)| {
            let shown: Vec<String> = show.descendants("p:sld").into_iter().filter_map(slide_of).collect();
            let mut fields = Object::new();
            fields.put("id", format!("imported-show-{}-{}", index + 1, self.shared.stamp));
            fields.put("name", show.attr("name").unwrap_or_default());
            (!shown.is_empty()).then(|| {
                fields.put("slideIds", shown);
                fields
            })
        };
        self.root.descendants("p:custShow").into_iter().enumerate().filter_map(read).collect()
    }

    pub fn read(mut self, title: &str) -> Result<(Object, Vec<Notice>), DeckError> {
        let (mut slides, mut footers, mut watermark, mut notes_footers) = (Vec::new(), Vec::new(), None, Object::new());
        for index in 0..self.slide_paths.len() {
            let slide = self.slide(index, &mut notes_footers)?;
            slides.push(slide.fields);
            footers.push(slide.footer);
            watermark = watermark.or(slide.watermark);
        }
        let sections = self.sections();
        self.put_sections(&sections, &mut slides);
        let header_footer = footer::share(&mut slides, footers, notes_footers);
        let mut presentation = Object::new();
        let [width, height] = self.shared.slide;
        presentation.put("aspectRatio", sizes::nearest(width / height).id);
        presentation.put("themeId", "office-classic");
        presentation.put("title", title);
        presentation.put("slides", slides);
        let some = |items: Vec<Object>| Some(items).filter(|items| !items.is_empty());
        presentation.put_some("customShows", some(self.custom_shows()));
        presentation.put_some("sections", some(sections.into_iter().map(|section| {
            let mut fields = Object::new();
            fields.put("id", section.id);
            fields.put("name", section.name);
            fields
        }).collect()));
        presentation.put_some("watermark", watermark);
        presentation.put_some("headerFooter", header_footer);
        Ok((presentation, self.shared.notices.into_inner()))
    }
}
