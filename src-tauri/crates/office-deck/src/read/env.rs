use super::frame::Frame;
use super::placeholder::{self, Placeholder, Slot};
use crate::error::DeckError;
use crate::js::{self, Fields, Object};
use crate::package::{extension, Package};
use crate::rels::Rels;
use crate::theme::{Palette, EMU_PER_POINT};
use crate::xml::Node;
use crate::Notice;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, VecDeque};

const IMAGE_TYPES: [(&str, &str); 7] = [
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("bmp", "image/bmp"),
    ("svg", "image/svg+xml"),
    ("webp", "image/webp"),
];
const MAX_ELEMENTS: usize = 400_000;
pub const MEDIA_BUDGET: usize = 400 * 1024 * 1024;

pub struct Shared<'a> {
    pub package: &'a Package,
    pub table_styles: Option<Node>,
    pub slide_ids: BTreeMap<String, String>,
    pub slide: [f64; 2],
    pub canvas: [f64; 2],
    pub stamp: String,
    pub counter: Cell<usize>,
    pub media_left: Cell<usize>,
    pub notices: RefCell<Vec<Notice>>,
}

pub struct Layer {
    pub root: Node,
    pub rels: Rels,
    pub placeholders: Vec<Placeholder>,
}

impl Layer {
    pub fn read(package: &Package, path: &str) -> Result<Option<Self>, DeckError> {
        let Some(document) = package.xml(path)? else { return Ok(None) };
        let Some(root) = document.children.into_iter().next() else { return Ok(None) };
        let placeholders = root.path(&["p:cSld", "p:spTree"]).map(placeholder::collect).unwrap_or_default();
        Ok(Some(Self { rels: Rels::read(package, path)?, placeholders, root }))
    }
}

#[derive(Default)]
pub struct ShapeIds {
    pub items: Vec<(String, Vec<String>)>,
}

impl ShapeIds {
    pub fn set(&mut self, id: &str, members: Vec<String>) {
        match self.items.iter_mut().find(|(known, _)| known == id) {
            Some((_, known)) => *known = members,
            None => self.items.push((id.to_owned(), members)),
        }
    }

    pub fn members(&self, id: &str) -> &[String] {
        self.items.iter().find(|(known, _)| known == id).map_or(&[], |(_, members)| members)
    }

    pub fn first(&self, id: &str) -> Option<&str> {
        self.members(id).first().map(String::as_str)
    }
}

#[derive(Clone, Copy)]
pub struct Env<'a> {
    pub shared: &'a Shared<'a>,
    pub palette: Palette<'a>,
    pub rels: &'a Rels,
    pub layout: Option<&'a Layer>,
    pub master: Option<&'a Layer>,
    pub slide_number: usize,
    pub media_limit: Option<usize>,
    pub diagrams: &'a RefCell<VecDeque<String>>,
    pub shape_ids: Option<&'a RefCell<ShapeIds>>,
}

impl Shared<'_> {
    pub fn notice(&self, text: impl Into<String>) {
        let notice = Notice { message: text.into() };
        let mut notices = self.notices.borrow_mut();
        if !notices.contains(&notice) {
            notices.push(notice);
        }
    }

    fn next(&self, prefix: &str) -> String {
        let count = self.counter.get();
        self.counter.set(count + 1);
        format!("{prefix}-{}-{count}", self.stamp)
    }

    pub fn is_full(&self) -> bool {
        self.counter.get() > MAX_ELEMENTS
    }

    pub fn data_url(&self, path: &str, mime: &str) -> Option<String> {
        let bytes = self.package.bytes(path)?;
        let left = self.media_left.get().checked_sub(bytes.len())?;
        self.media_left.set(left);
        Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    }
}

pub fn file_name(path: &str) -> &str {
    path.rsplit('/').next().unwrap_or(path)
}

impl Env<'_> {
    pub fn element_id(&self) -> String {
        self.shared.next("el")
    }

    pub fn group_id(&self) -> String {
        self.shared.next("grp")
    }

    pub fn points_to_canvas(&self) -> f64 {
        self.shared.canvas[1] / (self.shared.slide[1] / EMU_PER_POINT)
    }

    pub fn on_canvas(&self, frame: &Frame) -> [f64; 2] {
        let [width, height] = self.shared.slide;
        [frame.cx / width * self.shared.canvas[0], frame.cy / height * self.shared.canvas[1]]
    }

    pub fn inherited_frame(&self, slot: &Slot) -> Option<Frame> {
        self.layout_slot(slot).and_then(|item| item.frame).or_else(|| self.master_slot(slot)?.frame)
    }

    pub fn layout_slot(&self, slot: &Slot) -> Option<&Placeholder> {
        placeholder::on_layout(&self.layout?.placeholders, slot)
    }

    pub fn master_slot(&self, slot: &Slot) -> Option<&Placeholder> {
        placeholder::on_master(&self.master?.placeholders, slot)
    }

    pub fn picture(&self, id: Option<&str>) -> Option<String> {
        let path = self.rels.part(id?)?;
        let size = self.shared.package.bytes(path).map_or(0, <[u8]>::len);
        if self.media_limit.is_some_and(|limit| size > limit) {
            return None;
        }
        let kind = extension(path);
        let mime = IMAGE_TYPES.iter().find(|(name, _)| *name == kind).map(|(_, mime)| *mime);
        let source = mime.and_then(|mime| self.shared.data_url(path, mime));
        if source.is_none() {
            self.shared.notice(format!("Ảnh {} có định dạng trình duyệt không hiển thị được", file_name(path)));
        }
        source
    }

    pub fn placed(&self, kind: &str, frame: &Frame, group: Option<&str>) -> Object {
        let [width, height] = self.shared.slide;
        let mut element = Object::new();
        element.put("id", self.element_id());
        element.put("type", kind);
        for (name, value, whole) in [("x", frame.x, width), ("y", frame.y, height), ("width", frame.cx, width), ("height", frame.cy, height)] {
            element.put_number(name, js::hundredth(value / whole * 100.0));
        }
        if frame.rotation != 0.0 {
            element.put_number("rotation", js::tenth(frame.rotation.rem_euclid(360.0)));
        }
        element.put_some("groupId", group);
        element
    }
}
