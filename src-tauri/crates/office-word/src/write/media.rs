use super::attrs::leading_number;
use crate::svg::{decoded, PREFIX};
use crate::xml::parse;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use std::collections::hash_map::DefaultHasher;
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};

pub const FOLDER: &str = "word/";
const KINDS: [(&str, &str); 7] = [("image/png", "png"), ("image/jpeg", "jpeg"), ("image/jpg", "jpeg"), ("image/gif", "gif"), ("image/bmp", "bmp"), ("image/webp", "webp"), ("image/svg+xml", "svg")];

#[derive(Clone, Debug, PartialEq)]
pub struct Picture {
    pub bytes: Vec<u8>,
    pub kind: &'static str,
}

#[derive(Debug, Default)]
pub struct Media {
    files: Vec<(String, Vec<u8>)>,
    known: HashMap<u64, Vec<usize>>,
    taken: HashSet<String>,
    next: usize,
}

fn svg_size(bytes: &[u8]) -> Option<(f64, f64)> {
    let root = parse(bytes).ok()?;
    let side = |name: &str| root.get(name).filter(|value| !value.ends_with('%')).and_then(leading_number).filter(|side| *side > 0.0);
    if let (Some(width), Some(height)) = (side("width"), side("height")) {
        return Some((width, height));
    }
    let view: Vec<f64> = root.get("viewBox")?.split([' ', ',']).filter_map(leading_number).collect();
    let [_, _, width, height] = *view.as_slice() else { return None };
    (width > 0.0 && height > 0.0).then_some((width, height))
}

impl Picture {
    pub fn read(source: &str) -> Option<Self> {
        if let Some(text) = source.strip_prefix(PREFIX) {
            return Some(Self { bytes: decoded(text)?.into_bytes(), kind: "svg" });
        }
        let (head, data) = source.strip_prefix("data:")?.split_once(',')?;
        let mime = head.split(';').next().unwrap_or_default().to_ascii_lowercase();
        let kind = KINDS.iter().find(|entry| entry.0 == mime)?.1;
        let packed = head.ends_with(";base64");
        let bytes = if packed { STANDARD.decode(data.trim()).ok()? } else { decoded(data)?.into_bytes() };
        (!bytes.is_empty()).then_some(Self { bytes, kind })
    }

    pub fn size(&self) -> Option<(f64, f64)> {
        let size = if self.kind == "svg" { svg_size(&self.bytes) } else { crate::raster::size(&self.bytes) };
        size.filter(|size| size.0 > 0.0 && size.1 > 0.0)
    }
}

impl Media {
    pub fn over(names: &[String]) -> Self {
        Self { taken: names.iter().map(|name| name.to_ascii_lowercase()).collect(), ..Self::default() }
    }

    pub fn store(&mut self, picture: Picture) -> String {
        let mut hasher = DefaultHasher::new();
        picture.bytes.hash(&mut hasher);
        let twins = self.known.entry(hasher.finish()).or_default();
        if let Some(at) = twins.iter().find(|at| self.files[**at].1 == picture.bytes) {
            return self.files[*at].0.clone();
        }
        let name = loop {
            self.next += 1;
            let name = format!("media/image{}.{}", self.next, picture.kind);
            if self.taken.insert(format!("{FOLDER}{name}")) {
                break name;
            }
        };
        twins.push(self.files.len());
        self.files.push((name.clone(), picture.bytes));
        name
    }

    pub fn into_files(self) -> Vec<(String, Vec<u8>)> {
        self.files
    }
}
