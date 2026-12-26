use crate::links::Link;
use crate::json::{number, push_number, push_text, Style};
use crate::sheet::{Cell, Column, Row, SheetData, Value, MOST_COLUMNS, MOST_ROWS};
use crate::strings::Text;
use crate::styles::{own_style, plain_value, Lock, Styles};
use serde_json::{json, Value as Json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

const FEWEST_ROWS: u32 = 1_000;
const FEWEST_COLUMNS: u32 = 26;
const SPARE_ROWS: u32 = 50;
const SPARE_COLUMNS: u32 = 5;
const FONT_KEYS: [&str; 8] = ["ff", "fs", "bl", "it", "ul", "st", "va", "cl"];
const ERROR_TEXTS: [&str; 7] = ["#DIV/0!", "#N/A", "#NAME?", "#NULL!", "#NUM!", "#REF!", "#VALUE!"];

pub struct Named {
    pub id: String,
    pub name: String,
    pub hidden: bool,
    pub very_hidden: bool,
}

pub struct Made {
    pub json: String,
    pub size: (u32, u32),
    pub shown_links: HashSet<Box<str>>,
}

type StyleKey = (Source, Option<usize>, bool);

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Source {
    Own(usize),
    Inherited(usize, usize),
}

pub struct Writer<'a> {
    styles: &'a Styles,
    texts: &'a [Text],
    normal: Style,
    digit: f64,
    ids: HashMap<String, String>,
    known: HashMap<StyleKey, Option<String>>,
    lines: HashMap<usize, Option<String>>,
    pub table: String,
}

fn pixels_of(points: f64) -> f64 {
    points * 4.0 / 3.0
}

fn digit_width(styles: &Styles) -> f64 {
    let share = match styles.normal_name().to_lowercase().as_str() {
        "arial" | "arial unicode ms" | "helvetica" => 0.556,
        "courier new" | "consolas" => 0.6,
        _ => 0.5,
    };
    (pixels_of(styles.normal_size()) * share).round().max(1.0)
}

type PickedLinks<'l> = (HashMap<(u32, u32), &'l Link>, HashSet<Box<str>>);

struct Entries<'a> {
    out: &'a mut String,
    is_first: bool,
}

impl<'a> Entries<'a> {
    fn open(out: &'a mut String) -> Self {
        out.push('{');
        Self { out, is_first: true }
    }

    fn key(&mut self, key: &str) -> &mut String {
        if !self.is_first {
            self.out.push(',');
        }
        self.is_first = false;
        push_text(self.out, key);
        self.out.push(':');
        self.out
    }

    fn put(&mut self, key: &str, value: &Json) {
        self.key(key).push_str(&value.to_string());
    }

    fn close(self) {
        self.out.push('}');
    }
}

struct Layout<'a> {
    data: &'a SheetData,
    merged: HashMap<(u32, u32), bool>,
    looks: Vec<Option<Style>>,
    across: BTreeSet<(u32, u32)>,
    links: HashMap<(u32, u32), &'a Link>,
}

impl Layout<'_> {
    fn column_format(&self, column: u32) -> usize {
        self.data.columns.get(column as usize).map_or(0, |column| column.format)
    }

    fn column_look(&self, column: u32) -> Option<&Style> {
        self.looks.get(column as usize)?.as_ref()
    }
}

fn link_range(link: &Link, length: usize) -> Json {
    let mut properties = json!({ "url": link.url });
    if let Some(tip) = &link.tip {
        properties["tooltip"] = tip.as_str().into();
    }
    json!([{ "startIndex": 0, "endIndex": length as i64 - 1, "rangeId": link.id, "rangeType": 0, "properties": properties }])
}

fn paragraphs(stream: &str) -> Vec<Json> {
    stream.encode_utf16().enumerate().filter(|(_, unit)| *unit == u16::from(b'\r')).map(|(index, _)| json!({ "startIndex": index })).collect()
}

fn linked_text(link: &Link, text: &str, font: Style) -> Json {
    let text = text.replace("\r\n", "\r").replace('\n', "\r");
    let length = text.encode_utf16().count();
    let stream = format!("{text}\r\n");
    let paragraphs = paragraphs(&stream);
    let body = json!({ "dataStream": stream, "textRuns": [{ "st": 0, "ed": length, "ts": font }], "paragraphs": paragraphs, "customRanges": link_range(link, length) });
    json!({ "id": format!("{}-text", link.id), "documentStyle": {}, "body": body })
}

fn is_plain(column: &Column) -> bool {
    *column == Column::default()
}

