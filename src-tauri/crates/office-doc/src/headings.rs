use crate::numbering::{infer, label, value_in, Counts, Levels};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Slot {
    Plain,
    Fixed,
    Series { index: usize, restart: Option<usize> },
}

#[derive(Clone, Debug, Default)]
pub struct Series {
    pub levels: Levels,
    flowing: BTreeSet<usize>,
    implied_parents: bool,
}

#[derive(Default)]
struct Counters {
    counts: Counts,
    implied: BTreeSet<usize>,
    last: BTreeMap<usize, usize>,
}

struct Fit {
    index: usize,
    value: usize,
}

struct Reading {
    series: Vec<Series>,
    counters: Vec<Counters>,
    settled: BTreeSet<(usize, usize)>,
    current: usize,
}

fn with_parents(counts: Option<&Counts>, level: usize) -> Counts {
    (0..level).map(|at| (at, counts.and_then(|counts| counts.get(&at)).copied().unwrap_or(1))).collect()
}

impl Counters {
    fn next(&self, own: &Series, level: usize) -> usize {
        let counted = self.counts.get(&level).filter(|_| !self.implied.contains(&level) || own.implied_parents);
        let flowing = self.last.get(&level).filter(|_| own.flowing.contains(&level));
        counted.or(flowing).copied().unwrap_or(0) + 1
    }

    fn count(&mut self, level: usize, value: usize) {
        for at in 0..level {
            if self.counts.contains_key(&at) {
                continue;
            }
            self.counts.insert(at, 1);
            self.implied.insert(at);
        }
        self.counts.insert(level, value);
        self.last.insert(level, value);
        self.implied.remove(&level);
        self.counts.retain(|at, _| *at <= level);
        self.implied.retain(|at| *at <= level);
    }
}

impl Reading {
    fn order(&self, count: usize) -> Vec<usize> {
        std::iter::once(self.current).chain((0..count).filter(|index| *index != self.current)).collect()
    }

    fn fit(&self, text: &str, level: usize) -> Option<Fit> {
        let mut found = None;
        for index in self.order(self.series.len()) {
            let Some(own) = self.series.get(index).filter(|own| own.levels.contains_key(&level)) else { continue };
            let counts = with_parents(Some(&self.counters[index].counts), level);
            let Some(value) = value_in(text, level, &own.levels, &counts) else { continue };
            let next = self.counters[index].next(own, level);
            if value == next {
                return Some(Fit { index, value });
            }
            found.get_or_insert(Fit { index, value });
        }
        found
    }

    fn learn(&mut self, text: &str, level: usize) -> bool {
        for index in self.order(self.series.len() + 1) {
            let own = self.series.get(index);
            if own.is_some_and(|own| own.levels.contains_key(&level)) {
                continue;
            }
            let counts = with_parents(self.counters.get(index).map(|counters| &counters.counts), level);
            let mut levels = own.map(|own| own.levels.clone()).unwrap_or_default();
            let Some(learned) = infer(text, level, &levels, &counts) else { continue };
            levels.insert(level, learned);
            if value_in(text, level, &levels, &counts).is_none() {
                continue;
            }
            if let Some(own) = self.series.get_mut(index) {
                own.levels = levels;
            } else {
                self.series.push(Series { levels, flowing: BTreeSet::new(), implied_parents: true });
                self.counters.push(Counters::default());
            }
            return true;
        }
        false
    }

    fn settle(&mut self, fit: &Fit, level: usize) {
        let (own, counted) = (&mut self.series[fit.index], &self.counters[fit.index]);
        let implied = counted.implied.contains(&level);
        let previous = if counted.counts.contains_key(&level) && !implied { None } else { counted.last.get(&level).copied() };
        let key = (fit.index, level);
        if previous.is_some_and(|previous| fit.value == 1 || fit.value == previous + 1) && !self.settled.contains(&key) {
            if fit.value == 1 {
                own.flowing.remove(&level);
            } else if !implied {
                own.flowing.insert(level);
            }
            self.settled.insert(key);
        }
        if implied && (fit.value == 1 || fit.value == 2) {
            own.implied_parents = fit.value == 2;
        }
    }

    fn read(&mut self, text: &str, level: usize) -> Slot {
        if text.is_empty() {
            return Slot::Plain;
        }
        let known = self.fit(text, level);
        let found = known.or_else(|| self.learn(text, level).then(|| self.fit(text, level)).flatten());
        let Some(fit) = found else { return Slot::Fixed };
        self.settle(&fit, level);
        let next = self.counters[fit.index].next(&self.series[fit.index], level);
        self.counters[fit.index].count(level, fit.value);
        self.current = fit.index;
        Slot::Series { index: fit.index, restart: (fit.value != next).then_some(fit.value) }
    }
}

pub fn read(lines: &[(usize, String)], known: &[Series]) -> (Vec<Slot>, Vec<Series>) {
    let counters = known.iter().map(|_| Counters::default()).collect();
    let mut reading = Reading { series: known.to_vec(), counters, settled: BTreeSet::new(), current: 0 };
    let slots = lines.iter().map(|(level, text)| reading.read(text, *level)).collect();
    (slots, reading.series)
}

pub fn write(lines: &[(usize, String, Slot)], series: &[Series]) -> Vec<String> {
    let mut counters: Vec<Counters> = series.iter().map(|_| Counters::default()).collect();
    let mut one = |(level, text, slot): &(usize, String, Slot)| match slot {
        Slot::Plain => String::new(),
        Slot::Fixed => text.clone(),
        Slot::Series { index, restart } => {
            let Some(own) = series.get(*index).filter(|own| own.levels.contains_key(level)) else { return String::new() };
            let counted = &mut counters[*index];
            let value = restart.unwrap_or_else(|| counted.next(own, *level));
            counted.count(*level, value);
            label(&own.levels, *level, &counted.counts).trim().to_owned()
        }
    };
    lines.iter().map(&mut one).collect()
}
