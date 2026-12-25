use super::listbook;
use encoding_rs::{Encoding, UTF_16BE, UTF_16LE, WINDOWS_1258};
use office_sheet::{Document, Opened, SheetId, Value, GENERAL_PATTERN, TEXT_PATTERN};
use serde::Deserialize;
use serde_json::{json, Value as Json};
use std::borrow::Cow;
use std::collections::BTreeMap;
use unicode_normalization::UnicodeNormalization;

pub(crate) const MOST_ROWS: usize = 10_001;
pub(crate) const MOST_COLUMNS: usize = 256;
const MOST_BYTES: usize = 32 * 1024 * 1024;
const DELIMITERS: [char; 4] = [',', ';', '\t', '|'];
const TAB_ENDING: &str = "tsv";
const SAMPLE_ROWS: usize = 50;
const FULL_SHARE: f64 = 1000.0;
const WIDE_SAMPLE: usize = 4096;
const WIDE_SHARE: f64 = 0.2;
const DIRECTIVE: &str = "sep=";
const ZIP_MARK: &[u8] = b"PK\x03\x04";
const OLD_OFFICE_MARK: &[u8] = &[0xd0, 0xcf, 0x11, 0xe0];
const ONLY_SHEET: &str = "list";

pub(crate) type Rows = Vec<Vec<String>>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ListError {
    Unreadable,
    TooLarge,
}

impl ListError {
    pub(crate) fn text(self) -> &'static str {
        match self {
            Self::Unreadable => "Không đọc được danh sách. Hãy lưu lại thành .xlsx hoặc .csv rồi thử lại.",
            Self::TooLarge => "Danh sách quá lớn. Hãy giữ tối đa 10.000 dòng và 256 cột.",
        }
    }
}

fn unmarked_wide(bytes: &[u8]) -> Option<&'static Encoding> {
    let sample = &bytes[..bytes.len().min(WIDE_SAMPLE) & !1];
    if sample.len() < 4 || !bytes.len().is_multiple_of(2) {
        return None;
    }
    let zeros = |odd: usize| sample.iter().skip(odd).step_by(2).filter(|byte| **byte == 0).count();
    let (even, odd, most) = (zeros(0), zeros(1), sample.len() as f64 * WIDE_SHARE);
    match (even, odd) {
        (0, odd) if odd as f64 > most => Some(UTF_16LE),
        (even, 0) if even as f64 > most => Some(UTF_16BE),
        _ => None,
    }
}

fn characters(bytes: &[u8]) -> Cow<'_, str> {
    if let Some((encoding, mark)) = Encoding::for_bom(bytes) {
        return encoding.decode_without_bom_handling(&bytes[mark..]).0;
    }
    match (unmarked_wide(bytes), std::str::from_utf8(bytes)) {
        (Some(encoding), _) => encoding.decode_without_bom_handling(bytes).0,
        (None, Ok(text)) => Cow::Borrowed(text),
        (None, Err(_)) => WINDOWS_1258.decode_without_bom_handling(bytes).0,
    }
}

pub(crate) fn decoded(bytes: &[u8]) -> String {
    characters(bytes).nfc().collect()
}

#[derive(Default)]
struct Reading {
    rows: Rows,
    row: Vec<String>,
    field: String,
}

impl Reading {
    fn end_field(&mut self) {
        let field = std::mem::take(&mut self.field);
        if self.row.len() <= MOST_COLUMNS {
            self.row.push(field);
        }
    }

    fn end_row(&mut self) {
        self.end_field();
        self.rows.push(std::mem::take(&mut self.row));
    }
}

fn split(text: &str, delimiter: char, most: usize) -> Rows {
    let mut read = Reading::default();
    let mut letters = text.chars().peekable();
    let mut quoted = false;
    while read.rows.len() < most {
        let Some(letter) = letters.next() else {
            if !read.field.is_empty() || !read.row.is_empty() {
                read.end_row();
            }
            break;
        };
        match letter {
            '"' if quoted && letters.next_if_eq(&'"').is_none() => quoted = false,
            _ if quoted => read.field.push(letter),
            '"' if read.field.is_empty() => quoted = true,
            _ if letter == delimiter => read.end_field(),
            '\r' | '\n' => {
                if letter == '\r' {
                    letters.next_if_eq(&'\n');
                }
                read.end_row();
            }
            _ => read.field.push(letter),
        }
    }
    read.rows
}

