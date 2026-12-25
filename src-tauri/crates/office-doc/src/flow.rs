use crate::breaks::BreakKind;
use crate::floats::Float;
use crate::format::TextAlign;
use crate::ledger::Labels;
use crate::look::{Surroundings, INK};
use crate::markers::{Bullet, ListPlace};
use crate::node::{Kind, Node};
use crate::pictures::Pictures;
use crate::sheet::Sheet;
use crate::tableflow::KeptCells;
use crate::tree::Path;
use crate::units::{Band, Laid, Margin, Marker, MarkerShape, Unit, UnitBody};
use crate::view::Slot;
use office_paint::{Color, Fonts, Shape, TextOptions, TextStyle};

const LIST_INDENT: f32 = 24.0;
const LIST_AFTER: f32 = 8.0;
const TASK_INDENT: f32 = 24.0;
const TASK_GAP: f32 = 21.0;
const TASK_AFTER: f32 = 6.0;
const QUOTE_MARGIN: f32 = 16.0;
const QUOTE_PAD: (f32, f32) = (16.0, 6.0);
pub const QUOTE_BAR: f32 = 3.0;
const RULE_MARGIN: f32 = 24.0;
const RULE_HEIGHT: f32 = 1.0;

pub struct Tools<'a> {
    pub sheet: &'a Sheet,
    pub fonts: &'a mut Fonts,
    pub pictures: &'a mut Pictures,
    pub labels: &'a Labels,
    pub scale: f32,
}

impl Tools<'_> {
    pub fn again(&mut self) -> Tools<'_> {
        Tools { sheet: self.sheet, fonts: self.fonts, pictures: self.pictures, labels: self.labels, scale: self.scale }
    }
}

#[derive(Clone, Debug)]
pub struct Room {
    pub x: f32,
    pub width: f32,
    pub around: Surroundings,
}

impl Room {
    pub fn page(width: f32) -> Self {
        Self { x: 0.0, width, around: Surroundings { quoted: false, compact: false, bold: false, color: None, align: None } }
    }

    pub fn cell(x: f32, width: f32, header: bool, color: Option<Color>, align: Option<TextAlign>) -> Self {
        Self { x, width, around: Surroundings { quoted: false, compact: true, bold: header, color, align } }
    }

    fn inset(&self, left: f32, right: f32) -> Self {
        Self { x: self.x + left, width: (self.width - left - right).max(1.0), around: self.around.clone() }
    }
}

struct OpenQuote {
    x: f32,
    width: f32,
    outside: f32,
    started: bool,
}

pub struct Flow<'a> {
    pub tools: Tools<'a>,
    pub units: Vec<Unit>,
    pub path: Path,
    pub loose: f32,
    pub fixed: f32,
    pub y: f32,
    pub floats: Vec<Float>,
    pub seat: (f32, f32, f32),
    lead: Option<f32>,
    lead_gap: f32,
    quotes: Vec<OpenQuote>,
    lists: Vec<ListPlace>,
    marker: Option<Marker>,
    pub prefix: Option<String>,
    pub kept: KeptCells,
    pub around: Vec<Shape>,
}

impl<'a> Flow<'a> {
    pub fn new(tools: Tools<'a>, path: Path) -> Self {
        Self { tools, units: Vec::new(), path, loose: 0.0, fixed: 0.0, y: 0.0, floats: Vec::new(), seat: (0.0, 0.0, 0.0), lead: None, lead_gap: 0.0, quotes: Vec::new(), lists: Vec::new(), marker: None, prefix: None, kept: KeptCells::default(), around: Vec::new() }
    }

    pub fn reuse(&mut self, old: Option<Slot>) {
        self.kept = old.map(KeptCells::from).unwrap_or_default();
    }

    pub fn finish(self) -> Laid {
        let lead = self.lead.unwrap_or(0.0);
        let end = self.y + self.fixed;
        let floats = self.floats.iter().map(|float| Float { until: float.until - end, ..*float }).filter(|float| float.until > 0.0).collect();
        Laid { lead: Margin { loose: lead, fixed: self.lead_gap - lead }, trail: Margin { loose: self.loose, fixed: self.fixed }, units: self.units, floats }
    }

    pub fn top(&self) -> f32 {
        self.y + self.fixed + self.loose
    }

    pub fn margin(&mut self, size: f32) {
        self.loose = self.loose.max(size);
    }

    pub fn barrier(&mut self, padding: f32) {
        self.lead.get_or_insert(self.loose);
        self.fixed += self.loose + padding;
        self.loose = 0.0;
    }

    fn bands(&mut self, gap: f32) -> Vec<Band> {
        let mut bands = Vec::new();
        for quote in &mut self.quotes {
            let above = if quote.started { gap } else { gap - quote.outside };
            quote.started = true;
            bands.push(Band { x: quote.x, width: quote.width, above, below: 0.0 });
        }
        bands
    }

