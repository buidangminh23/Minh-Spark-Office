use super::frame::{Frame, Plan};
use super::playback::Playback;
use super::put::{dressed, Piece};
use super::show::{passing_of, Leaving, Showing};
use super::stage::Stage;
use super::timeline::{Item, Timeline};
use super::warp::turned_page;
use crate::document::{Document, SLIDE_HEIGHT};
use crate::error::SlideError;
use crate::layer::Layer;
use crate::paint::Painter;
use crate::scene::Scene;
use crate::slide::Slide;
use crate::text::Page;
use office_paint::tiny_skia::Transform;
use office_paint::{Bitmap, Rect, Surface};
use std::sync::Arc;

fn whole(width: f32) -> Rect {
    Rect::new(0.0, 0.0, width, SLIDE_HEIGHT)
}

fn in_sheet(painter: &mut Painter, index: usize, area: Rect, paint: impl FnOnce(&mut Scene, &mut Surface) -> Result<(), SlideError>) -> Result<(), SlideError> {
    let width = painter.document.aspect().width();
    let ratio = painter.surface.scale();
    let zoom = (area.width / width).min(area.height / SLIDE_HEIGHT);
    let size = ((width * zoom * ratio).round().max(1.0), (SLIDE_HEIGHT * zoom * ratio).round().max(1.0));
    let mut bitmap = Bitmap::new(size.0 as u32, size.1 as u32);
    let page = Page { index, width, scale: size.0 / width };
    let mut surface = bitmap.surface(page.scale);
    surface.fill(whole(width), office_paint::Color::BLACK);
    let mut scene = Scene { document: painter.document, fonts: &mut *painter.fonts, pictures: &mut *painter.pictures, page, editing: None };
    paint(&mut scene, &mut surface)?;
    let left = area.x + (area.width - size.0 / ratio) / 2.0;
    let top = area.y + (area.height - size.1 / ratio) / 2.0;
    painter.surface.copy((left * ratio).round() as i32, (top * ratio).round() as i32, bitmap.width(), bitmap.pixels());
    Ok(())
}

fn shot(scene: &mut Scene, slide: &Slide, (playback, now): (&Playback, f64)) -> Result<Layer, SlideError> {
    let mut layer = Layer::exact(whole(scene.page.width), scene.page.scale);
    let stage = Stage::build(scene, slide, playback, now)?;
    layer.draw(|surface, _| stage.paint(surface, playback, now));
    Ok(layer)
}

fn staged(stage: Option<Stage>, scene: &mut Scene, slide: &Slide, (playback, now): (&Playback, f64)) -> Result<Stage, SlideError> {
    let mut stage = match stage.filter(|stage| stage.scale == scene.page.scale) {
        Some(stage) => stage,
        None => Stage::build(scene, slide, playback, now)?,
    };
    stage.freshen(scene, playback, now)?;
    Ok(stage)
}

fn put_sheet(surface: &mut Surface, layer: &Layer, frame: &Frame) {
    let place = layer.area;
    if frame.tilt.is_none() {
        let piece = Piece { layer, place, inner: Transform::identity(), outer: Transform::identity(), fade: 1.0 };
        return piece.put(surface, frame);
    }
    let sheet = dressed(layer, place, frame);
    if let Some(turned) = turned_page(sheet.bitmap(), frame, (place.width, place.height)) {
        surface.image(&turned, place, Transform::identity(), frame.fade);
    }
}

fn sample(plan: Option<&Plan>, share: f32) -> Frame {
    plan.map_or_else(Frame::default, |plan| plan.sample(share, plan.ease))
}

impl Leaving {
    fn ready(&mut self, scene: &mut Scene, (slide, playback): (&Slide, &Playback), now: f64) -> Result<(), SlideError> {
        let is_ready = self.shots.as_ref().is_some_and(|(shot, _)| shot.scale() == scene.page.scale);
        if !is_ready {
            let shown = std::mem::replace(&mut scene.page.index, self.index);
            let left = shot(scene, &self.slide, (&self.playback, now))?;
            scene.page.index = shown;
            self.shots = Some((left, shot(scene, slide, (playback, now))?));
        }
        Ok(())
    }