fn score(text: &str, delimiter: char) -> f64 {
    let counts: Vec<usize> = split(text, delimiter, SAMPLE_ROWS).iter().filter(|row| row.iter().any(|cell| !cell.trim().is_empty())).map(Vec::len).collect();
    let mut hits: BTreeMap<usize, usize> = BTreeMap::new();
    counts.iter().for_each(|count| *hits.entry(*count).or_default() += 1);
    let Some((width, hits)) = hits.into_iter().max_by_key(|(width, hits)| (*hits, *width)) else { return 0.0 };
    if width > 1 { hits as f64 / counts.len() as f64 * FULL_SHARE + width as f64 } else { 0.0 }
}

fn delimiter_of(text: &str) -> char {
    let mut best = (DELIMITERS[0], 0.0);
    for delimiter in DELIMITERS {
        let score = score(text, delimiter);
        if score > best.1 {
            best = (delimiter, score);
        }
    }
    best.0
}

fn directive(text: &str) -> Option<(char, &str)> {
    let start = text.get(..DIRECTIVE.len()).filter(|start| start.eq_ignore_ascii_case(DIRECTIVE))?;
    let mut rest = text[start.len()..].chars();
    let delimiter = rest.next()?;
    let rest = rest.as_str();
    rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix('\n')).map(|rest| (delimiter, rest))
}

fn rows_with(text: &str, usual: Option<char>) -> Rows {
    let (delimiter, text) = directive(text).unwrap_or_else(|| (usual.unwrap_or_else(|| delimiter_of(text)), text));
    let mut rows = split(text, delimiter, MOST_ROWS + 1);
    while rows.last().is_some_and(|row| row.iter().all(String::is_empty)) {
        rows.pop();
    }
    rows
}

pub(crate) fn rows_of(text: &str) -> Rows {
    rows_with(text, None)
}

