use super::show_marks::Marks;
use crate::app::App;
use crate::SlideStep;
use office_paint::{Color, Fonts, Rect, Surface};
use office_slide::{paint_slide, Answer, Document, LinkTarget, Painter, ShowPlan, Showing, SlideError, SLIDE_HEIGHT};
use slint::{ComponentHandle, Image, Rgba8Pixel, SharedPixelBuffer, TimerMode};
use std::time::{Duration, Instant};

const FRAME: Duration = Duration::from_millis(16);
const REST: Duration = Duration::from_millis(1);
const MOST_MOVING_PIXELS: f32 = 2_100_000.0;
const NEXT_WIDTH: f32 = 300.0;
const LASER: Color = Color::rgb(255, 0, 51);

pub(super) struct Show {
    pub running: Showing,
    pub marks: Marks,
    pub ahead: f64,
    began: Instant,
    was_full: bool,
    clock_from: f64,
    paused_at: Option<f64>,
}

pub(super) struct Sheet {
    pub left: f32,
    pub top: f32,
    pub zoom: f32,
}

impl Sheet {
    pub fn within(size: (f32, f32), width: f32) -> Self {
        let zoom = (size.0 / width).min(size.1 / SLIDE_HEIGHT);
        Self { left: (size.0 - width * zoom) / 2.0, top: (size.1 - SLIDE_HEIGHT * zoom) / 2.0, zoom }
    }

    pub fn point(&self, (x, y): (f32, f32)) -> (f32, f32) {
        ((x - self.left) / self.zoom, (y - self.top) / self.zoom)
    }
}

impl Show {
    fn new(running: Showing, pen: &str, was_full: bool) -> Self {
        Self { running, marks: Marks::new(pen), ahead: 0.0, began: Instant::now(), was_full, clock_from: 0.0, paused_at: None }
    }

    pub fn now(&self) -> f64 {
        self.began.elapsed().as_secs_f64() + self.ahead
    }

    fn step(&mut self, document: &Document, step: SlideStep) -> Result<Answer, SlideError> {
        let now = self.now();
        match step {
            SlideStep::Next => self.running.next(document, now),
            SlideStep::Back => self.running.back(document, now),
            SlideStep::First => self.running.go(document, &LinkTarget::First, now),
            SlideStep::Last => self.running.go(document, &LinkTarget::Last, now),
            SlideStep::Leave => Ok(Answer::Left),
        }
    }

    fn clock(&self) -> String {
        let seconds = (self.paused_at.unwrap_or_else(|| self.now()) - self.clock_from).max(0.0) as u64;
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    }

    fn pause(&mut self) {
        let now = self.now();
        match self.paused_at.take() {
            Some(paused) => self.clock_from += now - paused,
            None => self.paused_at = Some(now),
        }
    }

    fn restart(&mut self) {
        self.clock_from = self.now();
        self.paused_at = self.paused_at.map(|_| self.clock_from);
    }
}

impl App {
    pub(super) fn present(&self, from: Option<usize>) -> bool {
        self.present_as(from, |_| {})
    }

    pub(super) fn present_as(&self, from: Option<usize>, change: impl FnOnce(&mut ShowPlan)) -> bool {
        self.end_text();
        let plan = self.with_deck(|deck| {
            let mut plan = deck.document.show_plan(None, from);
            change(&mut plan);
            let is_empty = plan.order.iter().all(|index| deck.document.is_slide_hidden(*index));
            (!is_empty).then_some(plan)
        });
        match plan {
            Some(Some(plan)) => self.start_show(plan),
            Some(None) => self.tell("Mọi trang chiếu đang ẩn. Hiện ít nhất một trang để trình chiếu."),
            None => return false,
        }
        true
    }

