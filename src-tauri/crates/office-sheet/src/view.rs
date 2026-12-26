use crate::address::Area;
use crate::axis::Offsets;
use crate::book::{Line, Sheet, SheetId, Style};
use crate::cell::{Cell, StyleRef};
use crate::document::Document;
use crate::error::SheetError;
use crate::formula::Axis;
use crate::look::Look;
use office_paint::{Fonts, Rect, TextBlock};
use std::collections::HashMap;
use std::sync::Arc;

pub const HEADER_HEIGHT: f32 = 22.0;
pub const HEADER_WIDTH: f32 = 46.0;
const EDGE_REACH: f32 = 4.0;
const HANDLE_REACH: f32 = 5.0;
const SMALLEST_ZOOM: f32 = 0.25;
const LARGEST_ZOOM: f32 = 4.0;
const MOST_CACHED_TEXTS: usize = 4000;
const MOST_CACHED_LOOKS: usize = 2000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hit {
    Corner,
    Column(u32),
    Row(u32),
    ColumnEdge(u32),
    RowEdge(u32),
    Cell(u32, u32),
    FillHandle,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Picked {
    pub area: Area,
    pub active: (u32, u32),
}

impl Default for Picked {
    fn default() -> Self {
        Self { area: Area::cell(0, 0), active: (0, 0) }
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) struct TextKey {
    pub text: Arc<str>,
    pub style: usize,
    pub width: u32,
    pub scale: u32,
    pub tint: u8,
}

#[derive(Default)]
pub(crate) struct Cache {
    looks: HashMap<LookKey, Arc<Look>>,
    texts: HashMap<TextKey, (Arc<TextBlock>, Option<Arc<Look>>)>,
}

type StyleRefKey = [Option<Arc<str>>; 3];
type LookKey = (SheetId, StyleRefKey);

impl Cache {
    pub fn text(&mut self, key: TextKey, look: Arc<Look>, build: impl FnOnce() -> TextBlock) -> Arc<TextBlock> {
        self.entry(key, Some(look), build)
    }

    pub fn plain_text(&mut self, key: TextKey, build: impl FnOnce() -> TextBlock) -> Arc<TextBlock> {
        self.entry(key, None, build)
    }

    fn entry(&mut self, key: TextKey, look: Option<Arc<Look>>, build: impl FnOnce() -> TextBlock) -> Arc<TextBlock> {
        if self.texts.len() >= MOST_CACHED_TEXTS && !self.texts.contains_key(&key) {
            self.texts.clear();
        }
        self.texts.entry(key).or_insert_with(|| (Arc::new(build()), look)).0.clone()
    }
}

pub struct View {
    pub sheet: SheetId,
    pub picked: Picked,
    pub outlined: Option<(SheetId, Area)>,
    pub filling: Option<Area>,
    pub(crate) rows: Offsets,
    pub(crate) columns: Offsets,
    pub(crate) frozen: (u32, u32),
    pub(crate) scroll: (f64, f64),
    pub(crate) size: (f32, f32),
    pub(crate) zoom: f32,
    pub(crate) cache: Cache,
}

impl View {
    pub fn new(document: &Document, sheet: SheetId) -> Result<Self, SheetError> {
        let mut view = Self {
            sheet,
            picked: Picked::default(),
            outlined: None,
            filling: None,
            rows: Offsets::default(),
            columns: Offsets::default(),
            frozen: (0, 0),
            scroll: (0.0, 0.0),
            size: (0.0, 0.0),
            zoom: 1.0,
            cache: Cache::default(),
        };
        view.refresh(document)?;
        view.pick(document, 0, 0);
        Ok(view)
    }

    pub fn refresh(&mut self, document: &Document) -> Result<(), SheetError> {
        let sheet = document.sheet(&self.sheet)?;
        self.rows = Offsets::of(sheet, Axis::Rows);
        self.columns = Offsets::of(sheet, Axis::Columns);
        let (rows, columns) = sheet.frozen();
        self.frozen = (rows.min(self.rows.count() - 1), columns.min(self.columns.count() - 1));
        let (row, column) = (self.rows.count() - 1, self.columns.count() - 1);
        self.picked.active = (self.picked.active.0.min(row), self.picked.active.1.min(column));
        self.picked.area = Area { top: self.picked.area.top.min(row), left: self.picked.area.left.min(column), bottom: self.picked.area.bottom.min(row), right: self.picked.area.right.min(column) };
        self.scroll_to(self.scroll.0, self.scroll.1);
        Ok(())
    }

    pub fn show(&mut self, document: &Document, sheet: SheetId) -> Result<(), SheetError> {
        self.sheet = sheet;
        self.picked = Picked::default();
        self.filling = None;
        self.scroll = (0.0, 0.0);
        self.refresh(document)?;
        self.pick(document, 0, 0);
        Ok(())
    }

    pub fn resize(&mut self, width: f32, height: f32) {
        self.size = (width, height);
        self.scroll_to(self.scroll.0, self.scroll.1);
    }

    pub fn zoom(&self) -> f32 {
        self.zoom
    }

    pub fn set_zoom(&mut self, zoom: f32) {
        self.zoom = zoom.clamp(SMALLEST_ZOOM, LARGEST_ZOOM);
        self.scroll_to(self.scroll.0, self.scroll.1);
    }

    pub(crate) fn body(&self) -> (f32, f32) {
        (self.size.0 / self.zoom, self.size.1 / self.zoom)
    }

    pub(crate) fn frozen_size(&self) -> (f64, f64) {
        (self.columns.start(self.frozen.1), self.rows.start(self.frozen.0))
    }

    fn page(&self) -> (f64, f64) {
        let (width, height) = self.body();
        let (left, top) = self.frozen_size();
        ((f64::from(width - HEADER_WIDTH) - left).max(1.0), (f64::from(height - HEADER_HEIGHT) - top).max(1.0))
    }

    pub fn extent(&self) -> (f64, f64) {
        let (left, top) = self.frozen_size();
        let (width, height) = self.page();
        let zoom = f64::from(self.zoom);
        (((self.columns.total() - left).max(width)) * zoom, ((self.rows.total() - top).max(height)) * zoom)
    }

    pub fn visible(&self) -> (f64, f64) {
        let (width, height) = self.page();
        (width * f64::from(self.zoom), height * f64::from(self.zoom))
    }

    pub fn scrolled(&self) -> (f64, f64) {
        (self.scroll.0 * f64::from(self.zoom), self.scroll.1 * f64::from(self.zoom))
    }

    pub fn scroll_by(&mut self, x: f64, y: f64) {
        let zoom = f64::from(self.zoom);
        self.scroll_to(self.scroll.0 + x / zoom, self.scroll.1 + y / zoom);
    }

    pub fn set_scroll(&mut self, x: f64, y: f64) {
        let zoom = f64::from(self.zoom);
        self.scroll_to(x / zoom, y / zoom);
    }

    fn scroll_to(&mut self, x: f64, y: f64) {
        let (left, top) = self.frozen_size();
        let (width, height) = self.page();
        self.scroll = (x.clamp(0.0, (self.columns.total() - left - width).max(0.0)), y.clamp(0.0, (self.rows.total() - top - height).max(0.0)));
    }

    pub fn reveal(&mut self, row: u32, column: u32) {
        let (left, top) = self.frozen_size();
        let (width, height) = self.page();
        let nearest = |scroll: f64, start: f64, end: f64, page: f64| if start < scroll || end - start > page { start } else if end > scroll + page { end - page } else { scroll };
        let x = if column < self.frozen.1 { self.scroll.0 } else { nearest(self.scroll.0, self.columns.start(column) - left, self.columns.end(column) - left, width) };
        let y = if row < self.frozen.0 { self.scroll.1 } else { nearest(self.scroll.1, self.rows.start(row) - top, self.rows.end(row) - top, height) };
        self.scroll_to(x, y);
    }

    pub(crate) fn column_x(&self, column: u32) -> f32 {
        let start = self.columns.start(column);
        HEADER_WIDTH + if column < self.frozen.1 { start } else { start - self.scroll.0 } as f32
    }

    pub(crate) fn row_y(&self, row: u32) -> f32 {
        let start = self.rows.start(row);
        HEADER_HEIGHT + if row < self.frozen.0 { start } else { start - self.scroll.1 } as f32
    }

    pub(crate) fn area_rect(&self, area: Area) -> Rect {
        let (x, y) = (self.column_x(area.left), self.row_y(area.top));
        Rect::new(x, y, self.column_x(area.right) + self.columns.size(area.right) as f32 - x, self.row_y(area.bottom) + self.rows.size(area.bottom) as f32 - y)
    }

    pub fn rect_of(&self, area: Area) -> Rect {
        let rect = self.area_rect(area);
        Rect::new(rect.x * self.zoom, rect.y * self.zoom, rect.width * self.zoom, rect.height * self.zoom)
    }

    pub fn is_shown(&self, area: Area) -> bool {
        let rect = self.area_rect(area);
        let (left, top) = self.frozen_size();
        let (width, height) = self.body();
        let free = Rect::new(
            HEADER_WIDTH + if area.right < self.frozen.1 { 0.0 } else { left as f32 },
            HEADER_HEIGHT + if area.bottom < self.frozen.0 { 0.0 } else { top as f32 },
            width,
            height,
        );
        rect.right() > free.x && rect.bottom() > free.y && rect.x < width && rect.y < height
    }

    fn column_at(&self, x: f32) -> u32 {
        let x = f64::from(x - HEADER_WIDTH).max(0.0);
        self.columns.at(if x < self.frozen_size().0 { x } else { x + self.scroll.0 })
    }

    fn row_at(&self, y: f32) -> u32 {
        let y = f64::from(y - HEADER_HEIGHT).max(0.0);
        self.rows.at(if y < self.frozen_size().1 { y } else { y + self.scroll.1 })
    }

    pub fn cell_at(&self, x: f32, y: f32) -> (u32, u32) {
        (self.row_at(y / self.zoom), self.column_at(x / self.zoom))
    }

    pub fn hit(&self, x: f32, y: f32) -> Hit {
        let handle = self.rect_of(self.picked.area);
        if (x - handle.right()).abs() < HANDLE_REACH && (y - handle.bottom()).abs() < HANDLE_REACH && self.is_shown(self.picked.area) {
            return Hit::FillHandle;
        }
        let (x, y) = (x / self.zoom, y / self.zoom);
        match (x < HEADER_WIDTH, y < HEADER_HEIGHT) {
            (true, true) => Hit::Corner,
            (false, true) => {
                let column = self.column_at(x);
                let start = self.column_x(column);
                if start + self.columns.size(column) as f32 - x < EDGE_REACH {
                    Hit::ColumnEdge(column)
                } else if x - start < EDGE_REACH && column > 0 {
                    Hit::ColumnEdge(column - 1)
                } else {
                    Hit::Column(column)
                }
            }
            (true, false) => {
                let row = self.row_at(y);
                let start = self.row_y(row);
                if start + self.rows.size(row) as f32 - y < EDGE_REACH {
                    Hit::RowEdge(row)
                } else if y - start < EDGE_REACH && row > 0 {
                    Hit::RowEdge(row - 1)
                } else {
                    Hit::Row(row)
                }
            }
            (false, false) => Hit::Cell(self.row_at(y), self.column_at(x)),
        }
    }

    pub fn line_size(&self, axis: Axis, index: u32) -> f64 {
        if axis == Axis::Rows { self.rows.size(index) } else { self.columns.size(index) }
    }

    pub(crate) fn look(&mut self, document: &Document, row: u32, column: u32) -> Arc<Look> {
        let Ok(sheet) = document.sheet(&self.sheet) else { return Arc::new(Look::of(&Style::new())) };
        let cell = sheet.cell(row, column).map(|cell| &cell.style);
        let layers = layers(sheet, row, column);
        if let Some(StyleRef::Inline(style)) = cell {
            return Arc::new(Look::of(&composed(document, &self.sheet, &layers, Some(style))));
        }
        let key = (self.sheet.clone(), layers);
        if self.cache.looks.len() >= MOST_CACHED_LOOKS && !self.cache.looks.contains_key(&key) {
            self.cache.looks.clear();
        }
        self.cache.looks.entry(key).or_insert_with_key(|(sheet, layers)| Arc::new(Look::of(&composed(document, sheet, layers, None)))).clone()
    }

    pub fn text_width(&mut self, document: &Document, fonts: &mut Fonts, row: u32, column: u32) -> f32 {
        let look = self.look(document, row, column);
        let text = document.shown_at(&self.sheet, row, column).text;
        if text.is_empty() {
            return 0.0;
        }
        fonts.layout(&text, &look.text, &[], office_paint::TextOptions::default(), 1.0).width() + look.padding.left + look.padding.right
    }

    pub fn needed_height(&mut self, document: &Document, fonts: &mut Fonts, row: u32) -> Result<Option<f64>, SheetError> {
        const GAP: f32 = 4.0;
        let cells: Vec<(u32, Cell)> = document.existing(&self.sheet, Area::new(row, 0, row, self.columns.count() - 1))?.into_iter().map(|(_, column, cell)| (column, cell)).collect();
        let plain = Look::of(&document.book.base_style(&self.sheet)).text.size.max(crate::paint::PLAIN_TEXT_SIZE);
        let mut tallest: Option<f64> = None;
        for (column, cell) in cells {
            if document.sheet(&self.sheet)?.merge_at(row, column).is_some() {
                continue;
            }
            let look = self.look(document, row, column);
            let text = document.shown_at(&self.sheet, row, column).text;
            let wrapped = look.overflow == crate::look::Overflow::Wrap || text.contains('\n');
            if cell.value.is_empty() || !(wrapped || look.text.size > plain) {
                continue;
            }
            let room = (self.columns.size(column) as f32 - look.padding.left - look.padding.right).max(1.0);
            let options = office_paint::TextOptions { width: wrapped.then_some(room), ..office_paint::TextOptions::default() };
            let height = fonts.layout(&text, &look.text, &[], options, 1.0).height() + look.padding.top + look.padding.bottom + GAP;
            tallest = Some(tallest.unwrap_or(0.0).max(f64::from(height.ceil())));
        }
        Ok(tallest)
    }
}

fn layers(sheet: &Sheet, row: u32, column: u32) -> StyleRefKey {
    let line = |line: Option<&Line>| line.and_then(|line| line.rest.get("s")).and_then(|style| style.as_str()).map(Arc::from);
    [line(sheet.columns.get(&column)), line(sheet.rows.get(&row)), named(sheet.cell(row, column).map(|cell| &cell.style))]
}

fn named(style: Option<&StyleRef>) -> Option<Arc<str>> {
    match style {
        Some(StyleRef::Named(id)) => Some(id.clone()),
        _ => None,
    }
}

fn composed(document: &Document, sheet: &str, layers: &StyleRefKey, inline: Option<&Style>) -> Style {
    let mut style = document.book.base_style(sheet);
    for layer in layers.iter().flatten().filter_map(|id| document.book.styles.get(id)).map(AsRef::as_ref).chain(inline) {
        style.extend(layer.iter().filter(|(_, value)| !value.is_null()).map(|(key, value)| (key.clone(), value.clone())));
    }
    style
}

impl Document {
    pub fn shown_style(&self, sheet: &str, row: u32, column: u32) -> Style {
        let Ok(page) = self.sheet(sheet) else { return Style::new() };
        let inline = match page.cell(row, column).map(|cell| &cell.style) {
            Some(StyleRef::Inline(style)) => Some(&**style),
            _ => None,
        };
        composed(self, sheet, &layers(page, row, column), inline)
    }
}
