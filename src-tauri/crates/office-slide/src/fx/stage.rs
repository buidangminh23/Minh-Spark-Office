use super::playback::{Look, Playback};
use super::put::Piece;
use super::timeline::UnitMode;
use super::units::unit_places;
use crate::element::{Element, ElementId, Kind};
use crate::error::SlideError;
use crate::formatting::format_whole;
use crate::image_paint::rounded;
use crate::layer::Layer;
use crate::master::paint_master;
use crate::scene::{box_of, Scene};
use crate::slide::Slide;
use crate::document::SLIDE_HEIGHT;
use crate::text::{style_of, TextBody};
use crate::typing::TextChange;
use office_paint::tiny_skia::Transform;
use office_paint::{Color, Rect, Surface};
use std::sync::Arc;

const MOST_PIXELS: f32 = 24_000_000.0;
const PLAIN_AT: (f32, f32) = (0.0, 0.0);

struct Actor {
    id: ElementId,
    source: Arc<Element>,
    layer: Layer,
    units: Vec<(Layer, Rect)>,
    lines: Vec<Rect>,
    ink: Color,
    corner: (f32, f32),
    place: Rect,
    turn: f32,
    opacity: f32,
    dimmed: Option<Color>,
}

enum Part {
    Still(Layer),
    Moving(Box<Actor>),
}

pub struct Stage {
    parts: Vec<Part>,
    pub scale: f32,
}

fn dyed(element: &Element, color: Color) -> Result<Element, SlideError> {
    let mut fields = element.fields.clone();
    match element.kind {
        Kind::Text => format_whole(&mut fields, &element.text(), &TextChange::Color(color))?,
        Kind::Shape if fields.text("fillType").as_deref() != Some("none") => {
            fields.set("fill", &crate::color::css(color))?;
            fields.set("fillType", "solid")?;
        }
        _ => {}
    }
    Element::new(fields)
}

fn reach_of(scene: &mut Scene, element: &Element) -> Rect {
    let place = box_of(element, scene.page.width);
    let text = TextBody::of(element, scene.fonts, scene.page, false);
    let reach = scene.reach(element, place, text.as_ref());
    let area = Rect::new(place.x + reach.x, place.y + reach.y, reach.width, reach.height);
    if element.rotation() % 360.0 == 0.0 {
        return area;
    }
    let (center, radius) = ((place.x + place.width / 2.0, place.y + place.height / 2.0), reach.width.hypot(reach.height));
    Rect::new(center.0 - radius, center.1 - radius, radius * 2.0, radius * 2.0)
}

fn joined(one: Rect, two: Rect) -> Rect {
    let (x, y) = (one.x.min(two.x), one.y.min(two.y));
    Rect::new(x, y, one.right().max(two.right()) - x, one.bottom().max(two.bottom()) - y)
}

fn drawn(scene: &mut Scene, element: &Element, (place, text): (Rect, Option<&TextBody>)) -> Layer {
    let mut layer = Layer::new(scene.reach(element, place, text), scene.page.scale);
    let scale = layer.scale();
    layer.draw(|surface, origin| {
        scene.at_scale(scale, |scene| {
            let text = TextBody::of(element, scene.fonts, scene.page, false);
            scene.content(surface, origin, element, place, text.as_ref());
        });
    });
    layer
}

impl Actor {
    fn new(scene: &mut Scene, source: &Arc<Element>, (mode, dimmed): (Option<UnitMode>, Option<Color>)) -> Result<Self, SlideError> {
        let element = match dimmed {
            Some(color) => dyed(source, color)?,
            None => source.as_ref().clone(),
        };
        let place = box_of(&element, scene.page.width);
        let text = TextBody::of(&element, scene.fonts, scene.page, false);
        let mut layer = drawn(scene, &element, (place, text.as_ref()));
        let places = text.as_ref().zip(mode).map_or_else(Vec::new, |(text, mode)| unit_places(text, mode));
        let units: Vec<_> = places.into_iter().map(|place| (layer.part(place), place)).collect();
        for (part, _) in &units {
            rounded(part.area, 0.0).iter().for_each(|path| layer.erase(path));
        }
        let lines = text.map_or_else(Vec::new, |text| text.hard_lines().into_iter().map(|line| text.placed(line)).collect());
        Ok(Self {
            id: element.id.clone(),
            source: source.clone(),
            layer,
            units,
            lines,
            ink: style_of(&element).color,
            corner: (place.x, place.y),
            place: Rect::new(0.0, 0.0, place.width, place.height),
            turn: element.rotation() as f32,
            opacity: element.opacity() as f32,
            dimmed,
        })
    }

