use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use std::sync::Arc;

const NAME: &str = "name";
const HIDDEN: &str = "hidden";
const LONGEST: usize = 32;
const KINDS: [(&str, &str); 19] = [
    ("text", "Hộp chữ"),
    ("shape", "Hình"),
    ("image", "Ảnh"),
    ("table", "Bảng"),
    ("chart", "Biểu đồ"),
    ("smartart", "SmartArt"),
    ("ink", "Nét mực"),
    ("icon", "Biểu tượng"),
    ("video", "Video"),
    ("audio", "Âm thanh"),
    ("cameo", "Cameo"),
    ("object", "Đối tượng"),
    ("math", "Công thức"),
    ("code", "Mã nguồn"),
    ("qr", "Mã QR"),
    ("zoom", "Thu phóng"),
    ("3d", "Mô hình 3D"),
    ("countdown", "Đồng hồ đếm ngược"),
    ("poll", "Bình chọn trực tiếp"),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ObjectRow {
    pub id: ElementId,
    pub named: Option<String>,
    pub kind: &'static str,
    pub is_hidden: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeMerge {
    Union,
    Combine,
    Fragment,
    Intersect,
    Subtract,
}

impl ShapeMerge {
    pub const ALL: [(Self, &'static str, &'static str); 5] = [
        (Self::Union, "union", "Hợp nhất"),
        (Self::Combine, "combine", "Kết hợp"),
        (Self::Fragment, "fragment", "Phân mảnh"),
        (Self::Intersect, "intersect", "Giao nhau"),
        (Self::Subtract, "subtract", "Trừ khối"),
    ];

    pub fn read(id: &str) -> Option<Self> {
        Self::ALL.iter().find(|(_, known, _)| *known == id).map(|(merge, _, _)| *merge)
    }

    fn look(self) -> (&'static str, &'static str) {
        match self {
            Self::Union => ("rounded-rectangle", "#0284C7"),
            Self::Fragment => ("rounded-rectangle", "#7C3AED"),
            Self::Combine => ("callout", "#7C3AED"),
            Self::Intersect => ("diamond", "#7C3AED"),
            Self::Subtract => ("star", "#7C3AED"),
        }
    }
}

fn row(element: &Element) -> ObjectRow {
    let kind = element.fields.text("type").unwrap_or_default();
    let text = element.text();
    let line = text.trim().lines().next().map(|line| line.chars().take(LONGEST).collect::<String>()).filter(|line| !line.is_empty());
    ObjectRow {
        id: element.id.clone(),
        named: element.fields.text(NAME).or(line),
        kind: KINDS.iter().find(|(id, _)| *id == kind).map_or("Đối tượng", |(_, label)| label),
        is_hidden: element.is_hidden(),
    }
}

impl Document {
    pub fn object_rows(&self, slide: usize) -> Vec<ObjectRow> {
        let mut elements: Vec<&Arc<Element>> = self.slide(slide).map(|slide| slide.elements.iter().collect()).unwrap_or_default();
        elements.sort_by(|one, two| one.stack().total_cmp(&two.stack()));
        elements.into_iter().rev().map(|element| row(element)).collect()
    }

    pub fn rename_object(&mut self, slide: usize, id: &ElementId, name: &str) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| {
            if name.is_empty() {
                fields.remove(NAME);
                return Ok(());
            }
            fields.set(NAME, name)
        })
    }

    pub fn hide_objects(&mut self, slide: usize, only: Option<&ElementId>, hidden: bool) -> Result<(), SlideError> {
        let ids: Vec<ElementId> = match only {
            Some(id) => vec![id.clone()],
            None => self.slide(slide)?.elements.iter().map(|element| element.id.clone()).collect(),
        };
        self.edit(Grouping::Alone, slide, &ids, |_, fields| {
            if !hidden {
                fields.remove(HIDDEN);
                return Ok(());
            }
            fields.set(HIDDEN, &true)
        })
    }

    pub fn merge_shape(&mut self, slide: usize, id: &ElementId, merge: ShapeMerge) -> Result<(), SlideError> {
        let (shape, fill) = merge.look();
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| {
            if element.kind != Kind::Shape {
                return Ok(());
            }
            fields.set("shapeType", shape)?;
            fields.set("fill", fill)
        })
    }
}