    pub fn emit(&mut self, x: f32, width: f32, height: f32, body: UnitBody) -> &mut Unit {
        self.lead.get_or_insert(self.loose);
        let gap = self.fixed + self.loose;
        (self.fixed, self.loose) = (0.0, 0.0);
        self.y += gap + height;
        if self.units.is_empty() {
            self.lead_gap = gap;
        }
        let bands = self.bands(gap);
        let marker = if matches!(body, UnitBody::Text(_)) { self.marker.take() } else { None };
        let at = self.units.len();
        self.units.push(Unit { path: self.path.clone(), gap, x, width, height, bands, marker, keep_next: false, break_before: false, numbered: false, reach: 0.0, part: None, body });
        &mut self.units[at]
    }

    pub fn node(&mut self, node: &Node, room: &Room) {
        match node.kind {
            Kind::TextBox | Kind::ShapeGroup if node.flag("hidden") => {}
            Kind::TextBox | Kind::ShapeGroup if self.word_shape(node, room) => {}
            Kind::TextBox => self.text_box(node, room),
            Kind::Columns => self.column_section(node, room),
            Kind::Rule => self.line(room, (RULE_MARGIN, RULE_HEIGHT), UnitBody::Rule),
            Kind::PageBreak => {
                let kind = BreakKind::of(node);
                self.leave_floats(kind);
                self.line(room, (kind.margin(), kind.height()), UnitBody::PageBreak(kind));
            }
            Kind::Video => self.video(node, room),
            Kind::Quote => self.quote(node, room),
            Kind::Table => {
                self.clear();
                self.table(node, room);
            }
            kind if kind.is_generated() => self.generated(node, room),
            kind if kind.is_list() => self.list(node, room),
            kind if kind.is_text() => self.text(node, room),
            _ => self.children(node, room),
        }
    }

    pub fn children(&mut self, node: &Node, room: &Room) {
        for (index, child) in node.children().iter().enumerate() {
            self.path.push(index);
            self.node(child, room);
            self.path.pop();
        }
    }

    fn leave_floats(&mut self, kind: BreakKind) {
        if kind == BreakKind::Wrap { self.clear() } else { self.floats.clear() }
    }

    fn line(&mut self, room: &Room, (margin, height): (f32, f32), body: UnitBody) {
        self.margin(margin);
        self.emit(room.x, room.width, height, body);
        self.margin(margin);
    }

    fn quote(&mut self, node: &Node, room: &Room) {
        self.margin(QUOTE_MARGIN);
        self.quotes.push(OpenQuote { x: room.x, width: room.width, outside: self.fixed + self.loose, started: false });
        self.barrier(QUOTE_PAD.1);
        let mut inner = room.inset(QUOTE_BAR + QUOTE_PAD.0, QUOTE_PAD.0);
        inner.around.quoted = true;
        inner.around.compact = false;
        self.children(node, &inner);
        self.barrier(QUOTE_PAD.1);
        self.quotes.pop();
        let depth = self.quotes.len();
        let below = self.fixed;
        if let Some(band) = self.units.last_mut().and_then(|unit| unit.bands.get_mut(depth)) {
            band.below = below;
        }
        self.margin(QUOTE_MARGIN);
    }

    fn list(&mut self, node: &Node, room: &Room) {
        let place = ListPlace::of(node, &self.lists);
        self.lists.push(place);
        let task = node.kind == Kind::TaskList;
        let mut inner = if task { room.inset(TASK_INDENT + TASK_GAP, 0.0) } else { room.inset(LIST_INDENT, 0.0) };
        inner.around.compact = true;
        for (index, item) in node.children().iter().enumerate() {
            self.path.push(index);
            self.mark(item, index, inner.x);
            self.children(item, &inner);
            self.marker = None;
            self.prefix = None;
            self.path.pop();
            if task {
                self.margin(TASK_AFTER);
            }
        }
        self.lists.pop();
        self.margin(LIST_AFTER);
    }

    fn mark(&mut self, item: &Node, index: usize, edge: f32) {
        let Some(place) = self.lists.last_mut() else { return };
        let bullet = if place.kind == Kind::TaskList { Bullet::Shape(MarkerShape::Check(item.flag("checked"))) } else { place.bullet(index) };
        place.current = place.first + index;
        let style = self.tools.sheet.text.clone();
        let shape = match bullet {
            Bullet::Shape(shape) => shape,
            Bullet::Prefix(words) => {
                self.prefix = Some(words);
                return;
            }
            Bullet::Words(words) => MarkerShape::Text(Box::new(self.tools.fonts.layout(&words, &TextStyle { color: INK, ..style.clone() }, &[], TextOptions::default(), self.tools.scale))),
        };
        self.marker = Some(Marker { shape, color: style.color, size: style.size, edge, item: self.path.clone() });
    }
}