impl<'a> Writer<'a> {
    pub fn new(styles: &'a Styles, texts: &'a [Text]) -> Self {
        Self { styles, texts, normal: styles.default_style(), digit: digit_width(styles), ids: HashMap::new(), known: HashMap::new(), lines: HashMap::new(), table: String::from("{") }
    }

    fn pixels(&self, width: f64) -> f64 {
        ((width + (128.0 / self.digit).floor() / 256.0) * self.digit).floor()
    }

    fn own_look(&self, source: Source, column: Option<&Style>) -> Style {
        let look = match source {
            Source::Own(format) => self.styles.cell_look(format),
            Source::Inherited(row, column) => self.styles.empty_look(row, column),
        };
        own_style(look, column, &self.normal)
    }

    fn style_id(&mut self, source: Source, column: Option<(usize, &Style)>, is_formula: bool) -> Option<String> {
        let key = (source, column.map(|(format, _)| format), is_formula);
        if let Some(known) = self.known.get(&key) {
            return known.clone();
        }
        let mut style = self.own_look(source, column.map(|(_, look)| look));
        if is_formula && !style.contains_key("n") {
            style.extend(plain_value("n").map(|value| ("n".to_owned(), value)));
        }
        let id = (!style.is_empty()).then(|| self.register(style));
        self.known.insert(key, id.clone());
        id
    }

    fn register(&mut self, style: Style) -> String {
        let text = Json::Object(style).to_string();
        let next = format!("s{}", self.ids.len() + 1);
        if let Some(id) = self.ids.get(&text) {
            return id.clone();
        }
        if !self.ids.is_empty() {
            self.table.push(',');
        }
        push_text(&mut self.table, &next);
        self.table.push(':');
        self.table.push_str(&text);
        self.ids.insert(text, next.clone());
        next
    }

    fn line_style(&mut self, format: usize) -> Option<&str> {
        let styles = self.styles;
        self.lines.entry(format).or_insert_with(|| styles.line_model(format).map(|model| model.to_string())).as_deref()
    }

    fn rich(&self, text: &Text, format: usize, address: &str) -> Option<Json> {
        let base = self.styles.cell_font(format);
        let mut stream = String::new();
        let (mut at, mut runs, mut differs) = (0, Vec::new(), false);
        for run in &text.runs {
            let words: String = run.text.nfc().collect::<String>().replace("\r\n", "\r").replace('\n', "\r");
            if words.is_empty() {
                continue;
            }
            let end = at + words.encode_utf16().count();
            let style = run.font.as_ref().map_or_else(|| base.clone(), |font| self.styles.font_style(font));
            differs |= style != base;
            runs.push(json!({ "st": at, "ed": end, "ts": style }));
            stream.push_str(&words);
            at = end;
        }
        if !differs {
            return None;
        }
        stream.push_str("\r\n");
        let paragraphs = paragraphs(&stream);
        Some(json!({ "id": format!("xl-rich-{address}"), "documentStyle": {}, "body": { "dataStream": stream, "textRuns": runs, "paragraphs": paragraphs } }))
    }

    fn linkable_text<'t>(&'t self, cell: &'t Cell) -> Option<&'t str> {
        let text = match cell.value.as_ref().filter(|_| cell.formula.is_none())? {
            Value::Error(error) => return (!error.is_empty()).then_some(&**error),
            Value::Text(text) => text,
            Value::Shared(index) => &*self.texts.get(*index)?.plain,
            Value::Rich(text) => &*text.plain,
            Value::Number(_) | Value::Logical(_) => return None,
        };
        (!text.is_empty() && !ERROR_TEXTS.contains(&text)).then_some(text)
    }

    fn pick_links<'l>(&self, layout: &Layout<'_>, titles: &[(u32, u32, u32)], links: &'l [Link]) -> PickedLinks<'l> {
        let (mut places, mut shown) = (HashMap::new(), HashSet::new());
        for link in links {
            let area = link.area;
            let place = (area.top, area.left);
            let is_whole = area.is_single() || layout.data.merges.contains(&area) || titles.iter().any(|(row, start, end)| (*row, *row, *start, *end) == (area.top, area.bottom, area.left, area.right));
            let cell = layout.data.rows.get(&place.0).and_then(|row| row.cells.get(&place.1)).filter(|_| layout.merged.get(&place) != Some(&false));
            if is_whole && !shown.contains(&link.reference) && cell.is_some_and(|cell| self.linkable_text(cell).is_some()) {
                places.insert(place, link);
                shown.insert(link.reference.clone());
            }
        }
        (places, shown)
    }

