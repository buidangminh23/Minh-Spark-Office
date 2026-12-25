use super::catalog::{animation, Category};
use super::timeline::{animations_of, sequence, USUAL_SECONDS};
use crate::document::{Document, Focus, Grouping};
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::slide::Slide;

const TRANSITION: &str = "transition";
const LIST: &str = "animations";
const SINGLE: &str = "animation";
const NONE: &str = "none";
const NAME_LETTERS: usize = 20;

#[derive(Clone, Debug, PartialEq)]
pub struct Passing {
    pub kind: String,
    pub way: String,
    pub seconds: f64,
    pub sound: String,
    pub loops: bool,
    pub mode: String,
    pub on_click: bool,
    pub after: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub enum PassingChange {
    Kind(String),
    Way(String),
    Seconds(f64),
    Sound(String),
    Loops(bool),
    Mode(String),
    OnClick(bool),
    After(f64),
}

#[derive(Clone, Debug, PartialEq)]
pub struct AnimationRow {
    pub element: ElementId,
    pub id: String,
    pub kind: String,
    pub name: String,
    pub label: &'static str,
    pub category: Category,
    pub seconds: f64,
    pub start: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Timing {
    pub way: String,
    pub smooth: (bool, bool),
    pub bounces: bool,
    pub after: String,
    pub dim: String,
    pub letters: String,
    pub start: String,
    pub delay: f64,
    pub seconds: f64,
    pub repeat: String,
    pub reverses: bool,
    pub trigger: Option<String>,
}

pub(super) fn transition_fields(slide: &Fields) -> Result<Fields, SlideError> {
    if let Some(saved) = slide.get::<Fields>(TRANSITION) {
        return Ok(saved);
    }
    let mut fields = Fields::default();
    fields.set("type", NONE)?;
    fields.set_number("duration", USUAL_SECONDS)?;
    Ok(fields)
}

pub(super) fn mirrored(fields: &mut Fields, list: &[Fields]) -> Result<(), SlideError> {
    fields.set(LIST, list)?;
    let mut mirror = Fields::default();
    match list.iter().find(|one| one.text("type").is_some_and(|kind| kind != NONE)).or(list.first()) {
        Some(first) => {
            for key in ["type", "duration", "delay", "direction", "trigger"] {
                if let Some(value) = first.raw(key) {
                    mirror.put(key, value.clone());
                }
            }
        }
        None => {
            mirror.set("type", NONE)?;
            mirror.set_number("duration", USUAL_SECONDS)?;
            mirror.set_number("delay", 0.0)?;
        }
    }
    fields.set(SINGLE, &mirror)
}

pub(super) fn listed(element: &Element) -> Vec<Fields> {
    element.fields.get::<Vec<Fields>>(LIST).filter(|list| !list.is_empty()).unwrap_or_else(|| animations_of(element))
}

fn put_flag(fields: &mut Fields, key: &str, on: bool) -> Result<(), SlideError> {
    if on || fields.raw(key).is_some() { fields.set(key, &on) } else { Ok(()) }
}

fn put_text(fields: &mut Fields, key: &str, value: &str) -> Result<(), SlideError> {
    if value.is_empty() {
        fields.remove(key);
        return Ok(());
    }
    fields.set(key, value)
}

impl PassingChange {
    fn write(&self, saved: &mut Fields) -> Result<(), SlideError> {
        match self {
            Self::Kind(kind) => saved.set("type", kind),
            Self::Way(way) => saved.set("direction", way),
            Self::Seconds(seconds) => saved.set_number("duration", *seconds),
            Self::Sound(sound) => saved.set("sound", sound),
            Self::Loops(on) => saved.set("loopSound", on),
            Self::Mode(mode) => saved.set("morphMode", mode),
            Self::OnClick(on) => saved.set("advanceOnClick", on),
            Self::After(seconds) => saved.set_number("advanceAfterSeconds", *seconds),
        }
    }
}

impl Timing {
    pub fn of(fields: &Fields) -> Self {
        let text = |key: &str, usual: &str| fields.text(key).unwrap_or_else(|| usual.to_owned());
        Self {
            way: text("direction", ""),
            smooth: (fields.flag("smoothStart"), fields.flag("smoothEnd")),
            bounces: fields.flag("bounceEnd"),
            after: text("afterAnimation", "dont-dim"),
            dim: text("dimColor", "#94A3B8"),
            letters: text("animateText", "all"),
            start: text("trigger", "on-click"),
            delay: fields.number("delay").unwrap_or(0.0),
            seconds: fields.number("duration").unwrap_or(USUAL_SECONDS),
            repeat: fields.text("repeat").or_else(|| fields.number("repeat").filter(|times| *times > 1.0).map(|times| times.to_string())).unwrap_or_default(),
            reverses: fields.flag("autoReverse"),
            trigger: fields.text("triggerElementId"),
        }
    }

    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        put_text(fields, "direction", &self.way)?;
        for (key, on) in [("smoothStart", self.smooth.0), ("smoothEnd", self.smooth.1), ("bounceEnd", self.bounces), ("autoReverse", self.reverses)] {
            put_flag(fields, key, on)?;
        }
        for (key, value) in [("afterAnimation", &self.after), ("animateText", &self.letters), ("trigger", &self.start)] {
            fields.set(key, value)?;
        }
        if self.after == "dim" {
            fields.set("dimColor", &self.dim)?;
        }
        fields.set_number("delay", self.delay)?;
        fields.set_number("duration", self.seconds)?;
        match self.repeat.parse::<f64>() {
            Ok(times) => fields.set_number("repeat", times)?,
            Err(_) => put_text(fields, "repeat", &self.repeat)?,
        }
        put_text(fields, "triggerElementId", self.trigger.as_deref().unwrap_or_default())
    }
}

fn name_of(element: &Element) -> String {
    let text = element.text();
    if !text.trim().is_empty() {
        let short: String = text.chars().take(NAME_LETTERS).collect();
        return if text.chars().count() > NAME_LETTERS { format!("{short}…") } else { short };
    }
    match element.kind {
        _ if element.fields.text("type").as_deref() == Some("chart") => "Biểu đồ".to_owned(),
        Kind::Shape => format!("Hình {}", element.fields.text("shapeType").unwrap_or_else(|| "khối".to_owned())),
        Kind::Image => "Hình ảnh".to_owned(),
        Kind::Table => "Bảng biểu".to_owned(),
        _ => "Phần tử".to_owned(),
    }
}

impl Document {
    pub fn passing(&self, slide: usize) -> Passing {
        let fields = self.slide(slide).ok().and_then(|slide| slide.fields.get::<Fields>(TRANSITION)).unwrap_or_default();
        let text = |key: &str, usual: &str| fields.text(key).unwrap_or_else(|| usual.to_owned());
        Passing {
            kind: text("type", NONE),
            way: text("direction", ""),
            seconds: fields.number("duration").unwrap_or(USUAL_SECONDS),
            sound: text("sound", NONE),
            loops: fields.flag("loopSound"),
            mode: text("morphMode", "objects"),
            on_click: fields.get::<bool>("advanceOnClick").unwrap_or(true),
            after: fields.number("advanceAfterSeconds").unwrap_or(0.0),
        }
    }

