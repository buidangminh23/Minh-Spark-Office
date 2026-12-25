use super::catalog::transition;
use super::morph::Morph;
use super::playback::Playback;
use super::show_plan::ShowPlan;
use super::stage::Stage;
use super::timeline::Timeline;
use super::transitions::{passage, Passage};
use super::effect_table::TRANSITIONS;
use crate::document::{Document, SLIDE_HEIGHT};
use crate::element::{Element, Kind};
use crate::element_links::{ElementLink, LinkTarget};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::layer::Layer;
use crate::links::{is_safe, links_of};
use crate::scene::box_of;
use crate::slide::Slide;
use crate::text::{Page, TextBody};
use crate::gestures::turned;
use office_paint::Fonts;
use std::sync::Arc;

const MORPH: &str = "morph";
const CUT: &str = "cut";
const CUT_SECONDS: f64 = 0.05;
const SHORTEST: f64 = 0.1;
const USUAL_PASSING: f64 = 0.7;
const NARRATION: &str = "Thuyết minh";
const NARROW: f32 = 1.0;
const SILENCE: &str = "none";
const ZOOM_SOUND: &str = "whoosh";

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Answer {
    Stay,
    Moved,
    Left,
    Open(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Spot {
    Go(LinkTarget, Option<String>),
    Fire(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Cue {
    pub sound: String,
    pub loops: bool,
}

impl Cue {
    fn once(sound: &str) -> Self {
        Self { sound: sound.to_owned(), loops: false }
    }

    fn of(slide: &Slide) -> Self {
        let change = slide.fields.get::<Fields>("transition").unwrap_or_default();
        Self { sound: change.text("sound").unwrap_or_else(|| SILENCE.to_owned()), loops: change.flag("loopSound") }
    }
}

pub(super) struct Leaving {
    pub slide: Arc<Slide>,
    pub index: usize,
    pub playback: Playback,
    pub started: f64,
    pub passage: Passage,
    pub morph: Option<Morph>,
    pub shots: Option<(Layer, Layer)>,
}

pub struct Showing {
    pub plan: ShowPlan,
    pub(super) at: usize,
    pub(super) slide: Arc<Slide>,
    pub(super) playback: Playback,
    pub(super) stage: Option<Stage>,
    pub(super) leaving: Option<Leaving>,
    pub(super) settled: f64,
    stepped: f64,
    entered: f64,
    is_ended: bool,
    is_blank: bool,
    times: Vec<(usize, f64)>,
    cues: Vec<Cue>,
    heard: f64,
}

fn prepared(document: &Document, index: usize, plan: &ShowPlan) -> Result<Arc<Slide>, SlideError> {
    let slide = document.slide(index)?;
    let is_silent = document.deck.get::<Fields>("showSettings").is_some_and(|saved| saved.flag("withoutNarration") || saved.get::<bool>("playNarrations") == Some(false));
    let speaks = |element: &Element| element.fields.text("type").as_deref() == Some("audio") && element.fields.text("name").is_some_and(|name| name.starts_with(NARRATION));
    if !plan.without_effects && !is_silent {
        return Ok(slide.clone());
    }
    let mut slide = slide.as_ref().clone();
    slide.elements.retain(|element| !(is_silent && speaks(element)));
    for element in slide.elements.iter_mut().filter(|element| plan.without_effects && (element.fields.raw("animation").is_some() || element.fields.raw("animations").is_some())) {
        let mut fields = element.fields.clone();
        fields.remove("animation");
        fields.remove("animations");
        *element = Element::new(fields)?.into();
    }
    Ok(slide.into())
}

fn passing_seconds(change: &Fields, kind: &str) -> f64 {
    if kind == CUT {
        return CUT_SECONDS;
    }
    let usual = || transition(kind).map_or(USUAL_PASSING, |transition| transition.seconds);
    change.number("duration").filter(|seconds| *seconds > 0.0).unwrap_or_else(usual).max(SHORTEST)
}

fn picked_kind(kind: &str, now: f64) -> String {
    if kind != "random" {
        return if kind == MORPH { "fade".to_owned() } else { kind.to_owned() };
    }
    let pool: Vec<_> = TRANSITIONS.iter().map(|transition| transition.id).filter(|id| *id != CUT && passage(id, "", (1.0, 1.0)).is_some()).collect();
    pool[(now.to_bits() % pool.len() as u64) as usize].to_owned()
}

pub(super) fn passing_of(slide: &Slide, width: f32, now: f64) -> Option<(Passage, f64, bool)> {
    let change = slide.fields.get::<Fields>("transition")?;
    let kind = change.text("type").filter(|kind| kind != "none")?;
    let shown = picked_kind(&kind, now);
    let way = change.text("direction").or_else(|| Some(transition(&shown)?.direction?.to_owned())).unwrap_or_default();
    Some((passage(&shown, &way, (width, SLIDE_HEIGHT))?, passing_seconds(&change, &kind), kind == MORPH))
}

impl Showing {
    pub fn start(document: &Document, plan: ShowPlan, now: f64) -> Result<Self, SlideError> {
        let at = plan.start;
        let index = *plan.order.get(at).ok_or(SlideError::NoSlide)?;
        let slide = prepared(document, index, &plan)?;
        let mut playback = Playback::new(Timeline::of(&slide, document.aspect().width()));
        playback.enter(now);
        let cues = vec![Cue::of(&slide)];
        Ok(Self { cues, heard: now, plan, at, slide, playback, stage: None, leaving: None, settled: now, stepped: now, entered: now, is_ended: false, is_blank: false, times: Vec::new() })
    }

    pub fn slide_index(&self) -> usize {
        self.plan.order[self.at]
    }

    pub fn steps(&self) -> (usize, usize) {
        self.playback.steps()
    }

    pub fn is_ended(&self) -> bool {
        self.is_ended
    }

    pub fn set_blank(&mut self, blank: bool, now: f64) {
        self.is_blank = blank;
        self.stepped = now;
    }

    pub fn take_cues(&mut self, now: f64) -> Vec<Cue> {
        let started = self.playback.sounds(self.heard, now);
        self.cues.extend(started.into_iter().map(Cue::once));
        self.heard = now;
        std::mem::take(&mut self.cues)
    }

    pub fn is_moving(&self, now: f64) -> bool {
        !self.is_ended && !self.is_blank && (self.leaving.is_some() || self.playback.is_moving(now))
    }

    fn keep_time(&mut self, now: f64) {
        if self.is_ended {
            self.entered = now;
            return;
        }
        let (index, spent) = (self.slide_index(), now - self.entered);
        match self.times.iter_mut().find(|(slide, _)| *slide == index) {
            Some((_, total)) => *total += spent,
            None => self.times.push((index, spent)),
        }
        self.entered = now;
    }

    pub fn finish(mut self, now: f64) -> Vec<(usize, f64)> {
        self.keep_time(now);
        self.times
    }

    fn enter(&mut self, document: &Document, at: usize, now: f64) -> Result<(), SlideError> {
        self.keep_time(now);
        let is_same = at == self.at;
        let index = self.slide_index();
        self.at = at;
        let slide = prepared(document, self.slide_index(), &self.plan)?;
        let width = document.aspect().width();
        let left = std::mem::replace(&mut self.slide, slide);
        let mut left_playback = std::mem::replace(&mut self.playback, Playback::new(Timeline::of(&self.slide, width)));
        left_playback.close();
        (self.stage, self.leaving, self.is_ended, self.settled, self.stepped) = (None, None, false, now, now);
        if let Some((passage, seconds, morphs)) = passing_of(&self.slide, width, now).filter(|_| !is_same) {
            let morph = morphs.then(|| Morph::new(&left, &self.slide));
            self.settled = now + seconds;
            self.leaving = Some(Leaving { slide: left, index, playback: left_playback, started: now, passage, morph, shots: None });
        }
        self.playback.enter(self.settled);
        self.cues.push(Cue::of(&self.slide));
        Ok(())
    }

    fn shown_from(&self, document: &Document, mut places: impl Iterator<Item = usize>) -> Option<usize> {
        places.find(|place| !document.is_slide_hidden(self.plan.order[*place]))
    }

    fn following(&self, document: &Document) -> Option<usize> {
        let count = self.plan.order.len();
        self.shown_from(document, self.at + 1..count).or_else(|| self.shown_from(document, 0..count).filter(|_| self.plan.loops))
    }

    pub fn next_index(&self, document: &Document) -> Option<usize> {
        self.following(document).map(|place| self.plan.order[place])
    }

    pub fn next(&mut self, document: &Document, now: f64) -> Result<Answer, SlideError> {
        if self.is_ended {
            return Ok(Answer::Left);
        }
        if self.playback.has_steps() {
            self.leaving = None;
            self.playback.click(now);
            self.stepped = now;
            return Ok(Answer::Moved);
        }
        match self.following(document) {
            Some(place) => self.enter(document, place, now)?,
            None => {
                self.keep_time(now);
                self.playback.close();
                (self.is_ended, self.leaving) = (true, None);
            }
        }
        Ok(Answer::Moved)
    }

    pub fn back(&mut self, document: &Document, now: f64) -> Result<Answer, SlideError> {
        self.stepped = now;
        if self.is_ended {
            (self.is_ended, self.entered) = (false, now);
            return Ok(Answer::Moved);
        }
        if self.playback.back() {
            self.leaving = None;
            return Ok(Answer::Moved);
        }
        let Some(place) = self.shown_from(document, (0..self.at).rev()) else { return Ok(Answer::Stay) };
        self.enter(document, place, now)?;
        (self.leaving, self.settled) = (None, now);
        self.playback.enter_played(now);
        Ok(Answer::Moved)
    }

    pub fn go(&mut self, document: &Document, target: &LinkTarget, now: f64) -> Result<Answer, SlideError> {
        let count = self.plan.order.len();
        let place = match target {
            LinkTarget::Web(url) | LinkTarget::Email(url) => return Ok(if is_safe(url) { Answer::Open(url.clone()) } else { Answer::Stay }),
            LinkTarget::End => return Ok(Answer::Left),
            LinkTarget::Slide(id) => self.plan.order.iter().position(|index| document.slide_id(*index).as_deref() == Some(id)),
            LinkTarget::Next => self.shown_from(document, self.at + 1..count),
            LinkTarget::Previous => self.shown_from(document, (0..self.at).rev()),
            LinkTarget::First => self.shown_from(document, 0..count),
            LinkTarget::Last => self.shown_from(document, (0..count).rev()),
        };
        let Some(place) = place else { return Ok(Answer::Stay) };
        self.enter(document, place, now)?;
        Ok(Answer::Moved)
    }

    pub fn wait(&self, now: f64) -> Option<f64> {
        let change = self.slide.fields.get::<Fields>("transition")?;
        let seconds = change.number("advanceAfterSeconds").filter(|seconds| *seconds > 0.0)?;
        let holds = self.is_ended || self.is_blank || self.plan.rehearses || !self.plan.uses_timings || (self.playback.has_steps() && !self.plan.is_kiosk);
        (!holds).then(|| (self.stepped + seconds - now).max(0.0))
    }

    pub fn tick(&mut self, document: &Document, now: f64) -> Result<Answer, SlideError> {
        if self.leaving.is_some() && now >= self.settled {
            self.leaving = None;
        }
        if self.wait(now).is_some_and(|left| left <= 0.0) { self.next(document, now) } else { Ok(Answer::Stay) }
    }

    pub fn spot(&self, document: &Document, fonts: &mut Fonts, point: (f32, f32), now: f64) -> Option<(Spot, bool)> {
        let width = document.aspect().width();
        let page = Page { index: self.slide_index(), width, scale: NARROW };
        self.slide.stacked().into_iter().rev().filter(|element| !self.playback.look(&element.id, 0, now).is_hidden).find_map(|element| {
            let place = box_of(element, width);
            let center = (place.x + place.width / 2.0, place.y + place.height / 2.0);
            let (x, y) = turned(point, center, -element.rotation() as f32);
            let is_inside = (place.x..place.right()).contains(&x) && (place.y..place.bottom()).contains(&y);
            if !is_inside {
                return None;
            }
            let mut written = || TextBody::of(element, fonts, page, false).and_then(|body| text_link(element, &body, (x - place.x, y - place.y)));
            if let Some(target) = written() {
                return Some((Spot::Go(target, None), false));
            }
            if let Some(link) = ElementLink::of(element) {
                return Some((Spot::Go(link.target, ElementLink::sound(element)), link.on_hover));
            }
            if let Some(id) = element.fields.text("zoomSlideId") {
                return Some((Spot::Go(LinkTarget::Slide(id), Some(ZOOM_SOUND.to_owned())), false));
            }
            self.playback.timeline.triggers.iter().any(|(id, _)| *id == element.id).then(|| (Spot::Fire(element.id.to_string()), false))
        })
    }

    pub fn follow(&mut self, document: &Document, spot: &Spot, now: f64) -> Result<Answer, SlideError> {
        match spot {
            Spot::Go(target, sound) => {
                self.cues.extend(sound.as_deref().map(Cue::once));
                self.go(document, target, now)
            }
            Spot::Fire(id) => {
                self.leaving = None;
                self.playback.fire(id, now);
                Ok(Answer::Moved)
            }
        }
    }

    pub fn goes_on_click(&self) -> bool {
        let kept = self.slide.fields.get::<Fields>("transition").is_some_and(|change| change.get::<bool>("advanceOnClick") == Some(false));
        self.playback.has_steps() || self.is_ended || !kept
    }
}

fn text_link(element: &Element, body: &TextBody, (x, y): (f32, f32)) -> Option<LinkTarget> {
    if !matches!(element.kind, Kind::Text | Kind::Shape) {
        return None;
    }
    let holds = |range: std::ops::Range<usize>| {
        let mut spots = body.block.spots(range).into_iter().map(|spot| body.placed(office_paint::Rect::new(body.x + spot.x, body.y + spot.y, spot.width, spot.height)));
        spots.any(|spot| (spot.x..spot.right()).contains(&x) && (spot.y..spot.bottom()).contains(&y))
    };
    let link = links_of(&element.fields, &body.text).into_iter().find(|link| holds(link.range.clone()))?;
    link.fields.text("slideId").map(LinkTarget::Slide).or_else(|| link.fields.text("url").map(LinkTarget::Web))
}