    fn put_value(&self, entries: &mut Entries<'_>, cell: &Cell, address: &str, link: Option<(&Link, Style)>) -> bool {
        let is_formula = cell.formula.is_some();
        if let Some(formula) = &cell.formula {
            push_text(entries.key("f"), formula);
        }
        let mut say = |text: &str| {
            push_text(entries.key("v"), text);
            entries.put("t", &json!(if !is_formula && ERROR_TEXTS.contains(&text) { 4 } else { 1 }));
        };
        let rich = match &cell.value {
            None => return false,
            Some(Value::Number(value)) => {
                push_number(entries.key("v"), *value);
                entries.put("t", &json!(2));
                return false;
            }
            Some(Value::Logical(value)) => {
                entries.put("v", &json!(u8::from(*value)));
                entries.put("t", &json!(3));
                return false;
            }
            Some(Value::Error(error)) => {
                push_text(entries.key("v"), error);
                if !is_formula {
                    entries.put("t", &json!(1));
                }
                if let Some((link, font)) = link {
                    entries.put("p", &linked_text(link, error, font));
                }
                return false;
            }
            Some(Value::Text(text)) => {
                say(text);
                None
            }
            Some(Value::Shared(index)) => {
                let text = self.texts.get(*index);
                say(text.map_or("", |text| &text.plain));
                text.filter(|text| !text.runs.is_empty())
            }
            Some(Value::Rich(text)) => {
                say(&text.plain);
                Some(&**text)
            }
        };
        let mut document = rich.filter(|_| !is_formula).and_then(|text| self.rich(text, cell.format, address));
        if let Some((link, font)) = link {
            let body = document.as_mut().and_then(|document| document.get_mut("body"));
            if let Some(body) = body {
                let length = body["dataStream"].as_str().unwrap_or_default().trim_end_matches("\r\n").encode_utf16().count();
                body["customRanges"] = link_range(link, length);
            } else {
                document = self.linkable_text(cell).map(|text| linked_text(link, text, font));
            }
        }
        if let Some(document) = document {
            entries.put("p", &document);
        }
        !is_formula
    }

    fn put_cell(&mut self, row: &mut Entries<'_>, layout: &Layout<'_>, place: (u32, u32), row_format: usize, cell: Option<&Cell>) {
        let column_format = layout.column_format(place.1);
        let source = cell.map_or(Source::Inherited(row_format, column_format), |cell| Source::Own(cell.format));
        let column = layout.column_look(place.1).map(|look| (column_format, look));
        let is_slave = layout.merged.get(&place) == Some(&false);
        let source = if is_slave && cell.is_none() { Source::Own(0) } else { source };
        let style = self.style_id(source, column, !is_slave && cell.is_some_and(|cell| cell.formula.is_some()));
        let lock = match source {
            _ if is_slave => Lock::default(),
            Source::Own(format) => self.styles.lock(format),
            Source::Inherited(row, column) => self.styles.empty_lock(row, column),
        };
        let filled = cell.filter(|cell| !is_slave && (cell.value.is_some() || cell.formula.is_some()));
        if filled.is_none() && style.is_none() && !lock.unlocked {
            return;
        }
        let mut entries = Entries::open(row.key(&place.1.to_string()));
        let address = format!("{}{}", crate::address::column_name(place.1), place.0 + 1);
        let link = layout.links.get(&place).map(|link| {
            let look = self.own_look(source, column.map(|(_, look)| look));
            (*link, FONT_KEYS.iter().filter_map(|key| Some(((*key).to_owned(), look.get(*key).filter(|value| !value.is_null())?.clone()))).collect())
        });
        let is_text = filled.is_some_and(|cell| self.put_value(&mut entries, cell, &address, link));
        if let Some(style) = style {
            push_text(entries.key("s"), &style);
        }
        let mut custom = Style::new();
        if lock != Lock::default() {
            let mut kept = Style::new();
            kept.extend(lock.unlocked.then(|| ("unlocked".to_owned(), json!(1))));
            kept.extend(lock.hidden.then(|| ("hidden".to_owned(), json!(1))));
            custom.insert("office23Protection".to_owned(), Json::Object(kept));
        }
        if is_text && filled.is_some_and(|cell| self.styles.is_quoted(cell.format)) {
            custom.insert("office23Quote".to_owned(), json!(1));
        }
        if layout.across.contains(&place) {
            custom.insert("centerAcross".to_owned(), json!(1));
        }
        if !custom.is_empty() {
            entries.put("custom", &Json::Object(custom));
        }
        entries.close();
    }

