use super::present::Sheet;
use crate::app::App;
use crate::{PointerStep, SlideStep};
use office_paint::{Color, Surface};
use office_slide::{Answer, Ink, Spot};
use slint::platform::Key;
use slint::SharedString;

pub(super) const HIGHLIGHTER: Color = Color::rgb(250, 204, 21).with_alpha(115);
const USUAL_PEN: Color = Color::rgb(239, 68, 68);
const PEN_WIDTH: f32 = 3.0;
const HIGHLIGHTER_WIDTH: f32 = 20.0;
const ERASER_REACH: f32 = 15.0;
const SMOOTH_STEP: f32 = 2.0;
pub(super) const NO_TOOL: i32 = 0;
pub(super) const PEN: i32 = 1;
pub(super) const MARKER: i32 = 2;
pub(super) const ERASER: i32 = 3;
pub(super) const LASER: i32 = 4;
pub(super) const SPOTLIGHT: i32 = 5;
pub(super) const MAGNIFIER: i32 = 6;
const BLACK: i32 = 1;
const WHITE: i32 = 2;

pub(super) struct Marks {
    slide: usize,
    pen: Color,
    lines: Vec<Ink>,
    is_drawing: bool,
    hovered: Option<Spot>,
}

impl Marks {
    pub fn new(pen: &str) -> Self {
        Self { slide: 0, pen: Color::parse(pen).unwrap_or(USUAL_PEN), lines: Vec::new(), is_drawing: false, hovered: None }
    }

    pub fn belong_to(&mut self, slide: usize) {
        if slide != self.slide {
            *self = Self { slide, pen: self.pen, lines: Vec::new(), is_drawing: false, hovered: None };
        }
    }

    pub fn paint(&self, surface: &mut Surface, sheet: &Sheet) {
        self.lines.iter().for_each(|line| line.paint(surface, (sheet.left, sheet.top), sheet.zoom));
    }

    fn draw(&mut self, tool: i32, step: PointerStep, (point, zoom): ((f32, f32), f32)) {
        match step {
            PointerStep::Press => {
                self.is_drawing = true;
                match tool {
                    PEN => self.lines.push(Ink::new(self.pen, PEN_WIDTH / zoom)),
                    MARKER => self.lines.push(Ink::new(HIGHLIGHTER, HIGHLIGHTER_WIDTH / zoom)),
                    _ => {}
                }
            }
            PointerStep::Drag if self.is_drawing => {}
            _ => {
                self.is_drawing = false;
                return;
            }
        }
        if tool == ERASER {
            let lines = std::mem::take(&mut self.lines);
            self.lines = lines.into_iter().flat_map(|line| line.erased(point, ERASER_REACH / zoom)).collect();
        } else if let Some(line) = self.lines.last_mut() {
            line.reach(point, SMOOTH_STEP);
        }
    }
}

fn step_of(text: &str) -> Option<SlideStep> {
    let any = |keys: &[Key]| keys.iter().any(|key| text == SharedString::from(*key).as_str());
    if any(&[Key::Escape]) {
        Some(SlideStep::Leave)
    } else if any(&[Key::LeftArrow, Key::UpArrow, Key::PageUp, Key::Backspace]) {
        Some(SlideStep::Back)
    } else if any(&[Key::Home]) {
        Some(SlideStep::First)
    } else if any(&[Key::End]) {
        Some(SlideStep::Last)
    } else if any(&[Key::RightArrow, Key::DownArrow, Key::PageDown, Key::Return]) || matches!(text, " " | "n" | "N") {
        Some(SlideStep::Next)
    } else {
        None
    }
}

impl App {
    pub(super) fn show_key(&self, text: &str) -> bool {
        if let Some(step) = step_of(text) {
            self.step_show(step);
            return true;
        }
        if self.is_kiosk() {
            return true;
        }
        let slides = self.slides();
        let use_blank = |blank: i32| self.blank_show(if slides.get_blank() == blank { 0 } else { blank });
        match text.to_lowercase().as_str() {
            "p" => self.use_show_tool(PEN),
            "i" => self.use_show_tool(MARKER),
            "e" => self.use_show_tool(ERASER),
            "l" => self.use_show_tool(LASER),
            "s" => self.use_show_tool(SPOTLIGHT),
            "z" => self.use_show_tool(MAGNIFIER),
            "t" => return self.show_extra("prompter"),
            "b" => use_blank(BLACK),
            "w" => use_blank(WHITE),
            "c" => {
                self.with_show(|show, _, _| show.marks.lines.clear());
                self.paint_soon();
            }
            key => return self.play_pad(key),
        }
        true
    }

    fn show_point(&self, at: (f32, f32)) -> Option<((f32, f32), f32)> {
        let width = self.with_deck(|deck| deck.document.aspect().width())?;
        let sheet = Sheet::within(self.show_size(), width);
        Some((sheet.point(at), sheet.zoom))
    }

    fn show_spot(&self, at: (f32, f32)) -> Option<(Spot, bool)> {
        let (point, _) = self.show_point(at)?;
        self.with_show(|show, document, fonts| if show.running.is_ended() { None } else { show.running.spot(document, fonts, point, show.now()) })?
    }

    pub(super) fn show_pointer(&self, step: PointerStep, at: (f32, f32)) {
        let slides = self.slides();
        let tool = slides.get_show_tool();
        self.point_lens(at);
        if (PEN..=ERASER).contains(&tool) && slides.get_blank() == 0 && !slides.get_ended() {
            let Some(place) = self.show_point(at) else { return };
            self.with_show(|show, _, _| show.marks.draw(tool, step, place));
            return self.paint_soon();
        }
        match step {
            PointerStep::Context => self.step_show(SlideStep::Back),
            PointerStep::Press => self.click_show(at),
            _ => {}
        }
    }

    fn click_show(&self, at: (f32, f32)) {
        let is_blank = self.slides().get_blank() != 0;
        let spot = if is_blank { None } else { self.show_spot(at) };
        if spot.is_some_and(|(spot, on_hover)| !on_hover && self.follow_spot(&spot)) {
            return;
        }
        if is_blank || self.with_show(|show, _, _| show.running.goes_on_click()).unwrap_or_default() {
            self.step_show(SlideStep::Next);
        }
    }

    fn follow_spot(&self, spot: &Spot) -> bool {
        let answer = self.with_show(|show, document, _| show.running.follow(document, spot, show.now()));
        let is_dead = matches!(answer, Some(Ok(Answer::Stay)));
        self.hear_show();
        self.answer_show(answer);
        !is_dead
    }

    pub(super) fn hover_show(&self, at: (f32, f32)) {
        self.point_lens(at);
        let slides = self.slides();
        if slides.get_show_tool() != NO_TOOL || slides.get_blank() != 0 {
            return;
        }
        let found = self.show_spot(at);
        slides.set_over_link(found.as_ref().is_some_and(|(_, on_hover)| !on_hover));
        let spot = found.as_ref().map(|(spot, _)| spot.clone());
        let is_new = self.with_show(|show, _, _| std::mem::replace(&mut show.marks.hovered, spot.clone()) != spot).unwrap_or_default();
        if let Some((spot, true)) = found.filter(|_| is_new) {
            self.follow_spot(&spot);
        }
    }
}
