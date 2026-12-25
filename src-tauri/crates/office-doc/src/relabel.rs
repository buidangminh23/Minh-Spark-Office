use crate::atom::AtomKind;
use crate::document::Document;
use crate::floats::Float;
use crate::footnotes::note_height;
use crate::ledger::{Entry, Facts, Labels, Ledger};
use crate::node::Node;
use crate::notable::gather;
use crate::tree::{self, Position};
use crate::view::{Slot, View};
use office_paint::Fonts;
use std::sync::Arc;

const PASSES: usize = 4;

impl View {
    pub(crate) fn slot(&mut self, node: &Arc<Node>, (old, enters): (Option<Slot>, Vec<Float>), fonts: &mut Fonts) -> Slot {
        let notables = gather(node);
        let known = old.as_ref().map(|slot| slot.labels.clone()).unwrap_or_default();
        let labels = if notables.is_empty() { Labels::default() } else { known };
        let old = old.filter(|slot| labels.is_empty() && slot.labels.is_empty());
        let laid = self.lay(node, old, (&labels, &enters), fonts);
        let mut slot = Slot { node: node.clone(), measure: laid.measure(), leaves: laid.floats.clone(), laid: Some(laid), notables, labels, enters };
        self.settle_notables(&mut slot, fonts);
        slot
    }

    pub(crate) fn relay(&mut self, index: usize, labels: Labels, enters: Vec<Float>, fonts: &mut Fonts) {
        let node = self.slots[index].node.clone();
        let laid = self.lay(&node, None, (&labels, &enters), fonts);
        let notables = std::mem::take(&mut self.slots[index].notables);
        let mut slot = Slot { node, measure: laid.measure(), leaves: laid.floats.clone(), laid: Some(laid), notables, labels, enters };
        self.settle_notables(&mut slot, fonts);
        self.slots[index] = slot;
    }

    fn settle_notables(&self, slot: &mut Slot, fonts: &mut Fonts) {
        let Some(laid) = &slot.laid else { return };
        for notable in &mut slot.notables {
            notable.settle(&laid.units);
            let Some(note) = notable.foot_note() else { continue };
            notable.height = note_height(fonts, &self.sheet, &note.word("text"), self.laid_scale());
            if let Some(unit) = slot.measure.units.get_mut(notable.at.0) {
                unit.notes.push((notable.at.1, notable.height));
            }
        }
    }

    fn page_of(&self, slot: usize, (unit, line): (usize, usize)) -> usize {
        let places = &self.places[self.places_of(slot)];
        places.iter().find(|place| place.unit == unit && !place.repeated && place.lines.contains(&line)).map_or(0, |place| place.page)
    }

    pub(crate) fn ledger<'a>(&'a self, document: &'a Document) -> Ledger<'a> {
        let entries: Vec<Entry> = self.slots.iter().enumerate().flat_map(|(slot, own)| own.notables.iter().map(move |notable| Entry { slot, page: self.page_of(slot, notable.at), notable })).collect();
        let counts_words = entries.iter().filter_map(|entry| entry.notable.atom()).any(|atom| atom.kind == AtomKind::DocField && atom.word("kind") == "numwords");
        let words = if counts_words { document.counts().words } else { 0 };
        Ledger::new(entries, Facts { page: document.page(), title: &self.title, pages: self.page_count(), words, first_number: self.sheet.first_number })
    }

    fn relabel(&mut self, document: &Document, fonts: &mut Fonts) -> bool {
        if self.slots.iter().all(|slot| slot.notables.is_empty()) {
            return false;
        }
        let labels = self.ledger(document).labels(self.slots.len());
        let mut changed = false;
        for (index, labels) in labels.into_iter().enumerate().filter(|(_, labels)| !labels.is_empty()) {
            if self.slots[index].labels == labels {
                continue;
            }
            changed = true;
            let enters = self.slots[index].enters.clone();
            self.relay(index, labels, enters, fonts);
            self.flow_on(index + 1, fonts);
        }
        changed
    }

    pub(crate) fn place_and_label(&mut self, document: &Document, fonts: &mut Fonts) {
        self.place_units();
        for _ in 0..PASSES {
            if !self.relabel(document, fonts) {
                break;
            }
            self.place_units();
        }
    }

    pub fn target_at(&mut self, document: &Document, fonts: &mut Fonts, (x, y): (f32, f32)) -> Option<Position> {
        self.refresh(document, fonts);
        let (path, line) = self.list_line_at(x, y, fonts)?;
        let node = tree::node_at(document.blocks(), &path)?;
        let ledger = self.ledger(document);
        let target = ledger.list(node).get(line)?.1?;
        let entry = &ledger.entries[target];
        Some(Position::new(tree::joined(&[entry.slot], &entry.notable.path), entry.notable.offset))
    }
}
