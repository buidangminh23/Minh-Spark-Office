use super::story::Story;
use super::xml::{escaped, HEADER};
use super::Part;
use crate::clip::text_of;
use crate::node::{Kind, Node};
use crate::tables::Grid;
use std::sync::Arc;

const SHEET: &str = "Bảng";
const MOST_DIGITS: usize = 15;
const GROUP: usize = 3;
const WIDTHS: (usize, usize) = (8, 48);
const ALPHABET: usize = 26;
const MOST_LETTERS: usize = 32_767;
const RELATIONS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006";
const TYPE: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const STYLES: &str = "<fonts count=\"2\"><font><sz val=\"11\"/><name val=\"Calibri\"/></font><font><b/><sz val=\"11\"/><name val=\"Calibri\"/></font></fonts><fills count=\"2\"><fill><patternFill patternType=\"none\"/></fill><fill><patternFill patternType=\"gray125\"/></fill></fills><borders count=\"2\"><border/><border><left style=\"thin\"/><right style=\"thin\"/><top style=\"thin\"/><bottom style=\"thin\"/></border></borders><cellStyleXfs count=\"1\"><xf/></cellStyleXfs><cellXfs count=\"3\"><xf xfId=\"0\"/><xf xfId=\"0\" borderId=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf><xf xfId=\"0\" fontId=\"1\" borderId=\"1\" applyFont=\"1\" applyBorder=\"1\" applyAlignment=\"1\"><alignment vertical=\"top\" wrapText=\"1\"/></xf></cellXfs>";

fn tables(nodes: &[Arc<Node>], found: &mut Vec<Arc<Node>>) {
    for node in nodes {
        if node.kind == Kind::Table {
            found.push(node.clone());
        } else {
            tables(node.children(), found);
        }
    }
}

fn words(table: &Node, grid: &Grid, (row, column): (usize, usize)) -> String {
    let own = grid.covering(row, column).filter(|spot| (spot.row, spot.column) == (row, column));
    let cell = own.and_then(|spot| table.children().get(spot.row)?.children().get(spot.index));
    cell.map(|cell| text_of(cell.children(), "\n").replace(crate::inline::OBJECT, "").trim().to_owned()).unwrap_or_default()
}

fn found(story: &Story) -> Vec<Arc<Node>> {
    let mut found = Vec::new();
    tables(&story.flat.blocks, &mut found);
    found
}

fn field(text: &str) -> String {
    if text.contains(['"', ',', '\n', '\r']) { format!("\"{}\"", text.replace('"', "\"\"")) } else { text.to_owned() }
}

pub(super) fn csv(story: &Story) -> Vec<Vec<u8>> {
    let file = |table: &Arc<Node>| {
        let grid = Grid::of(table);
        let line = |row: usize| (0..grid.columns).map(|column| field(&words(table, &grid, (row, column)))).collect::<Vec<_>>().join(",") + "\r\n";
        format!("\u{feff}{}", (0..grid.rows).map(line).collect::<String>()).into_bytes()
    };
    found(story).iter().map(file).collect()
}

fn is_grouped(whole: &str) -> bool {
    let mut groups = whole.split('.');
    groups.next().is_some_and(|first| (1..=GROUP).contains(&first.len())) && groups.all(|group| group.len() == GROUP)
}

pub(super) fn number(text: &str) -> Option<String> {
    let (sign, body) = text.strip_prefix('-').map_or(("", text), |body| ("-", body));
    let digits = body.bytes().filter(u8::is_ascii_digit).count();
    if digits == 0 || digits > MOST_DIGITS || !body.bytes().all(|byte| byte.is_ascii_digit() || matches!(byte, b'.' | b',')) {
        return None;
    }
    let (whole, share) = match body.split_once(',') {
        Some((whole, share)) => (whole, Some(share)),
        None if body.matches('.').count() == 1 && !is_grouped(body) => body.split_once('.').map(|(whole, share)| (whole, Some(share)))?,
        None => (body, None),
    };
    let is_whole = if whole.contains('.') { is_grouped(whole) } else { !whole.is_empty() };
    let is_share = share.is_none_or(|share| !share.is_empty() && share.bytes().all(|byte| byte.is_ascii_digit()));
    let whole = whole.replace('.', "");
    let has_lead = whole.len() > 1 && whole.starts_with('0');
    (is_whole && is_share && !has_lead).then(|| share.map_or_else(|| format!("{sign}{whole}"), |share| format!("{sign}{whole}.{share}")))
}

fn column_name(mut column: usize) -> String {
    let mut name = Vec::new();
    loop {
        name.push(char::from(b'A' + (column % ALPHABET) as u8));
        if column < ALPHABET {
            break;
        }
        column = column / ALPHABET - 1;
    }
    name.iter().rev().collect()
}