    fn put_line(&mut self, lines: &mut Entries<'_>, index: u32, sizes: &[(&str, f64)], format: usize, look: Option<&Style>, tagged: bool) {
        let mut line = Entries::open(lines.key(&index.to_string()));
        for (key, size) in sizes {
            push_number(line.key(key), *size);
        }
        if let Some(look) = look {
            line.key("s").push_str(&Json::Object(look.clone()).to_string());
        }
        let model = self.line_style(format);
        if model.is_some() || tagged {
            let mut custom = Entries::open(line.key("custom"));
            if let Some(model) = model {
                custom.key("office23LineStyle").push_str(model);
            }
            if tagged {
                custom.put("office23At", &json!(index));
            }
            custom.close();
        }
        line.close();
    }

    fn put_rows(&mut self, sheet: &mut Entries<'_>, layout: &Layout<'_>, count: u32, tagged: bool) {
        let mut lines = Entries::open(sheet.key("rowData"));
        let plain = Row::default();
        for index in 0..count {
            let known = layout.data.rows.get(&index);
            let row = known.unwrap_or(&plain);
            let mut sizes = Vec::new();
            if index < MOST_ROWS {
                sizes.extend(row.height.map(|height| ("h", pixels_of(height))));
                sizes.extend(row.height.map(|_| ("ia", f64::from(u8::from(!row.own_height)))));
            }
            if row.hidden || (known.is_none() && layout.data.hides_empty_rows) {
                sizes.push(("hd", 1.0));
            }
            let has_style = self.line_style(row.format).is_some();
            if !sizes.is_empty() || has_style || tagged {
                self.put_line(&mut lines, index, &sizes, row.format, None, tagged);
            }
        }
        lines.close();
    }

    fn put_columns(&mut self, sheet: &mut Entries<'_>, layout: &Layout<'_>, count: u32, tagged: bool) {
        let mut lines = Entries::open(sheet.key("columnData"));
        for index in 0..count {
            let column = layout.data.columns.get(index as usize).copied().unwrap_or_default();
            if is_plain(&column) && !tagged {
                continue;
            }
            let mut sizes = Vec::new();
            sizes.extend(column.width.map(|width| ("w", self.pixels(width))));
            sizes.extend(column.hidden.then_some(("hd", 1.0)));
            self.put_line(&mut lines, index, &sizes, column.format, layout.column_look(index), tagged);
        }
        lines.close();
    }

    fn cell_row(&mut self, layout: &Layout<'_>, index: u32, last: u32) -> String {
        let row = layout.data.rows.get(&index);
        let mut text = String::new();
        let mut entries = Entries::open(&mut text);
        for column in 0..=last {
            let cell = row.and_then(|row| row.cells.get(&column));
            self.put_cell(&mut entries, layout, (index, column), row.map_or(0, |row| row.format), cell);
        }
        let is_empty = entries.is_first;
        entries.close();
        if is_empty { String::new() } else { text }
    }

