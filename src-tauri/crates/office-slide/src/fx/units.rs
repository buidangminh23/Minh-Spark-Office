use super::timeline::UnitMode;
use crate::text::{line_starts, TextBody};
use office_paint::Rect;
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

const MOST_UNITS: usize = 600;

fn words(text: &str) -> impl Iterator<Item = Range<usize>> + '_ {
    text.split_whitespace().map(|word| {
        let start = word.as_ptr() as usize - text.as_ptr() as usize;
        start..start + word.len()
    })
}

fn units(text: &str, mode: UnitMode) -> Vec<Range<usize>> {
    let letters = |word: Range<usize>| text[word.clone()].grapheme_indices(true).map(move |(at, letter)| word.start + at..word.start + at + letter.len()).collect::<Vec<_>>();
    match mode {
        UnitMode::Paragraph => line_starts(text).filter(|(_, line)| !line.trim().is_empty()).map(|(start, line)| start..start + line.len()).collect(),
        UnitMode::Word => words(text).take(MOST_UNITS).collect(),
        UnitMode::Letter => words(text).flat_map(letters).take(MOST_UNITS).collect(),
    }
}

pub fn count_units(text: &str, mode: UnitMode) -> usize {
    units(text, mode).len()
}

fn joined(one: Rect, two: Rect) -> Rect {
    let (x, y) = (one.x.min(two.x), one.y.min(two.y));
    Rect::new(x, y, one.right().max(two.right()) - x, one.bottom().max(two.bottom()) - y)
}

pub fn unit_places(body: &TextBody, mode: UnitMode) -> Vec<Rect> {
    let place = |range: Range<usize>| {
        let spots = body.block.spots(range).into_iter().reduce(joined).unwrap_or(Rect::new(0.0, 0.0, 0.0, 0.0));
        let left = if mode == UnitMode::Paragraph { body.x.min(body.x + spots.x) } else { body.x + spots.x };
        body.placed(Rect::new(left, body.y + spots.y, body.x + spots.right() - left, spots.height))
    };
    units(&body.text, mode).into_iter().map(place).collect()
}
