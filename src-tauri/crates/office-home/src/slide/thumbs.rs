use crate::app::App;
use crate::SlideThumb;
use office_paint::{Bitmap, Fonts, Rect};
use office_slide::{paint_slide, Document, Painter, Pictures, Slide, SlideError, Tone};
use slint::{ComponentHandle, Image, Model, Rgba8Pixel, SharedPixelBuffer, TimerMode};
use std::sync::Arc;
use std::time::Duration;

const KEPT_AROUND: usize = 8;

type Painted = (Arc<Slide>, Image);

fn fresh<'a>(painted: &'a [Painted], document: &Document, index: usize) -> Option<&'a Image> {
    let slide = document.slide(index).ok()?;
    painted.iter().find(|(known, _)| Arc::ptr_eq(known, slide)).map(|(_, picture)| picture)
}

fn keep_near(painted: &mut Vec<Painted>, document: &Document, (first, last): (usize, usize)) {
    let near = first.saturating_sub(KEPT_AROUND)..(last + KEPT_AROUND + 1).min(document.slide_count());
    let kept: Vec<_> = near.filter_map(|index| document.slide(index).ok()).collect();
    painted.retain(|(known, _)| kept.iter().any(|slide| Arc::ptr_eq(known, slide)));
}

fn paint_thumb((document, index, tone): (&Document, usize, Tone), ((width, height), scale): ((f32, f32), f32), fonts: &mut Fonts, pictures: &mut Pictures) -> Result<Painted, SlideError> {
    let mut bitmap = Bitmap::new((width * scale).round() as u32, (height * scale).round() as u32);
    let mut surface = bitmap.surface(scale);
    paint_slide(&mut Painter { document, fonts, pictures, surface: &mut surface }, index, Rect::new(0.0, 0.0, width, height))?;
    let bitmap = tone.applied(bitmap);
    let picture = Image::from_rgba8(SharedPixelBuffer::<Rgba8Pixel>::clone_from_slice(bitmap.pixels(), bitmap.width(), bitmap.height()));
    Ok((document.slide(index)?.clone(), picture))
}

impl App {
    pub(super) fn show_slides(&self) {
        let model = &self.slides_screen.thumbs;
        let shown: Vec<Image> = model.iter().map(|thumb| thumb.picture).collect();
        let painted = self.slides_screen.painted.borrow();
        let rows = self.with_deck(|deck| {
            let count = deck.document.slide_count();
            let stale = |index: usize| if shown.len() == count { shown[index].clone() } else { Image::default() };
            let sections = deck.document.sections();
            let owner = |index: usize| deck.document.section_at(index).map(|section| section.id);
            let named = |index: usize| {
                sections.first()?;
                let own = owner(index)?;
                (index == 0 || owner(index - 1).as_ref() != Some(&own)).then(|| sections.iter().find(|section| section.id == own).map(|section| section.name.as_str())).flatten()
            };
            let row = |index: usize| SlideThumb {
                section: named(index).unwrap_or_default().into(),
                remarks: deck.document.comment_count(index) as i32,
                number: index as i32 + 1,
                active: index == deck.view.slide(),
                hidden: deck.document.is_slide_hidden(index),
                picture: fresh(&painted, &deck.document, index).cloned().unwrap_or_else(|| stale(index)),
            };
            (0..count).map(row).collect::<Vec<_>>()
        });
        crate::desk::sync(model, rows.unwrap_or_default());
    }

    pub(super) fn see_thumbs(&self, (first, last): (i32, i32), size: (f32, f32)) {
        if self.slides_screen.card.replace(size) != size {
            self.slides_screen.painted.borrow_mut().clear();
        }
        self.slides_screen.seen.set((first.max(0) as usize, last.max(0) as usize));
        self.thumbs_soon(Duration::ZERO);
    }

    pub(super) fn thumbs_soon(&self, wait: Duration) {
        self.slides_screen.painting.start(TimerMode::SingleShot, wait, || Self::with_current(Self::paint_next_thumb));
    }

    pub(super) fn paint_next_thumb(&self) {
        let seen = self.slides_screen.seen.get();
        let size = (self.slides_screen.card.get(), self.home.window().scale_factor());
        let mut painted = self.slides_screen.painted.borrow_mut();
        let mut pictures = self.slides_screen.pictures.borrow_mut();
        let outcome = self.with_type(|deck, fonts| {
            keep_near(&mut painted, &deck.document, seen);
            let last = seen.1.min(deck.document.slide_count().saturating_sub(1));
            let index = (seen.0..=last).find(|index| fresh(&painted, &deck.document, *index).is_none())?;
            Some(paint_thumb((&deck.document, index, deck.view.tone()), size, fonts, &mut pictures))
        });
        drop(pictures);
        match outcome.flatten() {
            Some(Ok(thumb)) => painted.push(thumb),
            Some(Err(error)) => return eprintln!("slide: {error}"),
            None => return,
        }
        drop(painted);
        self.show_slides();
        self.thumbs_soon(Duration::ZERO);
    }
}
