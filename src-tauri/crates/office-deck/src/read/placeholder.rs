use super::frame::Frame;
use crate::xml::Node;

pub struct Placeholder {
    pub kind: String,
    pub index: Option<String>,
    pub frame: Option<Frame>,
    pub list_style: Option<Node>,
    pub body: Option<Node>,
}

#[derive(Clone, Debug)]
pub struct Slot {
    pub kind: String,
    pub index: Option<String>,
}

impl Slot {
    pub fn read(shape: &Node, holder: &str) -> Option<Self> {
        let node = shape.path(&[holder, "p:nvPr", "p:ph"])?;
        Some(Self { kind: node.attr("type").unwrap_or("body").to_owned(), index: node.attr("idx").map(str::to_owned) })
    }

    pub fn is_title(&self) -> bool {
        general(&self.kind) == "title"
    }

    pub fn style_name(&self) -> &str {
        general(&self.kind)
    }
}

pub fn general(kind: &str) -> &str {
    match kind {
        "title" | "ctrTitle" => "title",
        "subTitle" | "obj" | "body" => "body",
        other => other,
    }
}

pub fn collect(root: &Node) -> Vec<Placeholder> {
    root.descendants("p:sp").into_iter().filter_map(|shape| {
        let Slot { kind, index } = Slot::read(shape, "p:nvSpPr")?;
        Some(Placeholder {
            kind,
            index,
            frame: Frame::read(shape.path(&["p:spPr", "a:xfrm"])),
            list_style: shape.path(&["p:txBody", "a:lstStyle"]).cloned(),
            body: shape.path(&["p:txBody", "a:bodyPr"]).cloned(),
        })
    }).collect()
}

pub fn on_layout<'a>(list: &'a [Placeholder], slot: &Slot) -> Option<&'a Placeholder> {
    let same_index = slot.index.is_some().then(|| list.iter().find(|item| item.index == slot.index)).flatten();
    same_index.or_else(|| list.iter().find(|item| item.kind == slot.kind))
}

pub fn on_master<'a>(list: &'a [Placeholder], slot: &Slot) -> Option<&'a Placeholder> {
    let exact = list.iter().find(|item| item.kind == slot.kind);
    exact.or_else(|| list.iter().find(|item| general(&item.kind) == general(&slot.kind)))
}