    pub fn sheet(&mut self, named: &Named, data: &SheetData, tagged: bool, links: &[Link]) -> Made {
        let mut extents: BTreeMap<u32, u32> = data.rows.iter().filter_map(|(row, line)| Some((*row, *line.cells.keys().next_back()?))).collect();
        let mut merged = HashMap::new();
        for area in &data.merges {
            for row in area.top..=area.bottom {
                let extent = extents.entry(row).or_insert(area.right);
                *extent = (*extent).max(area.right);
                merged.extend((area.left..=area.right).map(|column| ((row, column), (row, column) == (area.top, area.left))));
            }
        }
        let looks = data.columns.iter().take(MOST_COLUMNS as usize).map(|column| self.styles.column_look(column.format, &self.normal)).collect();
        let mut layout = Layout { data, merged, looks, across: BTreeSet::new(), links: HashMap::new() };
        let across = spread_titles(self.styles, &layout, &extents);
        layout.across = across.iter().map(|(row, start, _)| (*row, *start)).collect();
        let (places, shown_links) = self.pick_links(&layout, &across, links);
        layout.links = places;

        let last_row = extents.keys().next_back().copied().max(data.rows.keys().next_back().copied()).map_or(1, |row| (row + 1).min(MOST_ROWS));
        let last_column = extents.values().max().map_or(1, |column| column + 1);
        let named_columns = u32::try_from(data.columns.len()).unwrap_or(MOST_COLUMNS).min(MOST_COLUMNS);
        let extent = data.tail.map_or(named_columns, |tail| {
            let same = |column: &Column| column.width == tail.width && column.hidden == tail.hidden;
            data.columns.iter().rposition(|column| !same(column)).map_or(0, |last| (last as u32 + 1).min(MOST_COLUMNS))
        });
        let rows = (last_row + SPARE_ROWS).max(FEWEST_ROWS);
        let columns = (last_column + SPARE_COLUMNS).max(FEWEST_COLUMNS).max(extent);

        let mut json = String::new();
        let mut sheet = Entries::open(&mut json);
        push_text(sheet.key("id"), &named.id);
        push_text(sheet.key("name"), &named.name);
        sheet.put("rowCount", &json!(rows));
        sheet.put("columnCount", &json!(columns));
        let width = data.column_width.map_or_else(|| ((8.0 * self.digit + 5.0) / 8.0).ceil() * 8.0, |width| self.pixels(width));
        sheet.put("defaultColumnWidth", &number(width));
        sheet.put("defaultRowHeight", &number(data.row_height.map_or(24.0, pixels_of)));
        sheet.put("defaultStyle", &Json::Object(self.normal.clone()));
        let mut cells = Entries::open(sheet.key("cellData"));
        for (row, last) in &extents {
            let text = self.cell_row(&layout, *row, *last);
            if !text.is_empty() {
                cells.key(&row.to_string()).push_str(&text);
            }
        }
        cells.close();
        self.put_rows(&mut sheet, &layout, rows, tagged);
        self.put_columns(&mut sheet, &layout, columns, tagged);
        let titles = across.iter().map(|(row, start, end)| (*row, *row, *start, *end));
        let merges = data.merges.iter().map(|area| (area.top, area.bottom, area.left, area.right)).chain(titles);
        sheet.put("mergeData", &merges.map(|(top, bottom, left, right)| json!({ "startRow": top, "endRow": bottom, "startColumn": left, "endColumn": right })).collect());
        sheet.put("showGridlines", &json!(u8::from(!data.hides_gridlines)));
        if named.hidden {
            sheet.put("hidden", &json!(1));
        }
        if let Some(color) = self.styles.theme().css(data.tab.as_ref()) {
            push_text(sheet.key("tabColor"), &color);
        }
        if let Some((rows, columns)) = data.frozen {
            sheet.put("freeze", &json!({ "xSplit": columns, "ySplit": rows, "startRow": rows, "startColumn": columns }));
        }
        if let Some(zoom) = data.zoom {
            sheet.put("zoomRatio", &number(zoom));
        }
        let custom = sheet_custom(named, data);
        if !custom.is_empty() {
            sheet.put("custom", &Json::Object(custom));
        }
        sheet.close();
        Made { json, size: (rows, columns), shown_links }
    }
}

fn sheet_custom(named: &Named, data: &SheetData) -> Style {
    let mut custom = Style::new();
    custom.extend(named.very_hidden.then(|| ("office23VeryHidden".to_owned(), json!(1))));
    custom.extend(data.hides_empty_rows.then(|| ("office23ZeroHeight".to_owned(), json!(1))));
    if let Some(tail) = data.tail.filter(|tail| tail.width.is_some() || tail.hidden) {
        let mut kept = Style::new();
        kept.extend(tail.width.map(|width| ("width".to_owned(), number(width))));
        kept.extend(tail.hidden.then(|| ("hidden".to_owned(), Json::Bool(true))));
        custom.insert("office23TailColumns".to_owned(), Json::Object(kept));
    }
    custom
}

fn spread_titles(styles: &Styles, layout: &Layout<'_>, extents: &BTreeMap<u32, u32>) -> Vec<(u32, u32, u32)> {
    let mut found = Vec::new();
    for (&row, &last) in extents {
        let line = layout.data.rows.get(&row);
        let cell = |column: u32| line.and_then(|line| line.cells.get(&column));
        let is_free = |column: u32| {
            column <= last
                && !layout.merged.contains_key(&(row, column))
                && cell(column).map_or_else(|| styles.empty_spreads_center(line.map_or(0, |line| line.format), layout.column_format(column)), |cell| styles.spreads_center(cell.format))
        };
        let is_filled = |column: u32| cell(column).is_some_and(|cell| cell.value.is_some() || cell.formula.is_some());
        let mut column = 0;
        while column <= last {
            let start = column;
            column += 1;
            if !is_free(start) || !is_filled(start) {
                continue;
            }
            while is_free(column) && !is_filled(column) {
                column += 1;
            }
            if column > start + 1 {
                found.push((row, start, column - 1));
            }
        }
    }
    found
}