    pub fn set_passing(&mut self, slide: usize, changes: &[PassingChange]) -> Result<(), SlideError> {
        self.edit_slides(|index, fields| {
            if index != slide {
                return Ok(());
            }
            let mut saved = transition_fields(fields)?;
            for change in changes {
                change.write(&mut saved)?;
            }
            fields.set(TRANSITION, &saved)
        })
    }

    pub fn spread_passing(&mut self, slide: usize) -> Result<(), SlideError> {
        let saved = self.slide(slide)?.fields.get::<Fields>(TRANSITION).unwrap_or_default();
        self.edit_slides(|_, fields| fields.set(TRANSITION, &saved))
    }

    pub fn named_elements(&self, slide: usize) -> Vec<(ElementId, String)> {
        self.slide(slide).map(|slide| slide.elements.iter().map(|element| (element.id.clone(), name_of(element))).collect()).unwrap_or_default()
    }

    pub fn animation_rows(&self, slide: usize) -> Vec<AnimationRow> {
        let Ok(slide) = self.slide(slide) else { return Vec::new() };
        let row = |entry: super::timeline::Entry| {
            let kind = entry.fields.text("type").unwrap_or_default();
            let known = animation(&kind);
            AnimationRow {
                element: entry.element.id.clone(),
                id: entry.fields.text("id").unwrap_or_default(),
                name: name_of(entry.element),
                label: known.map_or("Hoạt hình", |known| known.label),
                category: known.map_or(Category::Entrance, |known| known.category),
                seconds: entry.fields.number("duration").unwrap_or(USUAL_SECONDS),
                start: entry.fields.text("trigger").unwrap_or_else(|| "on-click".to_owned()),
                kind,
            }
        };
        sequence(slide).into_iter().map(row).collect()
    }

