use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::layouts::{slide_of, Layout};
use crate::slide::Slide;
use crate::support::{missing, Missing};
use crate::themes::{theme, Look};
use serde::{Serialize, Serializer};
use std::sync::Arc;

const HISTORY: usize = 100;
const NEW_TITLE: &str = "Bài thuyết trình mới";
const PRESENTATION: &str = "presentation";
const SLIDES: &str = "slides";
pub const SLIDE_HEIGHT: f32 = 540.0;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Aspect {
    #[default]
    Wide,
    Classic,
    Laptop,
    A4,
    Square,
}

impl Aspect {
    pub const ALL: [(Self, &'static str); 5] = [
        (Self::Wide, "Màn hình rộng (16:9)"),
        (Self::Classic, "Chuẩn (4:3)"),
        (Self::Laptop, "Màn hình 16:10"),
        (Self::A4, "Giấy A4 (297 x 210 mm)"),
        (Self::Square, "Vuông (1:1)"),
    ];

    pub fn read(text: Option<&str>) -> Self {
        match text {
            Some("4:3") => Self::Classic,
            Some("16:10") => Self::Laptop,
            Some("A4") => Self::A4,
            Some("1:1") => Self::Square,
            _ => Self::Wide,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::Wide => "16:9",
            Self::Classic => "4:3",
            Self::Laptop => "16:10",
            Self::A4 => "A4",
            Self::Square => "1:1",
        }
    }

    pub fn width(self) -> f32 {
        match self {
            Self::Wide => 960.0,
            Self::Classic => 720.0,
            Self::Laptop => 864.0,
            Self::A4 => 764.0,
            Self::Square => 540.0,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Focus {
    pub slide: usize,
    pub elements: Vec<ElementId>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Grouping {
    Alone,
    Typing(ElementId),
    Gesture,
    Nudge(Vec<ElementId>),
}

pub(crate) type Slides = Vec<Arc<Slide>>;

struct Step {
    deck: Fields,
    slides: Slides,
    focus: Focus,
}

pub enum Opened {
    Ready(Box<Document>),
    NeedsFullEditor(Vec<Missing>),
}

pub struct Document {
    content: Fields,
    pub(crate) deck: Fields,
    pub(crate) slides: Slides,
    done: Vec<Step>,
    undone: Vec<Step>,
    grouping: Grouping,
    revision: u64,
    saved: u64,
}

struct Deck<'a>(&'a Document);

struct SlideList<'a>(&'a [Arc<Slide>]);

impl Serialize for SlideList<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter().map(Arc::as_ref))
    }
}

impl Serialize for Deck<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.0.deck.write_with(serializer, SLIDES, Some(&SlideList(&self.0.slides)))
    }
}

impl Serialize for Document {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.content.write_with(serializer, PRESENTATION, Some(&Deck(self)))
    }
}

impl Document {
    pub fn new(aspect: Aspect, theme_id: &str) -> Result<Self, SlideError> {
        let theme = theme(Some(theme_id));
        let mut content = Fields::default();
        content.set("kind", "slide")?;
        content.set(PRESENTATION, &())?;
        let mut deck = Fields::default();
        deck.set("aspectRatio", aspect.name())?;
        deck.set("themeId", theme.id)?;
        deck.set("title", NEW_TITLE)?;
        deck.set(SLIDES, &())?;
        Ok(Self::with(content, deck, vec![slide_of(Layout::Title, 1, &Look::from(theme))?.into()]))
    }

    fn with(content: Fields, deck: Fields, slides: Slides) -> Self {
        Self { content, deck, slides, done: Vec::new(), undone: Vec::new(), grouping: Grouping::Alone, revision: 0, saved: 0 }
    }

    pub fn open(bytes: &[u8]) -> Result<Opened, SlideError> {
        let mut content: Fields = serde_json::from_slice(bytes)?;
        let read = |fields: &Fields, key: &str| fields.raw(key).cloned().ok_or_else(|| SlideError::Content(format!("{key} is missing")));
        let mut deck = Fields::parse(read(&content, PRESENTATION)?.get())?;
        let slides: Vec<Fields> = serde_json::from_str(read(&deck, SLIDES)?.get())?;
        content.set(PRESENTATION, &())?;
        deck.set(SLIDES, &())?;
        let slides = slides.into_iter().map(|fields| Slide::read(fields).map(Arc::new)).collect::<Result<Slides, _>>()?;
        if slides.is_empty() {
            return Err(SlideError::Content("the presentation has no slides".to_owned()));
        }
        let document = Self::with(content, deck, slides);
        let missing = missing(&document);
        Ok(if missing.is_empty() { Opened::Ready(Box::new(document)) } else { Opened::NeedsFullEditor(missing) })
    }

    pub fn bytes(&self) -> Result<Vec<u8>, SlideError> {
        Ok(serde_json::to_vec(self)?)
    }

    pub fn revision(&self) -> u64 {
        self.revision
    }

    pub fn is_changed(&self) -> bool {
        self.revision != self.saved
    }

    pub fn mark_saved(&mut self, revision: u64) {
        self.saved = revision;
    }

