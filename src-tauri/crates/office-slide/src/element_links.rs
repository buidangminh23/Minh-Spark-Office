use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::links::is_safe;

const LINK: &str = "link";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LinkTarget {
    Web(String),
    Slide(String),
    Next,
    Previous,
    First,
    Last,
    End,
    Email(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ElementLink {
    pub target: LinkTarget,
    pub tip: String,
    pub on_hover: bool,
}

pub const LINK_KINDS: [(&str, &str); 8] = [
    ("url", "Trang web hoặc tệp"),
    ("slide", "Trang chiếu trong bài"),
    ("next", "Trang tiếp theo"),
    ("prev", "Trang trước"),
    ("first", "Trang đầu tiên"),
    ("last", "Trang cuối cùng"),
    ("end", "Kết thúc trình chiếu"),
    ("email", "Địa chỉ email"),
];

pub fn web_address(typed: &str) -> Option<String> {
    let typed = typed.trim();
    if typed.is_empty() || typed.chars().any(char::is_whitespace) {
        return None;
    }
    if is_safe(typed) {
        return Some(typed.to_owned());
    }
    (!typed.contains("://") && !typed.to_lowercase().starts_with("javascript:") && !typed.to_lowercase().starts_with("data:")).then(|| format!("https://{typed}"))
}

pub fn mail_address(typed: &str) -> Option<String> {
    let typed = typed.trim();
    let address = typed.get(..7).filter(|start| start.eq_ignore_ascii_case("mailto:")).map_or(typed, |_| &typed[7..]);
    let is_mail = address.split_once('@').is_some_and(|(name, host)| !name.is_empty() && host.contains('.')) && !address.chars().any(char::is_whitespace);
    is_mail.then(|| format!("mailto:{address}"))
}

impl LinkTarget {
    pub fn name(&self) -> &'static str {
        match self {
            Self::Web(_) => "url",
            Self::Slide(_) => "slide",
            Self::Next => "next",
            Self::Previous => "prev",
            Self::First => "first",
            Self::Last => "last",
            Self::End => "end",
            Self::Email(_) => "email",
        }
    }

    fn read(fields: &Fields) -> Option<Self> {
        let address = || fields.text("url").filter(|url| is_safe(url));
        Some(match fields.text("kind")?.as_str() {
            "url" => Self::Web(address()?),
            "email" => Self::Email(address()?),
            "slide" => Self::Slide(fields.text("slideId")?),
            "next" => Self::Next,
            "prev" => Self::Previous,
            "first" => Self::First,
            "last" => Self::Last,
            "end" => Self::End,
            _ => return None,
        })
    }
}

impl ElementLink {
    pub fn of(element: &Element) -> Option<Self> {
        let fields = element.fields.get::<Fields>(LINK)?;
        Some(Self { target: LinkTarget::read(&fields)?, tip: fields.text("tooltip").unwrap_or_default(), on_hover: fields.text("trigger").as_deref() == Some("hover") })
    }

    pub fn sound(element: &Element) -> Option<String> {
        element.fields.get::<Fields>(LINK)?.text("sound").filter(|sound| sound != "none")
    }

    fn write(&self) -> Result<Fields, SlideError> {
        let mut fields = Fields::default();
        fields.set("kind", self.target.name())?;
        match &self.target {
            LinkTarget::Web(url) | LinkTarget::Email(url) => fields.set("url", url)?,
            LinkTarget::Slide(id) => fields.set("slideId", id)?,
            _ => {}
        }
        if !self.tip.is_empty() {
            fields.set("tooltip", &self.tip)?;
        }
        fields.set("trigger", if self.on_hover { "hover" } else { "click" })?;
        Ok(fields)
    }
}

impl Document {
    pub fn set_link(&mut self, slide: usize, ids: &[ElementId], link: Option<&ElementLink>) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |_, fields| {
            let Some(link) = link else {
                fields.remove(LINK);
                return Ok(());
            };
            let mut written = link.write()?;
            if let Some(sound) = fields.get::<Fields>(LINK).and_then(|had| had.raw("sound").cloned()) {
                written.put("sound", sound);
            }
            fields.set(LINK, &written)
        })
    }

    pub fn link_place(&self, target: &LinkTarget, from: usize) -> Option<usize> {
        let shown = |index: &usize| !self.is_slide_hidden(*index);
        match target {
            LinkTarget::Slide(id) => self.slide_with(id),
            LinkTarget::Next => (from + 1..self.slide_count()).find(shown),
            LinkTarget::Previous => (0..from).rev().find(shown),
            LinkTarget::First => (0..self.slide_count()).find(shown),
            LinkTarget::Last => (0..self.slide_count()).rev().find(shown),
            LinkTarget::Web(_) | LinkTarget::Email(_) | LinkTarget::End => None,
        }
    }

    pub fn slide_key(&self, slide: usize) -> Option<String> {
        self.slide(slide).ok()?.fields.text("id")
    }
}
