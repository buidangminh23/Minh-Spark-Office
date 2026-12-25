use super::catalog::Category;
use super::frame::Frame;
use super::timeline::{After, Item, Repeat, Timeline, UnitMode};
use crate::element::ElementId;
use office_paint::Color;

const PREVIEW_GAP: f64 = 0.15;
const PREVIEW_HOLD: f64 = 0.5;
const PREVIEW_ROUNDS: f64 = 2.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Step {
    Main(usize),
    Trigger(usize),
}

#[derive(Clone, Copy, Debug)]
struct Run {
    step: Step,
    started: f64,
    is_closed: bool,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Look {
    pub is_hidden: bool,
    pub frame: Frame,
    pub units: Option<Vec<Frame>>,
    pub dimmed: Option<Color>,
}

pub struct Playback {
    pub timeline: Timeline,
    runs: Vec<Run>,
    clicks: usize,
}

impl Item {
    fn is_endless(&self) -> bool {
        !matches!(self.repeat, Repeat::Times(_))
    }

    fn rounds(&self) -> f64 {
        let times = if let Repeat::Times(times) = self.repeat { times } else { f64::INFINITY };
        times * if self.reverses { 2.0 } else { 1.0 }
    }

    fn frame(&self, time: f64) -> Option<Frame> {
        let round = (time / self.seconds).max(0.0);
        let (turn, share) = if round >= self.rounds() { (self.rounds().ceil() - 1.0, 1.0 - (self.rounds().ceil() - self.rounds())) } else { (round.floor(), round.fract()) };
        let share = if self.reverses && turn % 2.0 == 1.0 { 1.0 - share } else { share };
        self.plan.as_ref().map(|plan| plan.sample(share as f32, self.ease))
    }

    fn units(&self, time: f64, count: usize) -> Option<Vec<Frame>> {
        let (_, gap) = self.units.filter(|_| count > 0)?;
        (0..count).map(|index| self.frame(time - gap * index as f64)).collect()
    }
}

impl Playback {
    pub fn new(timeline: Timeline) -> Self {
        Self { timeline, runs: Vec::new(), clicks: 0 }
    }

    pub fn enter(&mut self, now: f64) {
        self.runs.push(Run { step: Step::Main(0), started: now, is_closed: false });
    }

    pub fn enter_played(&mut self, now: f64) {
        let closed = |step: usize| Run { step: Step::Main(step), started: now, is_closed: true };
        self.runs = (0..self.timeline.steps.len()).map(closed).collect();
        self.clicks = self.timeline.clicks();
    }

    pub fn close(&mut self) {
        self.runs.iter_mut().for_each(|run| run.is_closed = true);
    }

    pub fn steps(&self) -> (usize, usize) {
        (self.clicks, self.timeline.clicks())
    }

    pub fn has_steps(&self) -> bool {
        self.clicks < self.timeline.clicks()
    }

    pub fn click(&mut self, now: f64) -> bool {
        self.close();
        if !self.has_steps() {
            return false;
        }
        self.clicks += 1;
        self.runs.push(Run { step: Step::Main(self.clicks), started: now, is_closed: false });
        true
    }

    pub fn back(&mut self) -> bool {
        if self.clicks == 0 {
            return false;
        }
        let last = Step::Main(self.clicks);
        self.clicks -= 1;
        self.runs.retain(|run| run.step != last);
        self.close();
        true
    }

    pub fn fire(&mut self, element: &str, now: f64) -> bool {
        let Some(index) = self.timeline.triggers.iter().position(|(id, _)| id.as_ref() == element) else { return false };
        self.close();
        self.runs.retain(|run| run.step != Step::Trigger(index));
        self.runs.push(Run { step: Step::Trigger(index), started: now, is_closed: false });
        true
    }

    fn items(&self, step: Step) -> &[Item] {
        match step {
            Step::Main(index) => self.timeline.steps.get(index).map_or(&[], Vec::as_slice),
            Step::Trigger(index) => self.timeline.triggers.get(index).map_or(&[], |(_, items)| items.as_slice()),
        }
    }

