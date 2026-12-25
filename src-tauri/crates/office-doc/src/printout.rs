use crate::document::{Document, Selection};
use crate::ledger::MergeLook;
use crate::marks::MarkKind;
use crate::paint::Painter;
use crate::tree::{self, Position};
use crate::view::{View, PAGE_GAP};
use office_paint::{Fonts, Rect, Surface};
use std::collections::BTreeMap;

pub struct Printout<'a> {
    document: &'a Document,
    view: View,
    links: BTreeMap<usize, Vec<(Rect, String)>>,
}

impl<'a> Printout<'a> {
    pub fn new(document: &'a Document, fonts: &mut Fonts, title: &str, scale: f32) -> Self {
        let mut view = View::unlaid(document, title);
        view.is_plain = true;
        view.merge.look = MergeLook::Bare;
        view.set_device_scale(scale);
        view.refresh(document, fonts);
        view.resize(view.sheet.width, view.sheet.height);
        let mut printout = Self { document, view, links: BTreeMap::new() };
        printout.find_links(fonts);
        printout
    }

    pub fn size(&self) -> (f32, f32) {
        (self.view.sheet.width, self.view.sheet.height)
    }

    pub fn pages(&self) -> usize {
        self.view.page_count()
    }

    fn turn_to(&mut self, page: usize) {
        self.view.set_scroll(self.view.page_left(page), self.view.page_top(page));
    }

    pub fn paint(&mut self, fonts: &mut Fonts, surface: &mut Surface, page: usize) {
        self.turn_to(page);
        self.view.paint(&mut Painter { document: self.document, fonts, surface, caret: false });
        for (area, address) in self.links.get(&page).into_iter().flatten() {
            surface.link(*area, address);
        }
    }

    fn linked(&self) -> Vec<(Selection, String)> {
        let blocks = self.document.blocks();
        let (Some(first), Some(last)) = (tree::edge_of(blocks, true), tree::edge_of(blocks, false)) else { return Vec::new() };
        let mut found: Vec<(Selection, String)> = Vec::new();
        for (path, node) in tree::leaves(blocks, &first, &last) {
            for (range, run) in node.inline().into_iter().flat_map(|inline| inline.ranges()) {
                let Some(address) = run.marks.attr(MarkKind::Link, "href") else { continue };
                let place = |offset| Position::new(path.clone(), offset);
                found.push((Selection { anchor: place(range.start), head: place(range.end) }, address));
            }
        }
        found
    }

    fn find_links(&mut self, fonts: &mut Fonts) {
        self.turn_to(0);
        let step = self.view.sheet.height + PAGE_GAP;
        for (range, address) in self.linked() {
            for area in self.view.selected_rects(self.document, fonts, &range) {
                let page = (area.y / step).max(0.0) as usize;
                self.links.entry(page).or_default().push((Rect { y: area.y - page as f32 * step, ..area }, address.clone()));
            }
        }
    }
}