    fn morphed(&self, scene: &mut Scene, playback: &Playback, (share, now): (f32, f64)) -> Result<Option<Layer>, SlideError> {
        let Some(morph) = &self.morph else { return Ok(None) };
        let mut slide = morph.at(share)?;
        slide.elements.retain(|element| !playback.look(&element.id, 0, now).is_hidden);
        let mut layer = Layer::exact(whole(scene.page.width), scene.page.scale);
        layer.draw(|surface, origin| scene.paint(surface, origin, &slide));
        Ok(Some(layer))
    }

    fn paint(&self, surface: &mut Surface, share: f32, fresh: Option<&Layer>) {
        let Some((left, coming)) = &self.shots else { return };
        let left = (left, sample(self.passage.leaving.as_ref(), share));
        let coming = (fresh.unwrap_or(coming), sample(self.passage.coming.as_ref(), share));
        let order = if self.passage.leaving_on_top { [coming, left] } else { [left, coming] };
        order.iter().for_each(|(layer, frame)| put_sheet(surface, layer, frame));
    }
}

impl Showing {
    pub fn paint(&mut self, painter: &mut Painter, area: Rect, now: f64) -> Result<(), SlideError> {
        if self.is_ended() {
            return Ok(());
        }
        in_sheet(painter, self.slide_index(), area, |scene, surface| match self.leaving.take() {
            Some(mut leaving) if now < self.settled => {
                leaving.ready(scene, (&self.slide, &self.playback), now)?;
                let share = ((now - leaving.started) / (self.settled - leaving.started)) as f32;
                let fresh = leaving.morphed(scene, &self.playback, (share, now))?;
                leaving.paint(surface, share, fresh.as_ref());
                self.leaving = Some(leaving);
                Ok(())
            }
            _ => self.paint_settled(scene, surface, now),
        })
    }

    fn paint_settled(&mut self, scene: &mut Scene, surface: &mut Surface, now: f64) -> Result<(), SlideError> {
        if self.playback.elements().is_empty() {
            scene.paint(surface, (0.0, 0.0), &self.slide);
            return Ok(());
        }
        self.stage = Some(staged(self.stage.take(), scene, &self.slide, (&self.playback, now))?);
        self.stage.iter().for_each(|stage| stage.paint(surface, &self.playback, now));
        Ok(())
    }
}

pub struct Preview {
    slide: Arc<Slide>,
    index: usize,
    playback: Playback,
    stage: Option<Stage>,
    passing: Option<Plan>,
    shot: Option<Layer>,
    started: f64,
    seconds: f64,
}

impl Preview {
    pub fn effects(document: &Document, index: usize, only: impl Fn(&Item) -> bool, now: f64) -> Result<Option<Self>, SlideError> {
        let slide = document.slide(index)?.clone();
        let (timeline, seconds) = Timeline::whole(&slide, document.aspect().width()).into_preview(only);
        if timeline.items().next().is_none() {
            return Ok(None);
        }
        let mut playback = Playback::new(timeline);
        playback.enter(now);
        Ok(Some(Self { slide, index, playback, stage: None, passing: None, shot: None, started: now, seconds }))
    }

    pub fn passing(document: &Document, index: usize, now: f64) -> Result<Option<Self>, SlideError> {
        let slide = document.slide(index)?.clone();
        let Some((passage, seconds, _)) = passing_of(&slide, document.aspect().width(), now) else { return Ok(None) };
        Ok(Some(Self { slide, index, playback: Playback::new(Timeline::default()), stage: None, passing: passage.alone(), shot: None, started: now, seconds }))
    }

    pub fn is_over(&self, now: f64) -> bool {
        now >= self.started + self.seconds
    }

    pub fn paint(&mut self, painter: &mut Painter, area: Rect, now: f64) -> Result<(), SlideError> {
        in_sheet(painter, self.index, area, |scene, surface| {
            let Some(plan) = &self.passing else {
                self.stage = Some(staged(self.stage.take(), scene, &self.slide, (&self.playback, now))?);
                self.stage.iter().for_each(|stage| stage.paint(surface, &self.playback, now));
                return Ok(());
            };
            let layer = match self.shot.take().filter(|shot| shot.scale() == scene.page.scale) {
                Some(layer) => layer,
                None => shot(scene, &self.slide, (&self.playback, now))?,
            };
            surface.fill(whole(scene.page.width), office_paint::Color::WHITE);
            put_sheet(surface, &layer, &plan.sample(((now - self.started) / self.seconds) as f32, plan.ease));
            self.shot = Some(layer);
            Ok(())
        })
    }
}
