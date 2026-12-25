use crate::color::color;
use crate::element::Element;
use crate::error::SlideError;
use crate::fields::Fields;
use crate::scene::box_of;
use crate::table_grid::CellRange;
use crate::text::{alignment, Page, TextBody, INHERITED_LINE_HEIGHT};
use crate::typing::{TextAlign, VerticalAlign};
use office_paint::{Alignment, Color, Fonts, Rect, Surface, TextBlock, TextOptions, TextStyle};
use std::collections::HashSet;

const FONT: &str = "Segoe UI, sans-serif";
const FONT_SIZE: f32 = 14.0;
const PADDING: [f32; 4] = [8.0, 12.0, 8.0, 12.0];
const BORDER: Color = Color::rgb(203, 213, 225);
const HEADER: Color = Color::rgb(216, 59, 1);
const EVEN: Color = Color::rgb(248, 250, 252);
const TEXT: Color = Color::rgb(30, 41, 59);

#[derive(Clone, Copy)]
pub(crate) struct Merge {
    pub row: usize,
    pub column: usize,
    pub rows: usize,
    pub columns: usize,
}

impl Merge {
    pub fn range(&self) -> CellRange {
        CellRange { top: self.row, left: self.column, bottom: self.row + self.rows - 1, right: self.column + self.columns - 1 }
    }

    pub fn fields(&self) -> Result<Fields, SlideError> {
        let mut fields = Fields::default();
        for (key, value) in [("row", self.row), ("col", self.column), ("rowSpan", self.rows), ("colSpan", self.columns)] {
            fields.set(key, &value)?;
        }
        Ok(fields)
    }
}

struct Cell {
    place: Merge,
    text: String,
    fill: Option<Color>,
    style: TextStyle,
    align: TextAlign,
    vertical: VerticalAlign,
    padding: [f32; 4],
}

struct Grid {
    cells: Vec<Cell>,
    rows: usize,
    columns: usize,
}

pub(crate) fn read_merges(element: &Element, rows: usize, columns: usize) -> Vec<Merge> {
    let mut taken = HashSet::new();
    let read = |merge: Fields| {
        let whole = |key: &str| merge.number(key).filter(|value| value.fract() == 0.0 && *value >= 0.0).map(|value| value as usize);
        let (row, column) = (whole("row")?, whole("col")?);
        if row >= rows || column >= columns {
            return None;
        }
        let place = Merge { row, column, rows: whole("rowSpan")?.min(rows - row), columns: whole("colSpan")?.min(columns - column) };
        let cells: Vec<_> = (row..row + place.rows).flat_map(|row| (column..column + place.columns).map(move |column| (row, column))).collect();
        if cells.len() < 2 || cells.iter().any(|cell| taken.contains(cell)) {
            return None;
        }
        taken.extend(cells);
        Some(place)
    };
    element.fields.get::<Vec<Fields>>("tableMerges").unwrap_or_default().into_iter().filter_map(read).collect()
}

fn cell(element: &Element, styles: &[Vec<Fields>], place: Merge, text: String) -> Cell {
    let fields = &element.fields;
    let own = styles.get(place.row).and_then(|row| row.get(place.column)).cloned().unwrap_or_default();
    let header = place.row == 0 && fields.flag("tableHeaderRow");
    let shade = |key: &str, fallback: Color| fields.text(key).and_then(|text| color(&text)).unwrap_or(fallback);
    let (fill, ink) = match (header, place.row % 2) {
        (true, _) => (shade("tableHeaderColor", HEADER), shade("tableHeaderTextColor", Color::WHITE)),
        (false, 0) => (EVEN, TEXT),
        _ => (Color::WHITE, TEXT),
    };
    let padding = own.get::<Vec<f32>>("padding").and_then(|padding| <[f32; 4]>::try_from(padding).ok()).unwrap_or(PADDING);
    Cell {
        place,
        text,
        fill: own.text("fill").map_or(Some(fill), |text| color(&text)),
        style: TextStyle {
            family: own.text("fontFace").unwrap_or_else(|| FONT.to_owned()),
            size: own.number("fontSize").map_or(FONT_SIZE, |size| size as f32),
            bold: if own.raw("bold").is_some() { own.flag("bold") } else { header },
            color: own.text("color").and_then(|text| color(&text)).unwrap_or(ink),
            ..TextStyle::default()
        },
        align: TextAlign::read(own.text("align").as_deref()).unwrap_or(TextAlign::Center),
        vertical: VerticalAlign::read(own.text("verticalAlign").as_deref()).unwrap_or(VerticalAlign::Middle),
        padding,
    }
}