    pub(super) fn start_show(&self, plan: ShowPlan) {
        self.end_text();
        self.slides_screen.preview.take();
        let window = self.home.window();
        let was_full = window.is_fullscreen();
        let (is_windowed, is_presenter) = (plan.is_windowed, plan.presenter);
        let settings = self.with_deck(|deck| deck.document.show_settings()).unwrap_or_default();
        let running = match self.with_deck(|deck| Showing::start(&deck.document, plan, 0.0)) {
            Some(Ok(running)) => running,
            outcome => return self.report(outcome.map(|started| started.map(|_| ()))),
        };
        self.slides_screen.show.replace(Some(Show::new(running, &settings.pen, was_full)));
        self.slides_screen.stage.set((0.0, 0.0));
        window.set_fullscreen(!is_windowed);
        let laser = Color::parse(&settings.laser).unwrap_or(LASER);
        let slides = self.slides();
        slides.set_laser_color(slint::Color::from_rgb_u8(laser.red, laser.green, laser.blue));
        slides.set_presenter(is_presenter);
        slides.set_show_tools(!self.is_kiosk());
        slides.set_showing(true);
        self.show_step();
    }

    pub(super) fn with_show<T>(&self, work: impl FnOnce(&mut Show, &Document, &mut Fonts) -> T) -> Option<T> {
        let mut show = self.slides_screen.show.borrow_mut();
        let show = show.as_mut()?;
        self.with_type(|deck, fonts| work(show, &deck.document, fonts))
    }

    pub(super) fn is_kiosk(&self) -> bool {
        self.with_show(|show, _, _| show.running.plan.is_kiosk).unwrap_or_default()
    }

    pub(super) fn step_show(&self, step: SlideStep) {
        if step != SlideStep::Leave {
            if self.is_kiosk() {
                return;
            }
            if self.slides().get_blank() != 0 {
                return self.blank_show(0);
            }
        }
        let answer = self.with_show(|show, document, _| show.step(document, step));
        self.answer_show(answer);
    }

    pub(super) fn answer_show(&self, answer: Option<Result<Answer, SlideError>>) {
        match answer {
            None | Some(Ok(Answer::Stay)) => {}
            Some(Ok(Answer::Moved)) => self.show_step(),
            Some(Ok(Answer::Open(url))) => self.slides().invoke_open_link(url.into()),
            Some(Ok(Answer::Left)) => self.leave_show(),
            Some(Err(error)) => {
                self.leave_show();
                self.report(Some(Err(error)));
            }
        }
    }

    fn show_step(&self) {
        let told = self.with_show(|show, document, _| {
            let slide = show.running.slide_index();
            show.marks.belong_to(slide);
            (slide, document.slide_count(), show.running.steps(), show.running.is_ended(), document.notes(slide).unwrap_or_default())
        });
        let Some((slide, count, (step, steps), ended, notes)) = told else { return };
        let slides = self.slides();
        slides.set_ended(ended);
        slides.set_over_link(false);
        slides.set_show_place(self.text.fill("Trang chiếu {0} / {1}", &[&(slide + 1).to_string(), &count.to_string()]).into());
        slides.set_show_steps(if steps > 0 { self.text.fill("(Hoạt hình: {0}/{1})", &[&step.to_string(), &steps.to_string()]) } else { String::new() }.into());
        slides.set_show_notes(notes.into());
        self.show_clock();
        self.show_next_slide();
        self.paint_soon();
    }

    fn show_next_slide(&self) {
        let picture = if self.slides().get_presenter() { self.next_picture() } else { None };
        self.slides().set_next_picture(picture.unwrap_or_default());
    }

    fn next_picture(&self) -> Option<Image> {
        let scale = self.home.window().scale_factor();
        let mut pictures = self.slides_screen.pictures.borrow_mut();
        let painted = self.with_show(|show, document, fonts| {
            let index = show.running.next_index(document)?;
            let size = (NEXT_WIDTH, NEXT_WIDTH * SLIDE_HEIGHT / document.aspect().width());
            let mut pixels = SharedPixelBuffer::<Rgba8Pixel>::new((size.0 * scale) as u32, (size.1 * scale) as u32);
            let (width, height) = (pixels.width(), pixels.height());
            let mut surface = Surface::new(pixels.make_mut_bytes(), width, height, scale);
            let mut painter = Painter { document, fonts, pictures: &mut pictures, surface: &mut surface };
            Some(paint_slide(&mut painter, index, Rect::new(0.0, 0.0, size.0, size.1)).map(|()| Image::from_rgba8(pixels)))
        });
        match painted.flatten()? {
            Ok(picture) => Some(picture),
            Err(error) => {
                eprintln!("slide: {error}");
                None
            }
        }
    }

    fn show_clock(&self) {
        if let Some((clock, is_running)) = self.with_show(|show, _, _| (show.clock(), show.paused_at.is_none())) {
            self.slides().set_show_clock(clock.into());
            self.slides().set_clock_running(is_running);
        }
    }