pub(crate) fn bounded(rows: Rows) -> Result<Rows, ListError> {
    if rows.len() > MOST_ROWS || rows.iter().any(|row| row.len() > MOST_COLUMNS) { Err(ListError::TooLarge) } else { Ok(rows) }
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct GridCell {
    pub v: Json,
    pub t: Option<u8>,
    pub s: Json,
    pub p: Json,
}

type GridRows = BTreeMap<u32, Option<BTreeMap<u32, Option<GridCell>>>>;

#[derive(Debug, Default)]
pub(super) struct Grid {
    pub locale: Json,
    pub styles: BTreeMap<String, Json>,
    pub cells: GridRows,
}

impl GridCell {
    fn words(&self) -> Json {
        match &self.v {
            Json::Null => self.p["body"]["dataStream"].as_str().map_or(Json::Null, |text| json!(text.trim_end_matches(['\r', '\n']))),
            value => value.clone(),
        }
    }

    fn content(&self) -> Option<Json> {
        let words = self.words();
        let style = if self.s.is_object() { number_style(&self.s) } else { self.s.clone() };
        (!words.is_null() && words != "").then(|| json!({ "v": words, "t": self.t, "s": style }))
    }
}

fn number_style(style: &Json) -> Json {
    if style["n"].is_object() { json!({ "n": style["n"] }) } else { json!({}) }
}

fn cell_text(document: &Document, sheet: &SheetId, (row, column): (u32, u32)) -> String {
    let value = document.value_at(sheet, row, column);
    let cell = document.sheet(sheet).ok().and_then(|sheet| sheet.cell(row, column));
    let plain = document.pattern_of(cell).is_none_or(|pattern| [GENERAL_PATTERN, TEXT_PATTERN, ""].contains(&pattern));
    match value {
        Value::Number(number) if plain => (number + 0.0).to_string(),
        _ => document.shown_at(sheet, row, column).text,
    }
}

impl Grid {
    fn content(&self) -> Json {
        let mut cells = serde_json::Map::new();
        for (row, line) in &self.cells {
            let line: serde_json::Map<String, Json> = line.iter().flatten().filter_map(|(column, cell)| Some((column.to_string(), cell.as_ref()?.content()?))).collect();
            if !line.is_empty() {
                cells.insert(row.to_string(), line.into());
            }
        }
        let styles: serde_json::Map<String, Json> = self.styles.iter().map(|(id, style)| (id.clone(), number_style(style))).collect();
        let sheets = json!({ ONLY_SHEET: { "name": ONLY_SHEET, "cellData": cells } });
        json!({ "kind": "sheet", "workbook": { "locale": self.locale, "styles": styles, "sheetOrder": [ONLY_SHEET], "sheets": sheets } })
    }

    pub(super) fn rows(self) -> Result<Rows, ListError> {
        let content = serde_json::to_vec(&self.content()).map_err(|_| ListError::Unreadable)?;
        drop(self);
        let Ok(Opened::Ready(document)) = Document::open(&content) else { return Err(ListError::Unreadable) };
        let sheet = document.sheets().next().ok_or(ListError::Unreadable)?;
        let width = sheet.cells.values().filter_map(|row| row.last_key_value()).map(|(column, _)| *column as usize + 1).max().unwrap_or_default();
        if sheet.cells.len() > MOST_ROWS || width > MOST_COLUMNS {
            return Err(ListError::TooLarge);
        }
        Ok(sheet.cells.keys().map(|row| (0..width as u32).map(|column| cell_text(&document, &sheet.id, (*row, column))).collect()).collect())
    }
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct OwnSheet {
    name: Option<String>,
    hidden: Json,
    cell_data: Option<GridRows>,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct OwnWorkbook {
    locale: Json,
    styles: Option<BTreeMap<String, Json>>,
    sheet_order: Vec<String>,
    sheets: BTreeMap<String, OwnSheet>,
}

#[derive(Deserialize)]
struct OwnFile {
    workbook: OwnWorkbook,
}

impl OwnWorkbook {
    fn read(bytes: &[u8]) -> Result<Self, ListError> {
        serde_json::from_slice::<OwnFile>(bytes).map(|file| file.workbook).map_err(|_| ListError::Unreadable)
    }

    fn ids(&self) -> Vec<String> {
        let known: Vec<String> = self.sheet_order.iter().filter(|id| self.sheets.contains_key(*id)).cloned().collect();
        let is_shown = |id: &String| matches!(&self.sheets[id].hidden, Json::Null | Json::Bool(false)) || self.sheets[id].hidden.as_f64() == Some(0.0);
        shown_or_all(known, is_shown)
    }
}

pub(super) fn shown_or_all<T: Clone>(all: Vec<T>, is_shown: impl Fn(&T) -> bool) -> Vec<T> {
    let shown: Vec<T> = all.iter().filter(|sheet| is_shown(sheet)).cloned().collect();
    if shown.is_empty() { all } else { shown }
}

#[derive(Clone, Copy)]
pub(crate) enum Workbook<'a> {
    Excel(&'a [u8]),
    Own(&'a [u8]),
}

impl Workbook<'_> {
    pub(crate) fn sheets(self) -> Result<Vec<String>, ListError> {
        match self {
            Self::Excel(bytes) => listbook::Package::open(bytes)?.names(),
            Self::Own(bytes) => {
                let mut book = OwnWorkbook::read(bytes)?;
                Ok(book.ids().iter().filter_map(|id| book.sheets.remove(id)).map(|sheet| sheet.name.unwrap_or_default()).collect())
            }
        }
    }

    pub(crate) fn rows(self, sheet: usize) -> Result<Rows, ListError> {
        match self {
            Self::Excel(bytes) => listbook::Package::open(bytes)?.grid(sheet)?.rows(),
            Self::Own(bytes) => {
                let mut book = OwnWorkbook::read(bytes)?;
                let sheet = book.ids().get(sheet).and_then(|id| book.sheets.remove(id)).ok_or(ListError::Unreadable)?;
                Grid { locale: book.locale, styles: book.styles.unwrap_or_default(), cells: sheet.cell_data.unwrap_or_default() }.rows()
            }
        }
    }
}

pub(crate) fn is_workbook(bytes: &[u8]) -> bool {
    bytes.starts_with(ZIP_MARK)
}

pub(crate) fn text_rows(name: &str, bytes: &[u8]) -> Result<Rows, ListError> {
    if bytes.len() > MOST_BYTES {
        return Err(ListError::TooLarge);
    }
    if bytes.starts_with(OLD_OFFICE_MARK) || is_workbook(bytes) {
        return Err(ListError::Unreadable);
    }
    let is_tabbed = name.rsplit_once('.').is_some_and(|(_, ending)| ending.eq_ignore_ascii_case(TAB_ENDING));
    let text = decoded(bytes);
    bounded(if is_tabbed { rows_with(&text, Some('\t')) } else { rows_of(&text) })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PEOPLE: &str = "Họ tên,Tiền\r\n\"Nguyễn Văn A\",\"1,5 \"\"triệu\"\"\"\r\nTrần Thị B,\r\n";

    fn cells(rows: &[&[&str]]) -> Rows {
        rows.iter().map(|row| row.iter().map(|cell| (*cell).to_owned()).collect()).collect()
    }

    #[test]
    fn every_usual_encoding_gives_the_same_letters() {
        let wide = |pair: fn(u16) -> [u8; 2]| PEOPLE.encode_utf16().flat_map(pair).collect::<Vec<u8>>();
        let marked = |mark: &[u8], rest: Vec<u8>| [mark, &rest].concat();
        let all = [PEOPLE.as_bytes().to_vec(), marked(b"\xef\xbb\xbf", PEOPLE.into()), marked(b"\xff\xfe", wide(u16::to_le_bytes)), marked(b"\xfe\xff", wide(u16::to_be_bytes))];
        all.iter().for_each(|bytes| assert_eq!(decoded(bytes), PEOPLE));
        let plain: Vec<u8> = "a,b\nc,d\n".encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(decoded(&plain), "a,b\nc,d\n");
        assert_eq!(decoded(b"T\xean Ti\xea\xccn"), "Tên Tiền");
        assert_eq!(decoded("Tie\u{302}\u{300}n".as_bytes()), "Tiền");
    }

    #[test]
    fn rows_follow_quotes_and_the_likely_delimiter() {
        assert_eq!(rows_of(PEOPLE), cells(&[&["Họ tên", "Tiền"], &["Nguyễn Văn A", "1,5 \"triệu\""], &["Trần Thị B", ""]]));
        assert_eq!(rows_of("a;b\n1,5;2\n"), cells(&[&["a", "b"], &["1,5", "2"]]));
        assert_eq!(rows_of("a\tb\n1\t2"), cells(&[&["a", "b"], &["1", "2"]]));
        assert_eq!(rows_of("SEP=|\r\na,b|c\n"), cells(&[&["a,b", "c"]]));
        assert_eq!(rows_of("một cột\nhai"), cells(&[&["một cột"], &["hai"]]));
        assert_eq!(text_rows("a.tsv", b"a,b\nc,d\n"), Ok(cells(&[&["a,b"], &["c,d"]])));
        assert_eq!(rows_of("\"a\nb\",c\n\n\n"), cells(&[&["a\nb", "c"]]));
    }

    #[test]
    fn oversized_and_old_files_are_refused() {
        assert_eq!(text_rows("a.csv", "a\n".repeat(MOST_ROWS + 5).as_bytes()), Err(ListError::TooLarge));
        assert_eq!(text_rows("a.csv", format!("a{}", ",".repeat(MOST_COLUMNS + 5)).as_bytes()), Err(ListError::TooLarge));
        assert_eq!(text_rows("a.xls", OLD_OFFICE_MARK), Err(ListError::Unreadable));
    }

    #[test]
    fn own_sheets_give_the_shown_texts_of_the_chosen_sheet() {
        let people = json!({
            "0": { "0": { "v": "Tên" }, "1": { "v": "Ngày" }, "2": { "v": "Tiền" }, "3": { "v": "Tỉ lệ" } },
            "2": { "0": { "p": { "body": { "dataStream": "Nguyễn Văn A\r\n" } } }, "1": { "v": 46000, "t": 2, "s": "day" }, "2": { "v": 1500.5, "f": "=B2*2" }, "3": { "v": 1, "t": 3 }, "9": { "s": "day" } },
        });
        let sheets = json!({ "a": { "name": "Ẩn", "hidden": 1 }, "b": { "name": "Người nhận", "cellData": people }, "c": { "name": "Khác", "hidden": 0 } });
        let content = json!({ "kind": "sheet", "comments": [{ "id": "x" }], "workbook": { "locale": "viVN", "sheetOrder": ["a", "b", "c"], "styles": { "day": { "n": { "pattern": "dd/mm/yyyy" }, "tr": { "a": 90 } } }, "sheets": sheets } });
        let bytes = serde_json::to_vec(&content).unwrap();
        let book = Workbook::Own(&bytes);
        assert_eq!(book.sheets().unwrap(), ["Người nhận", "Khác"]);
        assert_eq!(book.rows(0).unwrap(), cells(&[&["Tên", "Ngày", "Tiền", "Tỉ lệ"], &["Nguyễn Văn A", "09/12/2025", "1500.5", "TRUE"]]));
        assert_eq!(book.rows(1).unwrap(), Rows::new());
        assert_eq!(book.rows(2), Err(ListError::Unreadable));
        assert_eq!(Workbook::Own(b"{}").rows(0), Err(ListError::Unreadable));
    }
}
