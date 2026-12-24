use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId, Frame, DEFAULT_STACK};
use crate::error::SlideError;
use crate::ids::fresh;
use crate::slide::Slide;
use std::collections::HashMap;
use std::sync::Arc;

const MARGIN: f64 = 5.0;
const WHOLE: f64 = 100.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Align {
    Left,
    Center,
    Right,
    Top,
    Middle,
    Bottom,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Spread {
    Horizontal,
    Vertical,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Order {
    Front,
    Back,
    Forward,
    Backward,
}

pub type Shifts = HashMap<ElementId, (f64, f64)>;

struct Unit {
    members: Vec<Arc<Element>>,
    frame: Frame,
}

pub fn tenth(value: f64) -> f64 {
    (value * 10.0 + 0.5).floor() / 10.0
}

pub fn clamped_shift(start: f64, size: f64, delta: f64) -> f64 {
    let slack = WHOLE - size - start;
    delta.min((-start).max(slack).max(0.0)).max((-start).min(slack).min(0.0))
}

type Members = Vec<Arc<Element>>;

fn units(slide: &Slide, ids: &[ElementId]) -> Vec<Unit> {
    let wanted = slide.with_groups(ids);
    let mut single: Vec<Members> = Vec::new();
    let mut grouped: Vec<(String, Members)> = Vec::new();
    for element in slide.elements.iter().filter(|element| wanted.contains(&element.id)) {
        let Some(group) = element.group() else {
            single.push(vec![element.clone()]);
            continue;
        };
        match grouped.iter_mut().find(|(id, _)| *id == group) {
            Some((_, members)) => members.push(element.clone()),
            None => grouped.push((group, vec![element.clone()])),
        }
    }
    let members = single.into_iter().chain(grouped.into_iter().map(|(_, members)| members));
    members.filter_map(|members| Some(Unit { frame: Frame::around(members.iter().map(|element| element.frame()))?, members })).collect()
}

fn shift(shifts: &mut Shifts, unit: &Unit, across: f64, down: f64) {
    shifts.extend(unit.members.iter().filter(|member| !member.is_locked()).map(|member| (member.id.clone(), (across, down))));
}

fn aligned(units: &[Unit], align: Align) -> Shifts {
    let mut shifts = Shifts::new();
    let whole = Frame { x: MARGIN, y: MARGIN, width: WHOLE - MARGIN * 2.0, height: WHOLE - MARGIN * 2.0 };
    let around = Frame::around(units.iter().map(|unit| unit.frame)).filter(|_| units.len() > 1);
    let frame = around.unwrap_or(whole);
    for unit in units {
        let own = unit.frame;
        let (across, down) = match align {
            Align::Left => (frame.x - own.x, 0.0),
            Align::Center => (frame.x + frame.width / 2.0 - own.x - own.width / 2.0, 0.0),
            Align::Right => (frame.right() - own.right(), 0.0),
            Align::Top => (0.0, frame.y - own.y),
            Align::Middle => (0.0, frame.y + frame.height / 2.0 - own.y - own.height / 2.0),
            Align::Bottom => (0.0, frame.bottom() - own.bottom()),
        };
        shift(&mut shifts, unit, across, down);
    }
    shifts
}

fn distributed(mut units: Vec<Unit>, spread: Spread) -> Shifts {
    let ends = |frame: &Frame| if spread == Spread::Horizontal { (frame.x, frame.width) } else { (frame.y, frame.height) };
    units.sort_by(|one, two| ends(&one.frame).0.total_cmp(&ends(&two.frame).0));
    let over_slide = units.len() < 3;
    let last = units.iter().map(|unit| ends(&unit.frame)).map(|(start, size)| start + size).fold(f64::MIN, f64::max);
    let (from, to) = if over_slide { (0.0, WHOLE) } else { (ends(&units[0].frame).0, last) };
    let total: f64 = units.iter().map(|unit| ends(&unit.frame).1).sum();
    let gap = (to - from - total) / if over_slide { units.len() + 1 } else { units.len() - 1 } as f64;
    let mut place = if over_slide { from + gap } else { from };
    let mut shifts = Shifts::new();
    for unit in &units {
        let (start, size) = ends(&unit.frame);
        let delta = place - start;
        let (across, down) = if spread == Spread::Horizontal { (delta, 0.0) } else { (0.0, delta) };
        shift(&mut shifts, unit, across, down);
        place += size + gap;
    }
    shifts
}

fn reordered(slide: &Slide, ids: &[ElementId], order: Order) -> Vec<ElementId> {
    let mut ranked: Vec<&Arc<Element>> = slide.elements.iter().collect();
    ranked.sort_by(|one, two| one.stack().total_cmp(&two.stack()));
    let mut ranked: Vec<ElementId> = ranked.into_iter().map(|element| element.id.clone()).collect();
    let chosen = |id: &ElementId| ids.contains(id);
    match order {
        Order::Front => ranked.sort_by_key(chosen),
        Order::Back => ranked.sort_by_key(|id| !chosen(id)),
        Order::Forward => {
            for index in (0..ranked.len().saturating_sub(1)).rev() {
                if chosen(&ranked[index]) && !chosen(&ranked[index + 1]) {
                    ranked.swap(index, index + 1);
                }
            }
        }
        Order::Backward => {
            for index in 1..ranked.len() {
                if chosen(&ranked[index]) && !chosen(&ranked[index - 1]) {
                    ranked.swap(index, index - 1);
                }
            }
        }
    }
    ranked
}

impl Document {
    pub(crate) fn shift(&mut self, grouping: Grouping, slide: usize, shifts: &Shifts) -> Result<(), SlideError> {
        let moved = self.slide(slide)?.elements.iter().filter(|element| shifts.contains_key(&element.id));
        let ids: Vec<ElementId> = moved.map(|element| element.id.clone()).collect();
        self.edit(grouping, slide, &ids, |element, fields| {
            let Some((across, down)) = shifts.get(&element.id) else { return Ok(()) };
            let frame = element.frame();
            fields.set_number("x", tenth(frame.x + across))?;
            fields.set_number("y", tenth(frame.y + down))
        })
    }

    pub fn align(&mut self, slide: usize, ids: &[ElementId], align: Align) -> Result<(), SlideError> {
        let shifts = aligned(&units(self.slide(slide)?, ids), align);
        self.shift(Grouping::Alone, slide, &shifts)
    }

    pub fn distribute(&mut self, slide: usize, ids: &[ElementId], spread: Spread) -> Result<(), SlideError> {
        let units = units(self.slide(slide)?, ids);
        if units.is_empty() {
            return Ok(());
        }
        self.shift(Grouping::Alone, slide, &distributed(units, spread))
    }

    pub fn reorder(&mut self, slide: usize, ids: &[ElementId], order: Order) -> Result<(), SlideError> {
        let ranked = reordered(self.slide(slide)?, ids, order);
        if !ranked.iter().any(|id| ids.contains(id)) {
            return Ok(());
        }
        self.edit(Grouping::Alone, slide, &ranked, |element, fields| match ranked.iter().position(|id| *id == element.id) {
            Some(rank) => fields.set_number("zIndex", DEFAULT_STACK + rank as f64),
            None => Ok(()),
        })
    }

    pub fn group(&mut self, slide: usize, ids: &[ElementId]) -> Result<(), SlideError> {
        let members = self.slide(slide)?.with_groups(ids);
        if members.len() < 2 {
            return Ok(());
        }
        let group = fresh("grp");
        self.edit(Grouping::Alone, slide, &members, |_, fields| fields.set("groupId", &group))
    }

    pub fn ungroup(&mut self, slide: usize, ids: &[ElementId]) -> Result<(), SlideError> {
        let members = self.slide(slide)?.with_groups(ids);
        self.edit(Grouping::Alone, slide, &members, |_, fields| {
            fields.remove("groupId");
            Ok(())
        })
    }
}
