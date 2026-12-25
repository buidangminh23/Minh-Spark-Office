use crate::app::App;
use office_paint::Rect;
use office_slide::{ElementId, Painter, Preview, SlideError};
use slint::TimerMode;
use std::time::{Duration, Instant};

const FRAME: Duration = Duration::from_millis(16);

pub(super) struct Playing {
    preview: Preview,
    began: Instant,
}

impl App {
    fn play(&self, preview: Option<Result<Option<Preview>, SlideError>>) -> bool {
        let Some(Ok(preview)) = preview else {
            self.report(preview.map(|started| started.map(|_| ())));
            return false;
        };
        let is_playing = preview.is_some();
        self.slides_screen.preview.replace(preview.map(|preview| Playing { preview, began: Instant::now() }));
        self.paint_soon();
        is_playing
    }

    pub(super) fn play_passing(&self) -> bool {
        self.play(self.with_deck(|deck| Preview::passing(&deck.document, deck.view.slide(), 0.0)))
    }

    pub(super) fn play_effects(&self, only: &[ElementId]) -> bool {
        self.play(self.with_deck(|deck| Preview::effects(&deck.document, deck.view.slide(), |item| only.is_empty() || only.contains(&item.element), 0.0)))
    }

    pub(super) fn paint_preview(&self, painter: &mut Painter, area: Rect) -> Result<(), SlideError> {
        let mut playing = self.slides_screen.preview.borrow_mut();
        let Some(Playing { preview, began }) = playing.as_mut() else { return Ok(()) };
        let now = began.elapsed().as_secs_f64();
        if preview.is_over(now) {
            *playing = None;
            return Ok(());
        }
        self.slides_screen.playing.start(TimerMode::SingleShot, FRAME, || Self::with_current(Self::paint_soon));
        preview.paint(painter, area, now)
    }
}