fn sheet(table: &Node) -> String {
    let grid = Grid::of(table);
    let cells: Vec<Vec<String>> = (0..grid.rows).map(|row| (0..grid.columns).map(|column| words(table, &grid, (row, column))).collect()).collect();
    let cell = |(row, column): (usize, usize)| {
        let (place, text) = (format!("{}{}", column_name(column), row + 1), &cells[row][column]);
        let head = grid.covering(row, column).and_then(|spot| table.children().get(spot.row)?.children().get(spot.index)).is_some_and(|cell| cell.kind == Kind::HeaderCell);
        let style = if head { 2 } else { 1 };
        match number(text) {
            _ if text.is_empty() => format!("<c r=\"{place}\" s=\"{style}\"/>"),
            Some(number) => format!("<c r=\"{place}\" s=\"{style}\"><v>{number}</v></c>"),
            None => format!("<c r=\"{place}\" s=\"{style}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>", escaped(&text.chars().take(MOST_LETTERS).collect::<String>())),
        }
    };
    let rows: String = (0..grid.rows).map(|row| format!("<row r=\"{}\">{}</row>", row + 1, (0..grid.columns).map(|column| cell((row, column))).collect::<String>())).collect();
    let longest = |column: usize| cells.iter().flat_map(|row| row[column].lines()).map(|line| line.chars().count()).max().unwrap_or_default();
    let columns: String = (0..grid.columns).map(|column| format!("<col min=\"{0}\" max=\"{0}\" width=\"{1}\" customWidth=\"1\"/>", column + 1, (longest(column) + 2).clamp(WIDTHS.0, WIDTHS.1))).collect();
    let merged: Vec<String> = grid.spots.iter().filter(|spot| spot.rows * spot.columns > 1).map(|spot| format!("<mergeCell ref=\"{}{}:{}{}\"/>", column_name(spot.column), spot.row + 1, column_name(spot.column + spot.columns - 1), spot.row + spot.rows)).collect();
    let merges = if merged.is_empty() { String::new() } else { format!("<mergeCells count=\"{}\">{}</mergeCells>", merged.len(), merged.concat()) };
    format!("{HEADER}<worksheet xmlns=\"{MAIN}\"><cols>{columns}</cols><sheetData>{rows}</sheetData>{merges}</worksheet>")
}

fn fixed(count: usize) -> Vec<(&'static str, String)> {
    let each = |line: &dyn Fn(usize) -> String| (1..=count).map(line).collect::<String>();
    let kinds = each(&|index| format!("<Override PartName=\"/xl/worksheets/sheet{index}.xml\" ContentType=\"{TYPE}.worksheet+xml\"/>"));
    let sheets = each(&|index| format!("<sheet name=\"{SHEET} {index}\" sheetId=\"{index}\" r:id=\"rId{index}\"/>"));
    let links = each(&|index| format!("<Relationship Id=\"rId{index}\" Type=\"{RELATIONS}/worksheet\" Target=\"worksheets/sheet{index}.xml\"/>"));
    vec![
        ("[Content_Types].xml", format!("{HEADER}<Types xmlns=\"{PACKAGE}/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/xl/workbook.xml\" ContentType=\"{TYPE}.sheet.main+xml\"/><Override PartName=\"/xl/styles.xml\" ContentType=\"{TYPE}.styles+xml\"/>{kinds}</Types>")),
        ("_rels/.rels", format!("{HEADER}<Relationships xmlns=\"{PACKAGE}/relationships\"><Relationship Id=\"rId1\" Type=\"{RELATIONS}/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>")),
        ("xl/workbook.xml", format!("{HEADER}<workbook xmlns=\"{MAIN}\" xmlns:r=\"{RELATIONS}\"><sheets>{sheets}</sheets></workbook>")),
        ("xl/_rels/workbook.xml.rels", format!("{HEADER}<Relationships xmlns=\"{PACKAGE}/relationships\">{links}<Relationship Id=\"rId{}\" Type=\"{RELATIONS}/styles\" Target=\"styles.xml\"/></Relationships>", count + 1)),
        ("xl/styles.xml", format!("{HEADER}<styleSheet xmlns=\"{MAIN}\">{STYLES}</styleSheet>")),
    ]
}

pub(super) fn workbook(story: &Story) -> Vec<Part> {
    let sheets: Vec<String> = found(story).iter().map(|table| sheet(table)).collect();
    if sheets.is_empty() {
        return Vec::new();
    }
    let mut parts: Vec<Part> = fixed(sheets.len()).into_iter().map(|(path, text)| (path.to_owned(), text.into_bytes())).collect();
    parts.extend(sheets.into_iter().zip(1..).map(|(sheet, index)| (format!("xl/worksheets/sheet{index}.xml"), sheet.into_bytes())));
    parts
}
