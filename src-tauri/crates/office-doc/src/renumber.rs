use crate::document::Document;
use crate::headings::{read, write, Series, Slot};
use crate::node::{Blocks, Kind, Node};
use crate::numbering::has_number;
use crate::tree::Path;
use crate::typednumber::has_typed_number;
use serde_json::Value as Json;
use std::sync::Arc;

struct Heading {
    path: Path,
    node: Arc<Node>,
    level: usize,
    label: String,
    listed: bool,
}

fn gather(blocks: &[Arc<Node>], path: &mut Path, in_item: bool, found: &mut Vec<Heading>) {
    for (index, node) in blocks.iter().enumerate() {
        path.push(index);
        if node.kind == Kind::Heading {
            found.push(Heading { path: path.clone(), node: node.clone(), level: usize::from(node.level()) - 1, label: node.word("numberLabel").unwrap_or_default(), listed: in_item && index == 0 });
        }
        gather(node.children(), path, node.kind == Kind::ListItem, found);
        path.pop();
    }
}

fn headings(blocks: &[Arc<Node>]) -> Vec<Heading> {
    let mut found = Vec::new();
    gather(blocks, &mut Path::new(), false, &mut found);
    found
}

fn lines(headings: &[Heading]) -> Vec<(usize, String)> {
    headings.iter().map(|heading| (heading.level, heading.label.clone())).collect()
}

fn pair(before: &[Heading], after: &[Heading]) -> Vec<Option<usize>> {
    let mut taken = vec![false; before.len()];
    let mut pairs: Vec<Option<usize>> = after.iter().map(|heading| {
        let found = before.iter().position(|old| Arc::ptr_eq(&old.node, &heading.node)).filter(|index| !taken[*index]);
        found.inspect(|index| taken[*index] = true)
    }).collect();
    let mut from = 0;
    for (index, heading) in after.iter().enumerate() {
        if let Some(found) = pairs[index] {
            from = found + 1;
            continue;
        }
        let Some(found) = (from..before.len()).take_while(|old| !taken[*old]).find(|old| before[*old].label == heading.label) else { continue };
        taken[found] = true;
        pairs[index] = Some(found);
        from = found + 1;
    }
    pairs
}

fn pass_restarts(before: &[Heading], slots: &mut [Slot], kept: &[usize]) {
    for index in 0..before.len() {
        let Slot::Series { index: series, restart: Some(value) } = slots[index] else { continue };
        if kept.contains(&index) {
            continue;
        }
        let level = before[index].level;
        let next = (index + 1..before.len()).find(|next| before[*next].level <= level && matches!(slots[*next], Slot::Series { index, .. } if index == series));
        if let Some(next) = next.filter(|next| before[*next].level == level && matches!(slots[*next], Slot::Series { restart: None, .. })) {
            slots[next] = Slot::Series { index: series, restart: Some(value) };
        }
    }
}

struct Decision<'a> {
    before: &'a [Heading],
    slots: &'a [Slot],
    after: &'a [Heading],
    pairs: &'a [Option<usize>],
    series: &'a [Series],
}

impl Decision<'_> {
    fn automatic(&self, level: usize, preferred: Option<usize>) -> Slot {
        let has = |index: &usize| self.series.get(*index).is_some_and(|own| own.levels.contains_key(&level));
        let found = preferred.filter(has).or_else(|| (0..self.series.len()).find(has));
        found.map_or(Slot::Plain, |index| Slot::Series { index, restart: None })
    }

    fn neighbour(&self, index: usize, decided: &[Slot]) -> Option<Slot> {
        let level = self.after[index].level;
        let above = (0..index).rev().find(|at| self.after[*at].level == level && !self.after[*at].listed);
        above.map(|at| decided[at]).or_else(|| {
            let below = (index + 1..self.after.len()).filter(|at| self.after[*at].level == level).find_map(|at| self.pairs[at]);
            below.filter(|old| self.before[*old].level == level).map(|old| self.slots[old])
        })
    }

    fn created(&self, index: usize, decided: &[Slot]) -> Slot {
        let heading = &self.after[index];
        if heading.listed || heading.node.inline().is_some_and(|inline| has_typed_number(&inline.text)) {
            return Slot::Plain;
        }
        match self.neighbour(index, decided) {
            None => self.automatic(heading.level, None),
            Some(Slot::Series { index, .. }) => self.automatic(heading.level, Some(index)),
            Some(_) => Slot::Plain,
        }
    }

    fn decide(&self, index: usize, decided: &[Slot]) -> Slot {
        let heading = &self.after[index];
        let known = self.pairs[index].map(|old| (self.before[old].level, self.slots[old]));
        match known {
            Some((level, slot)) if level == heading.level && (slot != Slot::Plain || heading.label.is_empty()) => slot,
            Some((_, Slot::Fixed)) => Slot::Fixed,
            Some((_, Slot::Series { index, .. })) => self.automatic(heading.level, Some(index)),
            _ if !heading.label.is_empty() => match self.automatic(heading.level, None) {
                slot if slot != Slot::Plain && has_number(&heading.label) => slot,
                _ => Slot::Fixed,
            },
            _ => self.created(index, decided),
        }
    }
}

fn relabelled(old: &[Arc<Node>], new: &[Arc<Node>], known: &mut Vec<Series>) -> Vec<(Path, String)> {
    let (before, after) = (headings(old), headings(new));
    let unchanged = before.len() == after.len() && before.iter().zip(&after).all(|(old, new)| Arc::ptr_eq(&old.node, &new.node));
    if unchanged || after.is_empty() {
        return Vec::new();
    }
    let (mut slots, series) = read(&lines(&before), known);
    let pairs = pair(&before, &after);
    let kept: Vec<usize> = pairs.iter().zip(&after).filter_map(|(pair, heading)| pair.filter(|old| before[*old].level == heading.level)).collect();
    pass_restarts(&before, &mut slots, &kept);
    let decision = Decision { before: &before, slots: &slots, after: &after, pairs: &pairs, series: &series };
    let mut decided = Vec::with_capacity(after.len());
    for index in 0..after.len() {
        decided.push(decision.decide(index, &decided));
    }
    let entries: Vec<_> = after.iter().zip(&decided).map(|(heading, slot)| (heading.level, heading.label.clone(), *slot)).collect();
    let labels = write(&entries, &series);
    *known = series;
    after.into_iter().zip(labels).filter(|(heading, label)| heading.label != *label).map(|(heading, label)| (heading.path, label)).collect()
}

impl Document {
    pub(crate) fn renumber(&mut self, before: &Blocks) {
        let mut known = std::mem::take(&mut self.heading_series);
        let changes = relabelled(before, &self.blocks, &mut known);
        self.heading_series = known;
        for (path, label) in changes {
            let label = if label.is_empty() { Json::Null } else { label.into() };
            self.edit_leaf(&path, |node| node.set("numberLabel", &label));
        }
        self.continue_lists(before);
    }
}
