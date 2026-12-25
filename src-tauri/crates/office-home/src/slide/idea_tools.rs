use super::pane::{Shown, Side};
use crate::app::App;
use crate::PaneRow;
use office_paint::Fonts;
use office_slide::{paint_slide, Aspect, Document, Idea, Painter, Slide, SlideError, IDEAS, SLIDE_HEIGHT};
use slint::Image;
use std::sync::Arc;

const PICTURE_WIDTH: f32 = 236.0;
const DONE: &str = "Đã áp dụng bố cục thiết kế từ AI Designer";

struct Sketch {
    index: usize,
    slide: Slide,
    picture: Image,
}

pub(super) struct Ideas {
    aspect: Aspect,
    source: Arc<Slide>,
    now: Arc<Slide>,
    used: Option<usize>,
    sketches: Vec<Sketch>,
}

impl Ideas {
    fn is_for(&self, document: &Document, slide: &Arc<Slide>) -> bool {
        self.aspect == document.aspect() && Arc::ptr_eq(&self.now, slide)
    }
}

impl App {
    pub(super) fn idea_tool(&self, name: &str) -> bool {
        if name == "ideas" {
            self.end_text();
            self.toggle_pane(Side::Ideas);
        }
        name == "ideas"
    }

    fn sketch(&self, (document, fonts): (&Document, &mut Fonts), source: &Slide, index: usize) -> Result<Sketch, SlideError> {
        let slide = IDEAS[index].applied_to(source)?;
        let sample = document.sample_of(slide.clone());
        let height = PICTURE_WIDTH * SLIDE_HEIGHT / document.aspect().width();
        let mut pictures = self.slides_screen.pictures.borrow_mut();
        let picture = self.picture_of((PICTURE_WIDTH, height), |surface, area| {
            paint_slide(&mut Painter { document: &sample, fonts, pictures: &mut pictures, surface }, 0, area)
        })?;
        Ok(Sketch { index, slide, picture })
    }

    fn sketches(&self, (document, fonts): (&Document, &mut Fonts), source: &Arc<Slide>) -> Result<Ideas, SlideError> {
        let mut order: Vec<usize> = (0..IDEAS.len()).collect();
        order.sort_by_key(|index| !IDEAS[*index].holds_media(source));
        let sketches = order.into_iter().map(|index| self.sketch((document, fonts), source, index)).collect::<Result<_, _>>()?;
        Ok(Ideas { aspect: document.aspect(), source: source.clone(), now: source.clone(), used: None, sketches })
    }

    fn idea_row(&self, ideas: &Ideas, sketch: &Sketch) -> PaneRow {
        let idea: &Idea = &IDEAS[sketch.index];
        let hint = match (Idea::is_open_to(&ideas.source), idea.holds_media(&ideas.source)) {
            (false, _) => String::new(),
            (true, true) => format!("\n{}", self.text.t("Tự xếp ảnh, bảng vào khung riêng")),
            (true, false) => format!("\n{}", self.text.t("Ảnh, bảng giữ nguyên vị trí cũ")),
        };
        PaneRow {
            label: format!("{}{hint}", self.text.t(idea.title)).into(),
            detail: self.text.t(idea.category).into(),
            value: sketch.index.to_string().into(),
            on: ideas.used == Some(sketch.index),
            picture: sketch.picture.clone(),
            ..PaneRow::default()
        }
    }

    pub(super) fn idea_pane(&self) -> Shown {
        let kept = &self.slides_screen.pane.ideas;
        let fresh = self.with_type(|deck, fonts| {
            let slide = deck.document.slide(deck.view.slide())?;
            let is_known = kept.borrow().as_ref().is_some_and(|ideas| ideas.is_for(&deck.document, slide));
            if is_known { Ok(None) } else { self.sketches((&deck.document, fonts), slide).map(Some) }
        });
        match fresh {
            Some(Ok(Some(ideas))) => drop(kept.replace(Some(ideas))),
            Some(Err(error)) => {
                kept.take();
                self.report(Some(Err(error)));
            }
            _ => {}
        }
        let rows = kept.borrow().as_ref().map(|ideas| ideas.sketches.iter().map(|sketch| self.idea_row(ideas, sketch)).collect()).unwrap_or_default();
        Shown { title: self.text.t("Ý tưởng thiết kế"), empty: String::new(), tools: Vec::new(), rows }
    }

    pub(super) fn use_idea(&self, value: &str) {
        let kept = &self.slides_screen.pane.ideas;
        let wanted = value.parse().ok().and_then(|index: usize| Some((index, kept.borrow().as_ref()?.sketches.iter().find(|sketch| sketch.index == index)?.slide.clone())));
        let Some((index, slide)) = wanted else { return };
        self.end_text();
        let outcome = self.with_deck(|deck| {
            let place = deck.view.slide();
            deck.document.redesign(place, slide)?;
            deck.view.select(Vec::new());
            let mut kept = kept.borrow_mut();
            if let Some(ideas) = kept.as_mut() {
                ideas.now = deck.document.slide(place)?.clone();
                ideas.used = Some(index);
            }
            Ok(())
        });
        let is_done = matches!(outcome, Some(Ok(())));
        self.report(outcome);
        self.touched();
        if is_done {
            self.tell(DONE);
        }
    }
}