    pub fn is_moving(&self, now: f64) -> bool {
        let moves = |run: &Run| {
            let time = now - run.started;
            self.items(run.step).iter().any(|item| match item.repeat {
                Repeat::SlideEnd => true,
                Repeat::NextClick => !run.is_closed,
                Repeat::Times(_) => !run.is_closed && time < item.end,
            })
        };
        self.runs.iter().any(moves)
    }

    pub fn sounds(&self, heard: f64, now: f64) -> Vec<&str> {
        let open = self.runs.iter().filter(|run| !run.is_closed);
        let mut started: Vec<(f64, &str)> = open.flat_map(|run| self.items(run.step).iter().filter_map(|item| Some((run.started + item.start, item.sound.as_deref()?)))).filter(|(start, _)| (heard..now).contains(start)).collect();
        started.sort_by(|one, two| one.0.total_cmp(&two.0));
        started.into_iter().map(|(_, sound)| sound).collect()
    }

    pub fn elements(&self) -> Vec<ElementId> {
        let mut ids: Vec<ElementId> = Vec::new();
        for item in self.timeline.items() {
            if !ids.contains(&item.element) {
                ids.push(item.element.clone());
            }
        }
        ids
    }

    pub fn unit_mode(&self, element: &str) -> Option<UnitMode> {
        self.timeline.items().filter(|item| item.element.as_ref() == element).find_map(|item| Some(item.units?.0))
    }

    fn starts_hidden(&self, element: &str) -> bool {
        let first = self.timeline.items().find(|item| item.element.as_ref() == element && matches!(item.category, Category::Entrance | Category::Exit));
        first.is_some_and(|item| item.category == Category::Entrance)
    }

    pub fn look(&self, element: &str, count: usize, now: f64) -> Look {
        let mut look = Look { is_hidden: self.starts_hidden(element), ..Look::default() };
        for run in &self.runs {
            for item in self.items(run.step).iter().filter(|item| item.element.as_ref() == element) {
                let time = now - run.started - item.start;
                look.add(item, (time, run.is_closed), count);
            }
        }
        look
    }
}

impl Look {
    fn add(&mut self, item: &Item, (time, is_closed): (f64, bool), count: usize) {
        let goes_on = item.repeat == Repeat::SlideEnd || (item.is_endless() && !is_closed);
        if time < 0.0 && !is_closed {
            return;
        }
        if item.category == Category::Entrance {
            (self.is_hidden, self.dimmed) = (false, None);
        }
        let is_over = !goes_on && (is_closed || time >= item.end - item.start);
        if !is_over {
            return self.play(item, time, count);
        }
        if item.category == Category::Exit || item.after == After::Hide || (item.after == After::HideNext && is_closed) {
            self.is_hidden = true;
        } else if item.plan.as_ref().is_some_and(|plan| plan.stays) && !item.is_endless() {
            self.play(item, item.end - item.start, count);
        }
        if let (After::Dim(color), true) = (item.after, is_closed) {
            self.dimmed = Some(color);
        }
    }

    fn play(&mut self, item: &Item, time: f64, count: usize) {
        if let Some(units) = item.units(time, count) {
            self.units = Some(units);
        } else if let Some(frame) = item.frame(time) {
            self.frame = frame.over(&self.frame);
        }
    }
}

impl Timeline {
    pub fn into_preview(mut self, only: impl Fn(&Item) -> bool) -> (Self, f64) {
        let (mut cursor, mut all) = (0.0, Vec::new());
        for mut step in std::mem::take(&mut self.steps) {
            step.retain(&only);
            let base = step.iter().map(|item| item.start).fold(f64::INFINITY, f64::min);
            let mut last: f64 = 0.0;
            for item in &mut step {
                let mut length = item.end - item.start;
                if item.is_endless() {
                    length += item.seconds * if item.reverses { 2.0 } else { 1.0 };
                    item.repeat = Repeat::Times(PREVIEW_ROUNDS);
                }
                item.start = cursor + item.start - base;
                item.end = item.start + length;
                last = last.max(item.end - cursor);
            }
            if !step.is_empty() {
                cursor += last + PREVIEW_GAP;
                all.append(&mut step);
            }
        }
        self.steps = vec![all];
        (self, cursor + PREVIEW_HOLD)
    }
}
