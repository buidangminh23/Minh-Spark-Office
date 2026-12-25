use crate::document::Document;
use crate::error::SlideError;
use crate::fields::Fields;

const SETTINGS: &str = "showSettings";
const KIOSK: &str = "kiosk";
const WINDOWED: &str = "window";
const SPEAKER: &str = "speaker";
const PEN: &str = "#EF4444";
const LASER: &str = "#FF0033";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum ShowKind {
    #[default]
    Speaker,
    Window,
    Kiosk,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ShowSettings {
    pub kind: ShowKind,
    pub loops: bool,
    pub without_effects: bool,
    pub range: (Option<usize>, Option<usize>),
    pub custom: Option<String>,
    pub uses_timings: bool,
    pub presenter: bool,
    pub pen: String,
    pub laser: String,
}

#[derive(Clone, Debug, Default)]
pub struct ShowPlan {
    pub order: Vec<usize>,
    pub start: usize,
    pub loops: bool,
    pub uses_timings: bool,
    pub is_kiosk: bool,
    pub is_windowed: bool,
    pub presenter: bool,
    pub without_effects: bool,
    pub rehearses: bool,
}

impl ShowKind {
    pub const ALL: [(Self, &'static str); 3] = [
        (Self::Speaker, "Do người thuyết trình điều khiển (toàn màn hình)"),
        (Self::Window, "Người xem tự duyệt (trong cửa sổ)"),
        (Self::Kiosk, "Tự chạy ở ki-ốt (toàn màn hình)"),
    ];

    fn name(self) -> &'static str {
        match self {
            Self::Speaker => SPEAKER,
            Self::Window => WINDOWED,
            Self::Kiosk => KIOSK,
        }
    }
}

fn page(settings: &Fields, key: &str) -> Option<usize> {
    settings.number(key).filter(|page| *page >= 1.0).map(|page| page as usize)
}

impl Document {
    pub fn show_settings(&self) -> ShowSettings {
        let saved = self.deck.get::<Fields>(SETTINGS).unwrap_or_default();
        let kind = match saved.text("showType").as_deref() {
            Some(KIOSK) => ShowKind::Kiosk,
            Some(WINDOWED) => ShowKind::Window,
            _ => ShowKind::Speaker,
        };
        ShowSettings {
            kind,
            loops: saved.flag("loop"),
            without_effects: saved.flag("withoutAnimation"),
            range: (page(&saved, "rangeFrom"), page(&saved, "rangeTo")),
            custom: saved.text("customShowId"),
            uses_timings: saved.get::<bool>("useTimings").unwrap_or_else(|| saved.text("advance").as_deref() != Some("manual")),
            presenter: saved.flag("usePresenterView"),
            pen: saved.text("penColor").unwrap_or_else(|| PEN.to_owned()),
            laser: saved.text("laserColor").unwrap_or_else(|| LASER.to_owned()),
        }
    }

    pub fn set_show_settings(&mut self, wanted: &ShowSettings) -> Result<(), SlideError> {
        self.edit_deck(|deck| {
            let mut saved = deck.get::<Fields>(SETTINGS).unwrap_or_default();
            saved.set("showType", wanted.kind.name())?;
            for (key, on) in [("loop", wanted.loops), ("withoutAnimation", wanted.without_effects), ("useTimings", wanted.uses_timings), ("usePresenterView", wanted.presenter)] {
                saved.set(key, &on)?;
            }
            for (key, color, usual) in [("penColor", &wanted.pen, PEN), ("laserColor", &wanted.laser, LASER)] {
                if color != usual || saved.raw(key).is_some() {
                    saved.set(key, color)?;
                }
            }
            saved.set("advance", if wanted.uses_timings { "timings" } else { "manual" })?;
            for (key, page) in [("rangeFrom", wanted.range.0), ("rangeTo", wanted.range.1)] {
                match page {
                    Some(page) => saved.set(key, &page)?,
                    None => saved.remove(key),
                }
            }
            match &wanted.custom {
                Some(id) => saved.set("customShowId", id)?,
                None => saved.remove("customShowId"),
            }
            deck.set(SETTINGS, &saved)
        })
    }

    fn show_order(&self, settings: &ShowSettings) -> Vec<usize> {
        let count = self.slide_count();
        let saved = settings.custom.as_ref().and_then(|id| self.custom_shows().into_iter().find(|show| show.id == *id));
        if let Some(show) = &saved {
            return if show.slides.is_empty() { (0..count).collect() } else { show.slides.clone() };
        }
        let (from, to) = (settings.range.0.unwrap_or(1).min(count), settings.range.1.unwrap_or(count).min(count));
        (from.min(to).max(1) - 1..from.max(to)).collect()
    }

    pub fn show_plan(&self, picked: Option<&[usize]>, from: Option<usize>) -> ShowPlan {
        let settings = self.show_settings();
        let order = picked.filter(|slides| !slides.is_empty()).map_or_else(|| self.show_order(&settings), <[usize]>::to_vec);
        let shown = |place: &usize| !self.is_slide_hidden(order[*place]);
        let start = match from {
            Some(slide) => order.iter().position(|index| *index == slide).unwrap_or(0),
            None => (0..order.len()).find(shown).unwrap_or(0),
        };
        let is_kiosk = settings.kind == ShowKind::Kiosk;
        ShowPlan {
            start,
            loops: settings.loops || is_kiosk,
            uses_timings: is_kiosk || settings.uses_timings,
            is_kiosk,
            is_windowed: settings.kind == ShowKind::Window,
            presenter: settings.presenter && settings.kind == ShowKind::Speaker,
            without_effects: settings.without_effects,
            rehearses: false,
            order,
        }
    }

    pub fn set_timings(&mut self, times: &[(usize, f64)]) -> Result<(), SlideError> {
        self.edit_slides(|index, fields| {
            let Some((_, seconds)) = times.iter().find(|(slide, _)| *slide == index) else { return Ok(()) };
            fields.set_number("rehearsedSeconds", *seconds)?;
            let mut change = super::edits::transition_fields(fields)?;
            change.set_number("advanceAfterSeconds", *seconds)?;
            fields.set("transition", &change)
        })
    }

    pub fn clear_timings(&mut self) -> Result<(), SlideError> {
        self.edit_slides(|_, fields| {
            fields.remove("rehearsedSeconds");
            let Some(mut change) = fields.get::<Fields>("transition") else { return Ok(()) };
            change.remove("advanceAfterSeconds");
            fields.set("transition", &change)
        })
    }
}