    fn paint(&self, surface: &mut Surface, at: (f32, f32), look: &Look) {
        let base = Transform::from_rotate_at(self.turn, self.place.width / 2.0, self.place.height / 2.0);
        let moved = Transform::from_translate(at.0 + self.corner.0, at.1 + self.corner.1);
        let whole = Piece { layer: &self.layer, place: self.place, inner: base, outer: moved, fade: self.opacity };
        whole.put(surface, &look.frame);
        whole.underline(surface, &look.frame, (&self.lines, self.ink));
        for (index, (layer, place)) in self.units.iter().enumerate() {
            let piece = Piece { layer, place: *place, inner: Transform::identity(), outer: base.post_concat(moved), fade: self.opacity };
            let own = look.units.as_ref().and_then(|units| units.get(index));
            match own {
                Some(frame) => piece.put(surface, frame),
                None => Piece { place: self.place, inner: base, outer: moved, ..piece }.put(surface, &look.frame),
            }
        }
    }
}

struct Runs<'a> {
    still: Vec<Vec<&'a Arc<Element>>>,
    moving: Vec<&'a Arc<Element>>,
}

impl<'a> Runs<'a> {
    fn of(slide: &'a Slide, playback: &Playback) -> Self {
        let actors = playback.elements();
        let mut runs = Self { still: vec![Vec::new()], moving: Vec::new() };
        for element in slide.stacked() {
            let place = box_of(element, 1.0);
            if place.width <= 0.0 || place.height <= 0.0 {
                continue;
            }
            if actors.contains(&element.id) {
                runs.moving.push(element);
                runs.still.push(Vec::new());
            } else if let Some(run) = runs.still.last_mut() {
                run.push(element);
            }
        }
        runs
    }

    fn areas(&self, scene: &mut Scene) -> Vec<Rect> {
        let page = Rect::new(0.0, 0.0, scene.page.width, SLIDE_HEIGHT);
        let mut areas: Vec<Rect> = self.still.iter().map(|run| run.iter().map(|element| reach_of(scene, element)).reduce(joined).map_or(Rect::new(0.0, 0.0, 0.0, 0.0), |area| area.intersect(&page))).collect();
        areas[0] = page;
        areas
    }

    fn scale(&self, scene: &mut Scene, areas: &[Rect]) -> f32 {
        let moving: f32 = self.moving.iter().map(|element| reach_of(scene, element)).map(|area| area.width * area.height).sum();
        let still: f32 = areas.iter().map(|area| area.width.max(0.0) * area.height.max(0.0)).sum();
        let pixels = (moving + still) * scene.page.scale * scene.page.scale;
        scene.page.scale * (MOST_PIXELS / pixels).sqrt().min(1.0)
    }
}

impl Stage {
    pub fn build(scene: &mut Scene, slide: &Slide, playback: &Playback, now: f64) -> Result<Self, SlideError> {
        let runs = Runs::of(slide, playback);
        let areas = runs.areas(scene);
        let wanted = scene.page.scale;
        scene.page.scale = runs.scale(scene, &areas);
        let mut parts = Vec::new();
        for (index, (run, area)) in runs.still.iter().zip(&areas).enumerate() {
            if index == 0 || (!run.is_empty() && !area.is_empty()) {
                let mut layer = Layer::exact(*area, scene.page.scale);
                layer.draw(|surface, origin| {
                    if index == 0 {
                        scene.background(surface, origin, slide);
                        paint_master(scene, surface, origin, slide);
                    }
                    run.iter().for_each(|element| scene.element(surface, origin, element));
                });
                parts.push(Part::Still(layer));
            }
            if let Some(element) = runs.moving.get(index) {
                parts.push(Part::Moving(Box::new(Actor::new(scene, element, (playback.unit_mode(&element.id), playback.look(&element.id, 0, now).dimmed))?)));
            }
        }
        scene.page.scale = wanted;
        Ok(Self { parts, scale: wanted })
    }

    pub fn freshen(&mut self, scene: &mut Scene, playback: &Playback, now: f64) -> Result<(), SlideError> {
        for part in &mut self.parts {
            let Part::Moving(actor) = part else { continue };
            let dimmed = playback.look(&actor.id, 0, now).dimmed;
            if dimmed != actor.dimmed {
                let kept = std::mem::replace(&mut scene.page.scale, actor.layer.scale());
                **actor = Actor::new(scene, &actor.source.clone(), (playback.unit_mode(&actor.id), dimmed))?;
                scene.page.scale = kept;
            }
        }
        Ok(())
    }

    pub fn paint(&self, surface: &mut Surface, playback: &Playback, now: f64) {
        for part in &self.parts {
            match part {
                Part::Still(layer) => layer.put(surface, PLAIN_AT, Transform::identity(), 1.0),
                Part::Moving(actor) => {
                    let look = playback.look(&actor.id, actor.units.len(), now);
                    if !look.is_hidden {
                        actor.paint(surface, PLAIN_AT, &look);
                    }
                }
            }
        }
    }
}
