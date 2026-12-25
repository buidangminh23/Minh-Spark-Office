use crate::document::{Document, Selection, StepKind};
use crate::fields::Fields;
use crate::inline::{Inline, Picture};
use crate::locate::Spot;
use crate::paint::Ink;
use crate::retouch::from_bitmap;
use crate::tree::Path;
use crate::units::{Layer, PieceBody};
use crate::view::View;
use office_paint::{Bitmap, Color, Fonts, Rect, Surface};
use serde_json::{json, Map, Value as Json};
use std::ops::Range;
use std::sync::Arc;

const GRIP_SIDE: f32 = 9.0;
const GRIP_REACH: f32 = 9.0;
const GRIP: Color = Color::rgb(0x2b, 0x57, 0x9a);
const GROUP_SCALE: f32 = 2.0;
const LARGEST_GROUP: f32 = 4096.0;
const LEAST_WIDTH: f32 = 16.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Grip {
    Left,
    Right,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rest {
    Start,
    Middle,
    End,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Target {
    pub across: Option<Rest>,
    pub down: Option<Rest>,
}

#[derive(Clone, Copy)]
struct Seated {
    page: usize,
    x: f64,
    y: f64,
    width: f32,
    height: f32,
}

pub struct Found {
    pub path: Path,
    pub range: Range<usize>,
    pub picture: Arc<Picture>,
}

fn rested(rest: Rest, (start, length): (f64, f64), size: f64) -> f64 {
    match rest {
        Rest::Start => start,
        Rest::Middle => start + (length - size) / 2.0,
        Rest::End => start + length - size,
    }
}

fn plain(attrs: &Fields) -> Json {
    Json::Object(attrs.iter().filter_map(|(key, _)| Some((key.to_owned(), attrs.json(key)?))).collect())
}

fn corners(area: Rect) -> [(f32, f32, Grip); 6] {
    let middle = area.y + area.height / 2.0;
    [
        (area.x, area.y, Grip::Left),
        (area.x, middle, Grip::Left),
        (area.x, area.bottom(), Grip::Left),
        (area.right(), area.y, Grip::Right),
        (area.right(), middle, Grip::Right),
        (area.right(), area.bottom(), Grip::Right),
    ]
}

fn area_in(spot: &Spot, start: usize) -> Option<Rect> {
    let text = spot.unit.text()?;
    let floats = text.floats.iter().find(|float| float.range.start == start && spot.lines.contains(&float.line)).map(|float| float.area);
    floats.or_else(|| {
        text.pieces.iter().find(|piece| piece.range.start == start).and_then(|piece| match &piece.body {
            PieceBody::Image { x, top, width, height, .. } if spot.holds(piece.y + piece.height / 2.0) => Some(Rect::new(*x, piece.y + top, *width, *height)),
            _ => None,
        })
    })
}

impl View {
    fn seat_of(&self, path: &Path, start: usize) -> Option<Seated> {
        let places = self.places_of(*path.first()?);
        places.into_iter().find_map(|index| {
            let spots = self.spots(index..index + 1);
            let spot = spots.iter().find(|spot| spot.path == *path && spot.turn.is_none() && area_in(spot, start).is_some())?;
            let area = area_in(spot, start)?;
            Some(Seated { page: self.places[index].page, x: spot.x + f64::from(area.x), y: spot.y + f64::from(area.y), width: area.width, height: area.height })
        })
    }

    fn picked_seat(&self, document: &Document) -> Option<Seated> {
        document.picked_picture()?;
        let (start, _) = document.selection().ordered();
        self.seat_of(&start.path, start.offset)
    }

    pub fn picked_area(&self, document: &Document) -> Option<Rect> {
        let seat = self.picked_seat(document)?;
        let (x, y) = self.on_screen(seat.x, seat.y);
        Some(Rect::new(x, y, seat.width, seat.height))
    }

    pub fn grip_at(&self, document: &Document, (x, y): (f32, f32)) -> Option<Grip> {
        let is_near = |(left, top, _): &(f32, f32, Grip)| (left - x).abs() <= GRIP_REACH && (top - y).abs() <= GRIP_REACH;
        corners(self.picked_area(document)?).into_iter().find(is_near).map(|corner| corner.2)
    }

    pub fn pulled(&self, area: Rect, grip: Grip, moved: f32) -> Rect {
        let moved = if grip == Grip::Left { -moved } else { moved };
        let width = (area.width + moved).clamp(LEAST_WIDTH, self.sheet.width);
        let x = if grip == Grip::Left { area.right() - width } else { area.x };
        Rect::new(x, area.y, width, area.height * width / area.width.max(1.0))
    }

    pub fn set_ghost(&mut self, ghost: Option<Rect>) {
        self.ghost = ghost;
    }

    pub(crate) fn paint_grips(&self, document: &Document, surface: &mut Surface) {
        if let Some(ghost) = self.ghost {
            surface.frame(ghost, (surface.scale() * 1.5).round().max(1.0) as i32, GRIP);
        }
        let Some(area) = self.picked_area(document).filter(|_| !self.is_plain) else { return };
        let line = (surface.scale().round() as i32).max(1);
        surface.frame(area, line, GRIP);
        for (x, y, _) in corners(area) {
            let grip = Rect::new(x - GRIP_SIDE / 2.0, y - GRIP_SIDE / 2.0, GRIP_SIDE, GRIP_SIDE);
            surface.fill(grip, Color::WHITE);
            surface.frame(grip, line, GRIP);
        }
    }

    fn fresh_seat(&mut self, document: &Document, fonts: &mut Fonts) -> Option<Seated> {
        self.look_again();
        self.refresh(document, fonts);
        let slot = *document.selection().head.path.first()?;
        self.ensure(slot..slot + 1, fonts);
        self.picked_seat(document)
    }

    pub fn lay_picture(&mut self, document: &mut Document, fonts: &mut Fonts, (changes, target): (&Map<String, Json>, Target)) {
        document.as_one(|document| {
            let before = self.fresh_seat(document, fonts);
            document.change_picture(changes);
            let (Some(now), Some(picture)) = (self.fresh_seat(document, fonts), document.picked_picture()) else { return };
            let before = before.unwrap_or(now);
            let sheet = &self.sheet;
            let left = self.page_left() + f64::from(sheet.left_of(now.page));
            let across = (left, f64::from(sheet.width - sheet.left - sheet.right));
            let down = (self.page_top(before.page) + f64::from(sheet.top), f64::from(sheet.content_bottom() - sheet.top));
            let x = target.across.map_or(before.x, |rest| rested(rest, across, f64::from(now.width)));
            let y = target.down.map_or(before.y, |rest| rested(rest, down, f64::from(now.height)));
            let shifted = |key: &str, by: f64| (picture.attrs.number(key).unwrap_or_default() + by).round();
            document.change_picture(&Map::from_iter([("offsetX".to_owned(), json!(shifted("offsetX", x - now.x))), ("offsetY".to_owned(), json!(shifted("offsetY", y - now.y)))]));
        });
    }

    pub fn grouped(&mut self, document: &Document, fonts: &mut Fonts, found: &[Found]) -> Option<(String, f32)> {
        self.refresh(document, fonts);
        let seats: Option<Vec<Seated>> = found.iter().map(|found| {
            let slot = *found.path.first()?;
            self.ensure(slot..slot + 1, fonts);
            self.seat_of(&found.path, found.range.start)
        }).collect();
        let seats = seats?;
        let edge = |pick: fn(f64, f64) -> f64, side: fn(&Seated) -> f64| seats.iter().map(side).reduce(pick);
        let (left, top) = (edge(f64::min, |seat| seat.x)?, edge(f64::min, |seat| seat.y)?);
        let (right, bottom) = (edge(f64::max, |seat| seat.x + f64::from(seat.width))?, edge(f64::max, |seat| seat.y + f64::from(seat.height))?);
        let (width, height) = ((right - left) as f32, (bottom - top) as f32);
        let scale = GROUP_SCALE.min(LARGEST_GROUP / width.max(height).max(1.0));
        let mut sheet = Bitmap::new((width * scale).ceil() as u32, (height * scale).ceil() as u32);
        let (selection, effect) = (Selection::default(), self.sheet.effect);
        let mut surface = sheet.surface(scale);
        let mut ink = Ink { fonts, surface: &mut surface, pictures: &mut self.pictures, selection: &selection, effect, cells: None, marks: &[], current: None, depth: 0 };
        for (found, seat) in found.iter().zip(&seats) {
            ink.picture(&found.picture, Rect::new((seat.x - left) as f32, (seat.y - top) as f32, seat.width, seat.height));
        }
        Some((from_bitmap(&sheet)?, width))
    }
}

impl Document {
    pub fn all_pictures(&self) -> Vec<Found> {
        let mut found = Vec::new();
        let (first, last) = (vec![0], vec![self.blocks().len().saturating_sub(1)]);
        for (path, node) in crate::tree::leaves(self.blocks(), &first, &last) {
            let Some(text) = node.inline() else { continue };
            found.extend(text.images().map(|(range, picture)| Found { path: path.clone(), range, picture: picture.clone() }));
        }
        found
    }

    pub fn pictures_in_selection(&self) -> Vec<Found> {
        let covered = self.covered_leaves();
        let holds = |found: &Found| covered.iter().any(|(path, _, range)| *path == found.path && range.start <= found.range.start && range.end >= found.range.end);
        self.all_pictures().into_iter().filter(holds).collect()
    }

    pub fn pick_picture(&mut self, found: &Found) {
        let at = |offset| crate::Position::new(found.path.clone(), offset);
        self.select(Selection { anchor: at(found.range.start), head: at(found.range.end) });
    }

    pub fn group_pictures(&mut self, found: &[Found], (source, width): (&str, f32)) {
        let Some(first) = found.first() else { return };
        let items: Vec<Json> = found.iter().map(|found| plain(&found.picture.attrs)).collect();
        let mut attrs = Fields::from([("src", json!(source)), ("width", json!(format!("{}px", width.round()))), ("groupItems", json!(items))]);
        for key in ["wrap", "align", "offsetX", "offsetY", "zIndex"] {
            if let Some(value) = first.picture.attrs.json(key) {
                attrs.set(key, &value);
            }
        }
        self.transact(StepKind::Other, |document| {
            for found in found.iter().rev() {
                document.edit_leaf(&found.path, |node| node.inline_mut().into_iter().for_each(|text| text.remove(found.range.clone())));
            }
            let image = Inline::image(Arc::new(Picture { attrs }));
            document.edit_leaf(&first.path, |node| node.inline_mut().into_iter().for_each(|text| text.insert(first.range.start, image.clone())));
            document.pick_picture(first);
        });
    }

    pub fn ungroup_picture(&mut self) -> usize {
        let Some(picture) = self.picked_picture() else { return 0 };
        let items: Vec<Fields> = picture.attrs.raw("groupItems").and_then(|items| serde_json::from_str(items).ok()).unwrap_or_default();
        let (start, end) = self.selection().ordered();
        let (path, range) = (start.path.clone(), start.offset..end.offset);
        if items.is_empty() {
            return 0;
        }
        let count = items.len();
        self.transact(StepKind::Other, |document| {
            document.edit_leaf(&path, |node| {
                let Some(text) = node.inline_mut() else { return };
                text.remove(range.clone());
                items.into_iter().rev().for_each(|attrs| text.insert(range.start, Inline::image(Arc::new(Picture { attrs }))));
            });
            document.place(path.clone(), range.start);
        });
        count
    }

    pub fn next_depth(&self, forward: bool, whole: bool) -> Option<f64> {
        let depth = |picture: &Picture| picture.attrs.number("zIndex").unwrap_or_default();
        let picture = self.picked_picture()?;
        let own = depth(&picture);
        let depths: Vec<f64> = self.all_pictures().iter().map(|found| depth(&found.picture)).collect();
        Some(match (forward, whole) {
            (true, false) => own + 1.0,
            (false, false) => own - 1.0,
            (true, true) => depths.into_iter().fold(0.0, f64::max) + 1.0,
            (false, true) => depths.into_iter().fold(0.0, f64::min) - 1.0,
        })
    }
}

pub(crate) fn depth_of(picture: &Picture, layer: Layer) -> i64 {
    if layer == Layer::Side { 0 } else { picture.attrs.number("zIndex").unwrap_or_default() as i64 }
}
