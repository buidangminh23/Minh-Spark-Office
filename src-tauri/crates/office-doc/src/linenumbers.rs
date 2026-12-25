use crate::fields::Fields;
use crate::paginate::Place;
use crate::units::{Measure, PieceBody, TextUnit};
use office_paint::{Color, Fonts, Surface, TextOptions, TextStyle};

const SIZE: f32 = 12.0;
const LINE: f32 = 1.5;
const EDGE: f32 = 14.0;
const INK: Color = Color::rgb(0x7d, 0x88, 0x9b);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Restart {
    Never,
    Page,
    Section,
}

#[derive(Clone, Copy, Debug)]
pub struct LineNumbers {
    restart: Restart,
    step: usize,
}

impl LineNumbers {
    pub fn read(page: &Fields) -> Option<Self> {
        let restart = match page.text("lineNumberMode").as_deref() {
            Some("page") => Restart::Page,
            Some("section") => Restart::Section,
            _ => Restart::Never,
        };
        page.flag("lineNumbers").then(|| Self { restart, step: page.number("lineNumberStep").map_or(1, |step| step.max(1.0) as usize) })
    }

    pub fn count(&self, places: &[Place], measures: &[&Measure]) -> Vec<usize> {
        let (mut count, mut page) = (0, 0);
        let mut starts = Vec::with_capacity(places.len());
        for place in places {
            let size = &measures[place.slot].units[place.unit];
            if (self.restart == Restart::Page && place.page != page) || (self.restart == Restart::Section && size.starts_section) {
                count = 0;
            }
            page = place.page;
            starts.push(count);
            count += if size.numbered { place.lines.len() } else { 0 };
        }
        starts
    }

    pub fn paint(&self, fonts: &mut Fonts, surface: &mut Surface, text: &TextUnit, (place, start, x, y): (&Place, usize, f32, f32)) {
        for (at, line) in place.lines.clone().enumerate() {
            let number = start + at + 1;
            if !number.is_multiple_of(self.step) {
                continue;
            }
            let style = TextStyle { size: SIZE, color: INK, ..TextStyle::default() };
            let block = fonts.layout(&number.to_string(), &style, &[], TextOptions { line_height: Some(LINE), ..TextOptions::default() }, surface.scale());
            fonts.draw(surface, &block, x - EDGE - block.width(), y + text.ink_top(line));
        }
    }
}

impl TextUnit {
    fn ink_top(&self, line: usize) -> f32 {
        let spot = &self.lines[line];
        let piece = &self.pieces[spot.piece];
        let PieceBody::Text(words) = &piece.body else { return spot.top };
        words.block.layout().get(spot.line).map_or(spot.top, |line| piece.y + line.metrics().content_block_min_coord / words.block.scale())
    }
}