    pub(super) fn show_button(&self, value: &str) {
        if self.show_extra(value) {
            return;
        }
        match value {
            "leave" => return self.leave_show(),
            "full" => {
                self.slides().set_presenter(false);
                return self.show_step();
            }
            "pause" => self.with_show(|show, _, _| show.pause()),
            "restart" => self.with_show(|show, _, _| show.restart()),
            _ => None,
        };
        self.show_clock();
    }

    pub(super) fn blank_show(&self, blank: i32) {
        self.slides().set_blank(blank);
        self.with_show(|show, _, _| {
            let now = show.now();
            show.running.set_blank(blank != 0, now);
        });
        self.paint_soon();
    }

    fn leave_show(&self) {
        let Some(show) = self.slides_screen.show.take() else { return };
        self.slides_screen.playing.stop();
        self.slides_screen.speaker.stop();
        let (now, last, rehearses) = (show.now(), show.running.slide_index(), show.running.plan.rehearses);
        let slides = self.slides();
        slides.set_showing(false);
        slides.set_presenter(false);
        slides.set_blank(0);
        self.rest_extras();
        slides.set_next_picture(Image::default());
        self.home.window().set_fullscreen(show.was_full);
        let editor = self.editor();
        editor.set_focus_turn(editor.get_focus_turn().wrapping_add(1));
        self.pick_slide(last);
        if rehearses {
            self.offer_timings(show.running.finish(now));
        }
    }

    pub(crate) fn is_showing(&self) -> bool {
        self.slides_screen.show.borrow().is_some()
    }

    pub(super) fn resize_show(&self, size: (f32, f32)) {
        self.slides_screen.stage.set(size);
        self.paint_soon();
    }

    pub(super) fn show_size(&self) -> (f32, f32) {
        let size = self.slides_screen.stage.get();
        if size.0 > 0.0 && size.1 > 0.0 {
            return size;
        }
        let window = self.home.window();
        let whole = window.size().to_logical(window.scale_factor());
        (whole.width, whole.height)
    }

    pub(super) fn paint_show(&self) {
        let size = self.show_size();
        let Some(is_moving) = self.with_show(|show, _, _| show.running.is_moving(show.now())) else { return };
        let full = self.home.window().scale_factor();
        let scale = if is_moving { full.min((MOST_MOVING_PIXELS / (size.0 * size.1)).sqrt()) } else { full };
        let begun = Instant::now();
        let show = |picture| self.slides().set_picture(picture);
        self.paint_scaled(size, scale, show, |canvas| {
            let area = Rect::new(0.0, 0.0, size.0, size.1);
            let mut surface = Surface::new(canvas.pixels, canvas.width, canvas.height, canvas.scale);
            surface.fill(area, Color::BLACK);
            let mut pictures = self.slides_screen.pictures.borrow_mut();
            let outcome = self.with_show(|show, document, fonts| {
                let now = show.now();
                show.running.paint(&mut Painter { document, fonts, pictures: &mut pictures, surface: &mut surface }, area, now)?;
                show.marks.paint(&mut surface, &Sheet::within(size, document.aspect().width()));
                Ok::<_, SlideError>(())
            });
            if let Some(Err(error)) = outcome {
                eprintln!("slide: {error}");
            }
        });
        self.show_lens();
        self.hear_show();
        self.wake_show(is_moving, begun.elapsed());
    }

    fn wake_show(&self, is_moving: bool, spent: Duration) {
        let left = self.with_show(|show, _, _| show.running.wait(show.now())).flatten();
        let wait = if is_moving { Some(FRAME.saturating_sub(spent).max(REST)) } else { left.and_then(|left| Duration::try_from_secs_f64(left).ok()) };
        match wait {
            Some(wait) => self.slides_screen.playing.start(TimerMode::SingleShot, wait, || Self::with_current(Self::beat_show)),
            None => self.slides_screen.playing.stop(),
        }
    }

    pub(super) fn beat_show(&self) {
        let answer = self.with_show(|show, document, _| show.running.tick(document, show.now()));
        if matches!(answer, Some(Ok(Answer::Stay))) {
            return self.paint_show();
        }
        self.answer_show(answer);
    }
}
