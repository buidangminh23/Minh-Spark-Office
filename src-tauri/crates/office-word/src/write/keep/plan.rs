use super::align::aligned;
use super::canon::{canonical, comments, digest, matched, Leaf, Threads};
use crate::json::{content, kind};
use crate::read::trace::Segment;
use crate::write::outline::text_of;
use serde_json::Value;
use std::collections::BTreeSet;
use std::ops::Range;

const CONTENTS: &str = "tableOfContents";
const WINDOW: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Fate {
    Kept(usize),
    Patched(usize),
    Dropped,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Step {
    Keep(usize),
    Patch(usize, usize),
    Swap(Range<usize>, Range<usize>),
}

#[derive(Clone, Copy, Debug)]
pub struct Story<'a> {
    pub nodes: &'a [Value],
    pub threads: &'a Threads,
}

pub struct Plan<'a> {
    old: Story<'a>,
    new: Story<'a>,
    segments: &'a [Segment],
    counts: Vec<Option<usize>>,
    fates: Vec<Fate>,
    pub dirty: BTreeSet<String>,
    pub contents: bool,
}

impl Fate {
    fn at(self) -> Option<usize> {
        match self {
            Self::Kept(at) | Self::Patched(at) => Some(at),
            Self::Dropped => None,
        }
    }
}

impl Story<'_> {
    pub fn digests(&self) -> Vec<u64> {
        self.nodes.iter().map(|node| digest(node, self.threads)).collect()
    }

    fn text(&self, span: Range<usize>) -> String {
        self.nodes[span].iter().map(text_of).collect()
    }
}

fn holds(node: &Value, wanted: &str) -> bool {
    kind(node) == wanted || content(node).iter().any(|child| holds(child, wanted))
}

fn headings(nodes: &[Value], out: &mut Vec<(String, String)>) {
    for node in nodes {
        if kind(node) == "heading" {
            out.push((node["attrs"]["level"].to_string(), text_of(node)));
        }
        headings(content(node), out);
    }
}

fn similar(old: &str, new: &str) -> bool {
    let longest = old.len().max(new.len());
    let shortest = old.len().min(new.len());
    let front = old.bytes().zip(new.bytes()).take_while(|pair| pair.0 == pair.1).count();
    let back = old.bytes().rev().zip(new.bytes().rev()).take_while(|pair| pair.0 == pair.1).count();
    longest > 0 && (front + back).min(shortest) * 2 >= longest
}

impl<'a> Plan<'a> {
    pub fn of(stories: (Story<'a>, Story<'a>), segments: &'a [Segment], counts: Vec<Option<usize>>) -> Self {
        let (old, new) = stories;
        let found = aligned(&old.digests(), &new.digests());
        let fate = |segment: &Segment| {
            let first = found[segment.nodes.start];
            let whole = segment.nodes.clone().zip(0..).all(|(node, step)| found[node].is_some() && found[node] == first.map(|first| first + step));
            first.filter(|_| whole).map_or(Fate::Dropped, Fate::Kept)
        };
        let fates = segments.iter().map(fate).collect();
        let mut plan = Self { old, new, segments, counts, fates, dirty: BTreeSet::new(), contents: false };
        plan.pair();
        plan.list_contents();
        plan.settle();
        plan
    }

    fn span(&self, index: usize, at: usize) -> Range<usize> {
        at..at + self.segments[index].nodes.len()
    }

    fn fits(&self, index: usize, at: usize) -> bool {
        !self.leaves(index, at).is_empty()
    }

    fn pair(&mut self) {
        let mut from = (0, 0);
        for index in 0..=self.segments.len() {
            let known = self.fates.get(index).map_or(Some(self.new.nodes.len()), |fate| fate.at());
            let Some(at) = known else { continue };
            self.pair_gap(from.0..index, from.1..at);
            if index < self.segments.len() {
                from = (index + 1, self.span(index, at).end);
            }
        }
    }

    fn pair_gap(&mut self, segments: Range<usize>, nodes: Range<usize>) {
        let count: usize = segments.clone().map(|index| self.segments[index].nodes.len()).sum();
        let level = count == nodes.len();
        let mut cursor = nodes.start;
        for index in segments {
            let text = self.old.text(self.segments[index].nodes.clone());
            let room = (cursor + WINDOW).min(nodes.end);
            let reaches = |at: usize| self.span(index, at).end <= nodes.end;
            let alike = (cursor..room).find(|at| reaches(*at) && similar(&text, &self.new.text(self.span(index, *at))) && self.fits(index, *at));
            let found = alike.or_else(|| Some(cursor).filter(|at| level && reaches(*at) && self.fits(index, *at)));
            if let Some(at) = found {
                self.fates[index] = Fate::Patched(at);
                cursor = self.span(index, at).end;
            }
        }
    }