    pub fn add_animation(&mut self, slide: usize, ids: &[ElementId], kind: &str) -> Result<(), SlideError> {
        let known = animation(kind).ok_or(SlideError::NoElement)?;
        let page = self.slide(slide)?;
        let last = sequence(page).iter().filter_map(|entry| entry.fields.number("order")).fold(0.0, f64::max);
        let places: Vec<ElementId> = ids.to_vec();
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            let order = last + 1.0 + places.iter().position(|id| *id == element.id).unwrap_or(0) as f64;
            let mut list = listed(element);
            let mut fresh = Fields::default();
            fresh.set("id", &crate::ids::fresh("anim"))?;
            fresh.set("type", known.id)?;
            fresh.set("category", known.category.id())?;
            fresh.set_number("duration", known.seconds)?;
            fresh.set_number("delay", 0.0)?;
            fresh.set("trigger", "on-click")?;
            put_text(&mut fresh, "direction", known.direction.unwrap_or_default())?;
            fresh.set_number("order", order)?;
            list.push(fresh);
            mirrored(fields, &list)
        })
    }

    pub fn clear_animations(&mut self, slide: usize, ids: &[ElementId]) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            if listed(element).is_empty() {
                return Ok(());
            }
            mirrored(fields, &[])
        })
    }

    pub fn remove_animation(&mut self, slide: usize, element: &ElementId, id: &str) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(element), |element, fields| {
            let mut list = listed(element);
            list.retain(|one| one.text("id").as_deref() != Some(id));
            mirrored(fields, &list)
        })
    }

    pub fn timing(&self, slide: usize, element: &ElementId, id: &str) -> Option<Timing> {
        let element = self.element(slide, element).ok()?;
        listed(element).iter().find(|one| one.text("id").as_deref() == Some(id)).map(Timing::of)
    }

    pub fn set_animation(&mut self, slide: usize, element: &ElementId, (id, timing): (&str, &Timing)) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(element), |element, fields| {
            let mut list = listed(element);
            let Some(one) = list.iter_mut().find(|one| one.text("id").as_deref() == Some(id)) else { return Ok(()) };
            timing.write(one)?;
            mirrored(fields, &list)
        })
    }

    pub fn move_animation(&mut self, slide: usize, from: usize, earlier: bool) -> Result<bool, SlideError> {
        let rows = self.animation_rows(slide);
        let to = if earlier { from.checked_sub(1) } else { Some(from + 1) };
        let Some(to) = to.filter(|to| *to < rows.len() && from < rows.len()) else { return Ok(false) };
        let mut order: Vec<(ElementId, String)> = rows.into_iter().map(|row| (row.element, row.id)).collect();
        order.swap(from, to);
        let ids: Vec<ElementId> = order.iter().map(|(element, _)| element.clone()).collect();
        self.edit(Grouping::Alone, slide, &ids, |element, fields| {
            let mut list = listed(element);
            for one in &mut list {
                let id = one.text("id").unwrap_or_default();
                if let Some(place) = order.iter().position(|(owner, own)| *owner == element.id && *own == id) {
                    one.set_number("order", (place + 1) as f64)?;
                }
            }
            mirrored(fields, &list)
        })?;
        Ok(true)
    }

    pub(crate) fn edit_slides(&mut self, change: impl Fn(usize, &mut Fields) -> Result<(), SlideError>) -> Result<(), SlideError> {
        let (mut slides, mut first) = (self.slides.clone(), None);
        for (index, slide) in slides.iter_mut().enumerate() {
            let mut fields = slide.fields.clone();
            change(index, &mut fields)?;
            if !fields.is_same(&slide.fields) {
                *slide = Slide { fields, elements: slide.elements.clone() }.into();
                first = first.or(Some(index));
            }
        }
        if let Some(slide) = first {
            self.apply(Grouping::Alone, Focus { slide, elements: Vec::new() }, slides);
        }
        Ok(())
    }
}
