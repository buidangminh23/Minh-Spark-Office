use super::catalog::{animation, old_direction, Category};
use super::emphasis::emphasis;
use super::entrances::{entrance, Space};
use super::frame::{Ease, Plan};
use super::motions::motion;
use super::units::count_units;
use crate::color::color;
use crate::element::{Element, ElementId, Kind};
use crate::fields::Fields;
use crate::scene::box_of;
use crate::slide::Slide;
use crate::document::SLIDE_HEIGHT;
use office_paint::Color;

const LEAST_SECONDS: f64 = 0.01;
pub const USUAL_SECONDS: f64 = 0.5;
const MOST_REPEATS: f64 = 1000.0;
const CLOSE_UNITS: f64 = 0.1;
const NONE: &str = "none";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Start {
    Click,
    With,
    After,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Repeat {
    Times(f64),
    NextClick,
    SlideEnd,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum After {
    Stay,
    Dim(Color),
    Hide,
    HideNext,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnitMode {
    Letter,
    Word,
    Paragraph,
}

#[derive(Clone, Debug)]
pub struct Item {
    pub element: ElementId,
    pub category: Category,
    pub plan: Option<Plan>,
    pub ease: Ease,
    pub seconds: f64,
    pub repeat: Repeat,
    pub reverses: bool,
    pub after: After,
    pub units: Option<(UnitMode, f64)>,
    pub start: f64,
    pub end: f64,
    pub sound: Option<String>,
    delay: f64,
}

pub struct Entry<'a> {
    pub element: &'a Element,
    pub fields: Fields,
}

#[derive(Clone, Debug, Default)]
pub struct Timeline {
    pub steps: Vec<Vec<Item>>,
    pub triggers: Vec<(ElementId, Vec<Item>)>,
}

pub fn animations_of(element: &Element) -> Vec<Fields> {
    let kept = |fields: &Fields| fields.text("type").is_some_and(|kind| kind != NONE);
    if let Some(list) = element.fields.get::<Vec<Fields>>("animations").filter(|list| !list.is_empty()) {
        return list.into_iter().filter(kept).collect();
    }
    let Some(mut single) = element.fields.get::<Fields>("animation").filter(kept) else { return Vec::new() };
    let named = single.set("id", &format!("anim-{}", element.id)).and_then(|()| single.set_number("order", 1.0));
    if named.is_ok() { vec![single] } else { Vec::new() }
}

pub fn sequence(slide: &Slide) -> Vec<Entry<'_>> {
    let mut entries: Vec<Entry> = slide.elements.iter().flat_map(|element| animations_of(element).into_iter().map(|fields| Entry { element, fields })).collect();
    entries.sort_by(|one, two| one.fields.number("order").unwrap_or(0.0).total_cmp(&two.fields.number("order").unwrap_or(0.0)));
    entries
}

fn seconds_of(fields: &Fields) -> f64 {
    fields.number("duration").filter(|seconds| *seconds > 0.0).unwrap_or(USUAL_SECONDS).max(LEAST_SECONDS)
}

fn start_of(fields: &Fields) -> Start {
    match fields.text("trigger").as_deref() {
        Some("with-previous") => Start::With,
        Some("after-previous") => Start::After,
        _ => Start::Click,
    }
}

fn repeat_of(fields: &Fields) -> Repeat {
    match fields.text("repeat").as_deref() {
        Some("until-next-click") => Repeat::NextClick,
        Some("until-end-of-slide") => Repeat::SlideEnd,
        _ => Repeat::Times(fields.number("repeat").filter(|times| *times > 0.0).unwrap_or(1.0).min(MOST_REPEATS)),
    }
}

fn after_of(fields: &Fields) -> After {
    match fields.text("afterAnimation").as_deref() {
        Some("dim") => fields.text("dimColor").and_then(|text| color(&text)).map_or(After::Stay, After::Dim),
        Some("hide") => After::Hide,
        Some("hide-on-next-click") => After::HideNext,
        _ => After::Stay,
    }
}

fn units_of(entry: &Entry, category: Category) -> Option<UnitMode> {
    let (element, mode) = (&entry.element.fields, entry.fields.text("animateText")?);
    let is_plain = element.raw("textGradient").is_none() && element.raw("wordArt").is_none();
    if entry.element.kind != Kind::Text || category == Category::Motion || !is_plain || entry.element.text().trim().is_empty() {
        return None;
    }
    match mode.as_str() {
        "word" => Some(UnitMode::Word),
        "letter" => Some(UnitMode::Letter),
        "paragraph" => Some(UnitMode::Paragraph),
        _ => None,
    }
}

fn ease_of(fields: &Fields, own: Ease) -> Ease {
    match (fields.flag("bounceEnd"), fields.flag("smoothStart"), fields.flag("smoothEnd")) {
        (true, _, _) => Ease::BACK,
        (_, true, true) => Ease::SMOOTH,
        (_, true, false) => Ease::IN,
        (_, false, true) => Ease::OUT,
        _ => own,
    }
}

fn plan_of(entry: &Entry, width: f32) -> Option<Plan> {
    let kind = entry.fields.text("type")?;
    let known = animation(&kind)?;
    let direction = entry.fields.text("direction").or_else(|| old_direction(&kind).or(known.direction).map(str::to_owned)).unwrap_or_default();
    let space = Space { slide: (width, SLIDE_HEIGHT), place: box_of(entry.element, width) };
    match known.category {
        Category::Entrance => entrance(known.base, &direction, &space),
        Category::Exit => entrance(known.base, &direction, &space).map(Plan::reversed),
        Category::Emphasis => emphasis(known.id, &direction, &space),
        Category::Motion => {
            let coords = entry.fields.get::<Fields>("motionPathCoords");
            let part = |key: &str| coords.as_ref().and_then(|coords| coords.number(key)).map(|value| value as f32);
            motion(known.id, space.slide, coords.as_ref().map(|_| (part("dx").unwrap_or(20.0), part("dy").unwrap_or(0.0))))
        }
    }
}

fn category_of(fields: &Fields) -> Category {
    let named = fields.text("category");
    let known = Category::ALL.into_iter().find(|category| Some(category.id()) == named.as_deref());
    known.or_else(|| Some(animation(&fields.text("type")?)?.category)).unwrap_or(Category::Entrance)
}

fn item(entry: &Entry, width: f32, anchor: f64) -> Item {
    let fields = &entry.fields;
    let (category, plan, seconds) = (category_of(fields), plan_of(entry, width), seconds_of(fields));
    let units = units_of(entry, category).map(|mode| (mode, seconds * if mode == UnitMode::Paragraph { 1.0 } else { CLOSE_UNITS }));
    let (repeat, reverses) = (repeat_of(fields), fields.flag("autoReverse"));
    let delay = fields.number("delay").unwrap_or(0.0).max(0.0);
    let stagger = units.map_or(0.0, |(mode, gap)| count_units(&entry.element.text(), mode).saturating_sub(1) as f64 * gap);
    let rounds = if let Repeat::Times(times) = repeat { times } else { 1.0 } * if reverses { 2.0 } else { 1.0 };
    let ease = ease_of(fields, plan.as_ref().map_or(Ease::Linear, |plan| plan.ease));
    let start = anchor + delay;
    let sound = fields.text("sound").filter(|sound| sound != NONE);
    Item { element: entry.element.id.clone(), category, plan, ease, seconds, repeat, reverses, after: after_of(fields), units, start, end: start + seconds * rounds + stagger, sound, delay }
}

fn lay_out(entries: &[(Entry, Start)], width: f32) -> Vec<Vec<Item>> {
    let mut steps: Vec<Vec<Item>> = vec![Vec::new()];
    for (entry, start) in entries {
        if *start == Start::Click {
            steps.push(Vec::new());
        }
        let Some(step) = steps.last_mut() else { continue };
        let anchor = step.last().map_or(0.0, |last| if *start == Start::After { last.end } else { last.start - last.delay });
        step.push(item(entry, width, anchor));
    }
    steps
}

impl Timeline {
    pub fn of(slide: &Slide, width: f32) -> Self {
        let trigger = |entry: &Entry| entry.fields.text("triggerElementId").filter(|id| slide.index_of(id).is_some());
        let (mut main, mut groups): (Vec<_>, Vec<(String, Vec<_>)>) = Default::default();
        for entry in sequence(slide) {
            let start = start_of(&entry.fields);
            let Some(id) = trigger(&entry) else {
                main.push((entry, start));
                continue;
            };
            let start = if start == Start::After { start } else { Start::With };
            match groups.iter_mut().find(|group| group.0 == id) {
                Some(group) => group.1.push((entry, start)),
                None => groups.push((id, vec![(entry, start)])),
            }
        }
        let triggers = groups.into_iter().filter_map(|(id, entries)| Some((id.into(), lay_out(&entries, width).into_iter().next()?))).collect();
        Self { steps: lay_out(&main, width), triggers }
    }

    pub fn whole(slide: &Slide, width: f32) -> Self {
        let entries: Vec<_> = sequence(slide).into_iter().map(|entry| (start_of(&entry.fields), entry)).map(|(start, entry)| (entry, start)).collect();
        Self { steps: lay_out(&entries, width), triggers: Vec::new() }
    }

    pub fn items(&self) -> impl Iterator<Item = &Item> {
        self.steps.iter().flatten().chain(self.triggers.iter().flat_map(|(_, items)| items))
    }

    pub fn clicks(&self) -> usize {
        self.steps.len().saturating_sub(1)
    }
}