    fn list_contents(&mut self) {
        let (mut old, mut new) = (Vec::new(), Vec::new());
        headings(self.old.nodes, &mut old);
        headings(self.new.nodes, &mut new);
        let left = self.left_out();
        self.contents = self.new.nodes.iter().enumerate().any(|(at, node)| holds(node, CONTENTS) && (left[at] || old != new));
        for index in 0..self.segments.len() {
            let own = &self.old.nodes[self.segments[index].nodes.clone()];
            if self.contents && own.iter().any(|node| holds(node, CONTENTS)) {
                self.fates[index] = Fate::Dropped;
            }
        }
    }

    fn left_out(&self) -> Vec<bool> {
        let mut out = vec![true; self.new.nodes.len()];
        for (index, fate) in self.fates.iter().enumerate() {
            if let Fate::Kept(at) = fate {
                out[self.span(index, *at)].fill(false);
            }
        }
        out
    }

    fn collect_dirty(&mut self) {
        let left = self.left_out();
        let mut dirty = BTreeSet::new();
        self.new.nodes.iter().zip(left).filter(|entry| entry.1).for_each(|entry| comments(entry.0, &mut dirty));
        let gone = self.segments.iter().zip(&self.fates).filter(|entry| !matches!(entry.1, Fate::Kept(_)));
        gone.flat_map(|entry| &self.old.nodes[entry.0.nodes.clone()]).for_each(|node| comments(node, &mut dirty));
        self.dirty = dirty;
    }

    fn touched(&self, node: &Value) -> bool {
        let mut own = BTreeSet::new();
        comments(node, &mut own);
        !own.is_disjoint(&self.dirty) || (self.contents && holds(node, "heading"))
    }

    fn judged(&self, index: usize) -> Fate {
        let fate = self.fates[index];
        let nodes = &self.old.nodes[self.segments[index].nodes.clone()];
        match fate {
            Fate::Kept(at) if nodes.iter().any(|node| self.touched(node)) => Some(at).filter(|at| self.fits(index, *at)).map_or(Fate::Dropped, Fate::Patched),
            _ => fate,
        }
    }

    fn settle(&mut self) {
        loop {
            let before = self.fates.clone();
            self.collect_dirty();
            self.fates = (0..self.segments.len()).map(|index| self.judged(index)).collect();
            let mut broken: BTreeSet<&str> = BTreeSet::new();
            for (fate, segment) in self.fates.iter_mut().zip(self.segments) {
                if segment.lists.iter().any(|list| broken.contains(list.as_str())) {
                    *fate = Fate::Dropped;
                }
                if *fate == Fate::Dropped {
                    broken.extend(segment.lists.iter().map(String::as_str));
                }
            }
            if before == self.fates {
                return;
            }
        }
    }

    pub fn is_stale(&self, old: &Leaf<'_>, new: &Leaf<'_>) -> bool {
        self.touched(old.node) || self.touched(new.node) || canonical(old.node, self.old.threads) != canonical(new.node, self.new.threads)
    }

    pub fn leaves(&self, index: usize, at: usize) -> Vec<(Leaf<'a>, Leaf<'a>)> {
        let old = &self.old.nodes[self.segments[index].nodes.clone()];
        let new = self.new.nodes.get(self.span(index, at)).unwrap_or_default();
        self.counts[index].and_then(|count| matched(old, new, count)).unwrap_or_default()
    }

    pub fn steps(&self) -> Vec<Step> {
        let mut out = Vec::new();
        let mut from = (0, 0);
        let ends = self.fates.iter().enumerate().filter_map(|(index, fate)| Some((index, *fate, fate.at()?)));
        for (index, fate, at) in ends {
            if from != (index, at) {
                out.push(Step::Swap(from.0..index, from.1..at));
            }
            out.push(if fate == Fate::Kept(at) { Step::Keep(index) } else { Step::Patch(index, at) });
            from = (index + 1, self.span(index, at).end);
        }
        let end = (self.segments.len(), self.new.nodes.len());
        if from != end {
            out.push(Step::Swap(from.0..end.0, from.1..end.1));
        }
        out
    }
}