fn read_grid(element: &Element) -> Option<Grid> {
    let data: Vec<Vec<Option<String>>> = element.fields.get("tableData")?;
    let (rows, columns) = (data.len(), data.iter().map(Vec::len).max().filter(|columns| *columns > 0)?);
    let merges = read_merges(element, rows, columns);
    let styles: Vec<Vec<Fields>> = element.fields.get::<Vec<Vec<Option<Fields>>>>("tableCellStyles").unwrap_or_default().into_iter().map(|row| row.into_iter().map(Option::unwrap_or_default).collect()).collect();
    let mut cells = Vec::new();
    for (row, line) in data.into_iter().enumerate() {
        for (column, text) in line.into_iter().enumerate() {
            let around = merges.iter().find(|merge| (merge.row..merge.row + merge.rows).contains(&row) && (merge.column..merge.column + merge.columns).contains(&column));
            if around.is_some_and(|merge| (merge.row, merge.column) != (row, column)) {
                continue;
            }
            let place = around.copied().unwrap_or(Merge { row, column, rows: 1, columns: 1 });
            cells.push(cell(element, &styles, place, text.unwrap_or_default()));
        }
    }
    Some(Grid { cells, rows, columns })
}

fn fractions(element: &Element, key: &str, count: usize) -> Option<Vec<f32>> {
    let sizes: Vec<f32> = element.fields.get(key)?;
    let last = *sizes.last()?;
    let sizes: Vec<f32> = (0..count).map(|index| sizes.get(index).copied().unwrap_or(last)).collect();
    let total: f32 = sizes.iter().sum();
    sizes.iter().all(|size| size.is_finite() && *size > 0.0).then(|| sizes.iter().map(|size| size / total).collect())
}

fn laid_out(cell: &Cell, fonts: &mut Fonts, width: Option<f32>, scale: f32) -> TextBlock {
    let align = if width.is_some() { alignment(cell.align) } else { Alignment::Start };
    fonts.layout(&cell.text, &cell.style, &[], TextOptions { width, align, line_height: Some(INHERITED_LINE_HEIGHT) }, scale)
}

fn natural_widths(grid: &Grid, fonts: &mut Fonts, width: f32, scale: f32) -> Vec<f32> {
    let mut wanted = vec![1.0_f32; grid.columns];
    for cell in grid.cells.iter().filter(|cell| cell.place.columns == 1) {
        let own = laid_out(cell, fonts, None, scale).width() + cell.padding[1] + cell.padding[3];
        wanted[cell.place.column] = wanted[cell.place.column].max(own);
    }
    let total: f32 = wanted.iter().sum();
    wanted.iter().map(|own| own * width / total).collect()
}

fn edges(sizes: &[f32]) -> Vec<f32> {
    let mut at = 0.0;
    let mut edges = vec![0.0];
    edges.extend(sizes.iter().map(|size| {
        at += size;
        at
    }));
    edges
}

