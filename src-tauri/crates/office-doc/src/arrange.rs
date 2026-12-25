use crate::paginate::{Frame, Place};
use crate::units::Measure;

const LEAST_LEFT: f32 = 1.0;
const MOST_SPREAD: f32 = 0.5;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Vertical {
    #[default]
    Top,
    Center,
    Bottom,
    Justify,
}

impl Vertical {
    pub fn parse(name: &str) -> Self {
        match name {
            "center" => Self::Center,
            "bottom" => Self::Bottom,
            "justify" => Self::Justify,
            _ => Self::Top,
        }
    }
}

fn spread(places: &mut [Place], measures: &[&Measure], left: f32) {
    let starts = |place: &Place| place.unit == 0 && place.skip == 0.0 && !place.repeated && measures[place.slot].units[0].repeats.is_none();
    let count = places.iter().filter(|place| starts(place)).count();
    if count < 2 {
        return;
    }
    let gap = left / (count - 1) as f32;
    let mut seen = 0_usize;
    for place in places {
        seen += usize::from(starts(place));
        place.y += gap * seen.saturating_sub(1) as f32;
    }
}

pub fn arrange(places: &mut [Place], measures: &[&Measure], (frame, reserves): (Frame, &[f32]), (how, page_height): (Vertical, f32)) {
    if how == Vertical::Top {
        return;
    }
    let last = places.last().map_or(0, |place| place.page);
    for page in places.chunk_by_mut(|left, right| (left.page, left.column) == (right.page, right.column)) {
        let bottom = page.iter().map(|place| place.y + place.height).fold(0.0, f32::max);
        let left = frame.bottom - reserves.get(page[0].page).copied().unwrap_or(0.0) - bottom;
        if left <= LEAST_LEFT {
            continue;
        }
        match how {
            Vertical::Justify if page[0].page < last && left <= page_height * MOST_SPREAD => spread(page, measures, left),
            Vertical::Justify | Vertical::Top => {}
            Vertical::Center => page.iter_mut().for_each(|place| place.y += left / 2.0),
            Vertical::Bottom => page.iter_mut().for_each(|place| place.y += left),
        }
    }
}