    pub fn mark_unsaved(&mut self) {
        self.saved = u64::MAX;
    }

    pub fn title(&self) -> String {
        self.deck.text("title").unwrap_or_default()
    }

    pub fn aspect(&self) -> Aspect {
        Aspect::read(self.deck.text("aspectRatio").as_deref())
    }

    pub fn theme_name(&self) -> &'static str {
        theme(self.deck.text("themeId").as_deref()).name
    }

    pub fn plays_effects(&self) -> bool {
        let moves = |slide: &Arc<Slide>| {
            let change = slide.fields.get::<Fields>("transition").unwrap_or_default();
            let named = |key: &str| change.text(key).is_some_and(|value| !value.is_empty() && value != "none");
            named("type") || named("sound") || change.number("advanceAfterSeconds").is_some_and(|seconds| seconds > 0.0)
        };
        let animated = |element: &Arc<Element>| {
            if element.fields.raw("link").is_some() {
                return true;
            }
            let single = element.fields.get::<Fields>("animation").and_then(|animation| animation.text("type")).is_some_and(|kind| kind != "none");
            single || element.fields.get::<Vec<Fields>>("animations").is_some_and(|animations| !animations.is_empty())
        };
        self.slides.iter().any(|slide| moves(slide) || slide.elements.iter().any(animated))
    }

    pub fn look(&self) -> Look {
        Look::of(&self.deck)
    }

    pub fn slide_count(&self) -> usize {
        self.slides.len()
    }

    pub fn slide(&self, index: usize) -> Result<&Arc<Slide>, SlideError> {
        self.slides.get(index).ok_or(SlideError::NoSlide)
    }

    pub fn element(&self, slide: usize, id: &str) -> Result<&Arc<Element>, SlideError> {
        self.slide(slide)?.element(id)
    }

    pub fn can_undo(&self) -> bool {
        !self.done.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.undone.is_empty()
    }

    pub fn undo(&mut self) -> Option<Focus> {
        let step = self.done.pop()?;
        let (step, focus) = self.swap(step);
        self.undone.push(step);
        Some(focus)
    }

    pub fn redo(&mut self) -> Option<Focus> {
        let step = self.undone.pop()?;
        let (step, focus) = self.swap(step);
        self.done.push(step);
        Some(focus)
    }

    fn swap(&mut self, step: Step) -> (Step, Focus) {
        let slides = std::mem::replace(&mut self.slides, step.slides);
        let deck = std::mem::replace(&mut self.deck, step.deck);
        self.grouping = Grouping::Alone;
        self.revision += 1;
        let slide = step.focus.slide.min(self.slides.len() - 1);
        let elements = step.focus.elements.iter().filter(|id| self.slides[slide].index_of(id).is_some()).cloned().collect();
        (Step { deck, slides, focus: step.focus }, Focus { slide, elements })
    }

    pub fn close_group(&mut self) {
        self.grouping = Grouping::Alone;
    }

    pub(crate) fn apply(&mut self, grouping: Grouping, focus: Focus, slides: Slides) {
        self.apply_all(grouping, focus, (self.deck.clone(), slides));
    }

    pub(crate) fn edit_deck(&mut self, change: impl FnOnce(&mut Fields) -> Result<(), SlideError>) -> Result<(), SlideError> {
        let mut deck = self.deck.clone();
        change(&mut deck)?;
        if !deck.is_same(&self.deck) {
            self.apply_all(Grouping::Alone, Focus::default(), (deck, self.slides.clone()));
        }
        Ok(())
    }

    pub(crate) fn apply_all(&mut self, grouping: Grouping, focus: Focus, (deck, slides): (Fields, Slides)) {
        let before = std::mem::replace(&mut self.slides, slides);
        let deck = std::mem::replace(&mut self.deck, deck);
        self.undone.clear();
        self.revision += 1;
        if grouping == Grouping::Alone || grouping != self.grouping {
            self.done.push(Step { deck, slides: before, focus });
            let extra = self.done.len().saturating_sub(HISTORY);
            self.done.drain(..extra);
        }
        self.grouping = grouping;
    }

    pub(crate) fn replace_slide(&mut self, grouping: Grouping, index: usize, elements: Vec<ElementId>, slide: Slide) -> Result<(), SlideError> {
        let mut slides = self.slides.clone();
        *slides.get_mut(index).ok_or(SlideError::NoSlide)? = slide.into();
        self.apply(grouping, Focus { slide: index, elements }, slides);
        Ok(())
    }

    pub(crate) fn edit(&mut self, grouping: Grouping, index: usize, ids: &[ElementId], change: impl Fn(&Element, &mut Fields) -> Result<(), SlideError>) -> Result<(), SlideError> {
        let mut slide = self.slide(index)?.as_ref().clone();
        let mut changed = false;
        for element in slide.elements.iter_mut().filter(|element| ids.contains(&element.id)) {
            let mut fields = element.fields.clone();
            change(element, &mut fields)?;
            if !fields.is_same(&element.fields) {
                *element = Element::new(fields)?.into();
                changed = true;
            }
        }
        if changed { self.replace_slide(grouping, index, ids.to_vec(), slide) } else { Ok(()) }
    }
}