fn heights(element: &Element, grid: &Grid, blocks: &[TextBlock], height: f32) -> Vec<f32> {
    let mut content = vec![0.0_f32; grid.rows];
    for (cell, block) in grid.cells.iter().zip(blocks).filter(|(cell, _)| cell.place.rows == 1) {
        content[cell.place.row] = content[cell.place.row].max(block.height() + cell.padding[0] + cell.padding[2]);
    }
    if let Some(shares) = fractions(element, "tableRowHeights", grid.rows) {
        return content.iter().zip(shares).map(|(content, share)| content.max(share * height)).collect();
    }
    let total: f32 = content.iter().sum();
    let grown = (height / total.max(1.0)).max(1.0);
    content.iter().map(|content| content * grown).collect()
}

pub(crate) struct TableLayout {
    cells: Vec<(Cell, TextBlock)>,
    across: Vec<f32>,
    down: Vec<f32>,
}

impl TableLayout {
    pub fn of(element: &Element, fonts: &mut Fonts, page: Page) -> Option<Self> {
        let place = box_of(element, page.width);
        let grid = read_grid(element)?;
        let widths = match fractions(element, "tableColumnWidths", grid.columns) {
            Some(shares) => shares.iter().map(|share| share * place.width).collect(),
            None => natural_widths(&grid, fonts, place.width, page.scale),
        };
        let across = edges(&widths);
        let inner = |cell: &Cell| (across[cell.place.column + cell.place.columns] - across[cell.place.column] - cell.padding[1] - cell.padding[3]).max(1.0);
        let blocks: Vec<TextBlock> = grid.cells.iter().map(|cell| laid_out(cell, fonts, Some(inner(cell)), page.scale)).collect();
        let down = edges(&heights(element, &grid, &blocks, place.height));
        Some(Self { cells: grid.cells.into_iter().zip(blocks).collect(), across, down })
    }

    pub fn area(&self, range: CellRange) -> Rect {
        let (left, top) = (self.across[range.left], self.down[range.top]);
        Rect::new(left, top, self.across[range.right + 1] - left, self.down[range.bottom + 1] - top)
    }

    pub fn cell_at(&self, x: f32, y: f32) -> Option<(usize, usize)> {
        self.cells.iter().find(|(cell, _)| self.area(cell.place.range()).contains(x, y)).map(|(cell, _)| (cell.place.row, cell.place.column))
    }

    pub fn body(self, at: (usize, usize)) -> Option<TextBody> {
        let index = self.cells.iter().position(|(cell, _)| (cell.place.row, cell.place.column) == at)?;
        let area = self.area(self.cells[index].0.place.range());
        let (cell, block) = self.cells.into_iter().nth(index)?;
        let place = text_place(&cell, &block, area);
        Some(TextBody::plain(block, place, cell.text, area.width - cell.padding[1] - cell.padding[3]))
    }
}

pub fn paint_table(surface: &mut Surface, at: (f32, f32), element: &Element, fonts: &mut Fonts, page: Page) {
    let Some(layout) = TableLayout::of(element, fonts, page) else { return };
    let area = |cell: &Cell| {
        let area = layout.area(cell.place.range());
        Rect::new(at.0 + area.x, at.1 + area.y, area.width, area.height)
    };
    let border = element.fields.text("tableBorderColor").and_then(|text| color(&text)).unwrap_or(BORDER);
    for (cell, _) in &layout.cells {
        if let Some(fill) = cell.fill {
            surface.fill(area(cell), fill);
        }
    }
    for (cell, block) in &layout.cells {
        surface.frame(area(cell), surface.scale().round().max(1.0) as i32, border);
        let place = text_place(cell, block, area(cell));
        fonts.draw(surface, block, place.0, place.1);
    }
}

fn text_place(cell: &Cell, block: &TextBlock, area: Rect) -> (f32, f32) {
    let slack = area.height - cell.padding[0] - cell.padding[2] - block.height();
    let top = match cell.vertical {
        VerticalAlign::Top => 0.0,
        VerticalAlign::Middle => slack / 2.0,
        VerticalAlign::Bottom => slack,
    };
    (area.x + cell.padding[3], area.y + cell.padding[0] + top)
}
