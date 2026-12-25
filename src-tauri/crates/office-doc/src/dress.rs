use crate::document::Document;
use crate::marks::MarkKind;
use crate::node::Kind;
use serde_json::{Map, Value as Json};

const SOLID: &str = "solid";

impl Document {
    pub fn set_pages(&mut self, settings: &Map<String, Json>) {
        self.as_one(|document| settings.iter().for_each(|(key, value)| document.set_page(key, value)));
    }

    pub fn set_paragraphs(&mut self, settings: &Map<String, Json>) {
        self.format_blocks(|node| {
            let plain = node.kind == Kind::Paragraph;
            for (key, value) in settings.iter().filter(|(key, _)| plain || !key.starts_with("dropCap")) {
                node.set(key, value);
            }
        });
    }

    pub fn paragraph_setting(&self, key: &str) -> Json {
        self.leaf().and_then(|(_, node)| node.attrs.as_ref()?.json(key)).unwrap_or_default()
    }

    pub fn set_text_effect(&mut self, shadow: Option<&str>) {
        self.set_text_style("textShadow", shadow);
    }

    pub fn set_text_shade(&mut self, color: Option<&str>) {
        self.set_text_style("backgroundColor", color);
    }

    pub fn set_underline(&mut self, style: &str, color: Option<&str>) {
        let given = Json::from(style);
        let tint = color.map_or(Json::Null, Json::from);
        self.restyle(|marks| {
            let bare = marks.without(MarkKind::Underline).styled("underlineStyle", &Json::Null).styled("underlineColor", &Json::Null);
            match style {
                "" => bare,
                SOLID => bare.with(MarkKind::Underline, None),
                _ => bare.styled("underlineStyle", &given).styled("underlineColor", &tint),
            }
        });
    }
}
