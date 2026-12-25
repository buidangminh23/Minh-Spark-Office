use super::lists::{shown_or_all, Grid, GridCell, ListError, MOST_COLUMNS, MOST_ROWS};
use office_deck::xml::{decode_bytes, parse, parse_bytes, Node};
use serde_json::{json, Value as Json};
use std::collections::BTreeMap;
use std::io::{Cursor, Read};
use zip::ZipArchive;

const LARGEST_PART: u64 = 64 * 1024 * 1024;
const USUAL_BOOK: &str = "xl/workbook.xml";
const DAYS_FROM_1904: f64 = 1462.0;
const LETTERS: u32 = 26;
const FORMATS: [(u32, &str); 23] = [
    (1, "0"),
    (2, "0.00"),
    (3, "#,##0"),
    (4, "#,##0.00"),
    (9, "0%"),
    (10, "0.00%"),
    (11, "0.00E+00"),
    (12, "# ?/?"),
    (13, "# ??/??"),
    (14, "dd/mm/yyyy"),
    (15, "d-mmm-yy"),
    (16, "d-mmm"),
    (17, "mmm-yy"),
    (18, "h:mm AM/PM"),
    (19, "h:mm:ss AM/PM"),
    (20, "h:mm"),
    (21, "h:mm:ss"),
    (22, "dd/mm/yyyy h:mm"),
    (37, "#,##0"),
    (39, "#,##0.00"),
    (45, "mm:ss"),
    (46, "[h]:mm:ss"),
    (49, "@"),
];

#[derive(Clone)]
struct SheetPart {
    name: String,
    path: String,
    hidden: bool,
}

pub(super) struct Package<'a> {
    archive: ZipArchive<Cursor<&'a [u8]>>,
    sheets: Vec<SheetPart>,
    strings: Option<String>,
    styles: Option<String>,
    from_1904: bool,
}

fn inside<'a>(node: &'a Node, name: &'a str) -> impl Iterator<Item = &'a Node> {
    node.children.iter().filter(move |child| child.local() == name)
}

fn local_attr<'a>(node: &'a Node, name: &str) -> Option<&'a str> {
    node.attrs.iter().find(|(key, _)| key.rsplit(':').next() == Some(name)).map(|(_, value)| value.as_str())
}

fn resolved(folder: &str, target: &str) -> String {
    if let Some(whole) = target.strip_prefix('/') {
        return whole.to_owned();
    }
    let mut parts: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    for part in target.split('/') {
        match part {
            ".." => drop(parts.pop()),
            "." | "" => {}
            part => parts.push(part),
        }
    }
    parts.join("/")
}

struct Link {
    id: String,
    kind: String,
    path: String,
}

fn links(tree: &Node, folder: &str) -> Vec<Link> {
    let all = tree.children.iter().flat_map(|root| inside(root, "Relationship")).filter(|link| link.attr("TargetMode") != Some("External"));
    let read = |link: &Node| {
        let kind = link.attr("Type")?.rsplit('/').next()?.to_owned();
        Some(Link { id: link.attr("Id")?.to_owned(), kind, path: resolved(folder, link.attr("Target")?) })
    };
    all.filter_map(read).collect()
}

fn part(archive: &mut ZipArchive<Cursor<&[u8]>>, path: &str) -> Result<Vec<u8>, ListError> {
    let file = archive.by_name(path).map_err(|_| ListError::Unreadable)?;
    let mut bytes = Vec::new();
    file.take(LARGEST_PART + 1).read_to_end(&mut bytes).map_err(|_| ListError::Unreadable)?;
    if bytes.len() as u64 > LARGEST_PART { Err(ListError::TooLarge) } else { Ok(bytes) }
}

fn tree(archive: &mut ZipArchive<Cursor<&[u8]>>, path: &str) -> Result<Node, ListError> {
    parse_bytes(&part(archive, path)?).map_err(|_| ListError::Unreadable)
}

fn links_of(archive: &mut ZipArchive<Cursor<&[u8]>>, path: &str) -> Vec<Link> {
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
    let beside = resolved(folder, &format!("_rels/{name}.rels"));
    tree(archive, &beside).map(|tree| links(&tree, folder)).unwrap_or_default()
}

fn pieces<'a>(xml: &'a str, name: &str) -> impl Iterator<Item = &'a str> {
    let (opening, closing) = (format!("<{name}"), format!("</{name}>"));
    let mut rest = xml;
    std::iter::from_fn(move || loop {
        rest = &rest[rest.find(&opening)?..];
        if !rest[opening.len()..].starts_with([' ', '>', '/', '\t', '\r', '\n']) {
            rest = &rest[opening.len()..];
            continue;
        }
        let tag = rest.find('>')?;
        let end = if rest[..tag].ends_with('/') { tag + 1 } else { tag + rest[tag..].find(&closing)? + closing.len() };
        let (piece, after) = rest.split_at(end);
        rest = after;
        return Some(piece);
    })
}

fn prefix_of(xml: &str, name: &str) -> String {
    let around = xml.find(&format!(":{name}")).and_then(|at| Some(&xml[xml[..at].rfind('<')? + 1..=at]));
    let is_plain = xml.contains(&format!("<{name}"));
    around.filter(|prefix| !is_plain && prefix.len() < 16).unwrap_or_default().to_owned()
}

fn words(node: &Node) -> String {
    let own = inside(node, "t").map(|text| text.text.as_str());
    let runs = inside(node, "r").flat_map(|run| inside(run, "t")).map(|text| text.text.as_str());
    own.chain(runs).collect()
}

fn shared_strings(xml: &str) -> Vec<String> {
    let name = format!("{}si", prefix_of(xml, "sst"));
    pieces(xml, &name).map(|piece| parse(piece).ok().and_then(|tree| tree.children.first().map(words)).unwrap_or_default()).collect()
}

fn is_time(pattern: &str) -> bool {
    let mut quoted = false;
    let mut bracketed = false;
    pattern.chars().any(|letter| {
        match letter {
            '"' => quoted = !quoted,
            '[' => bracketed = true,
            ']' => bracketed = false,
            _ => return !quoted && !bracketed && matches!(letter.to_ascii_lowercase(), 'd' | 'm' | 'y' | 'h' | 's'),
        }
        false
    })
}

fn patterns(styles: &Node) -> Vec<Option<String>> {
    let Some(root) = styles.children.first() else { return Vec::new() };
    let own: BTreeMap<u32, &str> = inside(root, "numFmts").flat_map(|all| inside(all, "numFmt")).filter_map(|format| Some((format.attr("numFmtId")?.parse().ok()?, format.attr("formatCode")?))).collect();
    let usual = |id: u32| FORMATS.iter().find(|format| format.0 == id).map(|format| format.1);
    let of = |look: &Node| {
        let id = look.attr("numFmtId")?.parse().ok()?;
        own.get(&id).copied().or_else(|| usual(id)).map(str::to_owned)
    };
    inside(root, "cellXfs").flat_map(|all| inside(all, "xf")).map(of).collect()
}

fn column_of(name: &str) -> Option<u32> {
    let letters = name.chars().take_while(char::is_ascii_alphabetic);
    let count = letters.take(4).fold(0, |count, letter| count * LETTERS + (letter.to_ascii_uppercase() as u32 - 'A' as u32 + 1));
    count.checked_sub(1)
}

struct Reader {
    strings: Vec<String>,
    patterns: Vec<Option<String>>,
    from_1904: bool,
}

impl Reader {
    fn number(&self, text: &str, look: usize) -> Json {
        let Ok(number) = text.trim().parse::<f64>() else { return json!(text) };
        let is_moved = self.from_1904 && self.patterns.get(look).and_then(Option::as_deref).is_some_and(is_time);
        json!(if is_moved { number + DAYS_FROM_1904 } else { number })
    }

    fn cell(&self, node: &Node) -> Option<GridCell> {
        let raw = inside(node, "v").next().map(|value| value.text.as_str());
        let look = node.attr("s").and_then(|look| look.parse::<usize>().ok()).unwrap_or_default();
        let (v, t) = match node.attr("t").unwrap_or("n") {
            "s" => (json!(self.strings.get(raw?.trim().parse::<usize>().ok()?)?), 1),
            "inlineStr" => (json!(inside(node, "is").next().map(words)?), 1),
            "b" => (json!(u8::from(raw?.trim() == "1")), 3),
            "n" => (self.number(raw?, look), 2),
            _ => (json!(raw?), 1),
        };
        let t = if t == 2 && v.is_string() { 1 } else { t };
        (v != "").then(|| GridCell { v, t: Some(t), s: json!(look.to_string()), p: Json::Null })
    }

    fn row(&self, piece: &str) -> Result<BTreeMap<u32, Option<GridCell>>, ListError> {
        let tree = parse(piece).map_err(|_| ListError::Unreadable)?;
        let mut cells = BTreeMap::new();
        let mut next = 0;
        for node in tree.children.iter().flat_map(|row| inside(row, "c")) {
            let column = node.attr("r").and_then(column_of).unwrap_or(next);
            next = column.saturating_add(1);
            let Some(cell) = self.cell(node) else { continue };
            if column as usize >= MOST_COLUMNS {
                return Err(ListError::TooLarge);
            }
            cells.insert(column, Some(cell));
        }
        Ok(cells)
    }

    fn grid(self, xml: &str) -> Result<Grid, ListError> {
        let name = format!("{}row", prefix_of(xml, "sheetData"));
        let mut cells = BTreeMap::new();
        for piece in pieces(xml, &name) {
            let row = self.row(piece)?;
            if row.is_empty() {
                continue;
            }
            if cells.len() == MOST_ROWS {
                return Err(ListError::TooLarge);
            }
            cells.insert(cells.len() as u32, Some(row));
        }
        let styles = self.patterns.into_iter().enumerate().filter_map(|(at, pattern)| Some((at.to_string(), json!({ "n": { "pattern": pattern? } })))).collect();
        Ok(Grid { locale: Json::Null, styles, cells })
    }
}

impl<'a> Package<'a> {
    pub(super) fn open(bytes: &'a [u8]) -> Result<Self, ListError> {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).map_err(|_| ListError::Unreadable)?;
        let book = tree(&mut archive, "_rels/.rels").ok().and_then(|tree| links(&tree, "").into_iter().find(|link| link.kind == "officeDocument"));
        let book = book.map_or_else(|| USUAL_BOOK.to_owned(), |link| link.path);
        let links = links_of(&mut archive, &book);
        let tree = tree(&mut archive, &book)?;
        let root = tree.children.first().ok_or(ListError::Unreadable)?;
        let read = |sheet: &Node| {
            let id = local_attr(sheet, "id")?;
            let link = links.iter().find(|link| link.id == id && link.kind == "worksheet")?;
            Some(SheetPart { name: sheet.attr("name")?.to_owned(), path: link.path.clone(), hidden: !matches!(sheet.attr("state"), None | Some("visible")) })
        };
        let sheets = inside(root, "sheets").flat_map(|all| inside(all, "sheet")).filter_map(read).collect();
        let path = |kind: &str| links.iter().find(|link| link.kind == kind).map(|link| link.path.clone());
        let from_1904 = inside(root, "workbookPr").any(|settings| settings.is_on("date1904"));
        Ok(Self { archive, sheets: shown_or_all(sheets, |sheet: &SheetPart| !sheet.hidden), strings: path("sharedStrings"), styles: path("styles"), from_1904 })
    }

    pub(super) fn names(self) -> Result<Vec<String>, ListError> {
        Ok(self.sheets.into_iter().map(|sheet| sheet.name).collect())
    }

    pub(super) fn grid(mut self, sheet: usize) -> Result<Grid, ListError> {
        let path = self.sheets.get(sheet).ok_or(ListError::Unreadable)?.path.clone();
        let strings = self.strings.take().map(|path| part(&mut self.archive, &path)).transpose()?;
        let strings = strings.map(|bytes| shared_strings(&decode_bytes(&bytes))).unwrap_or_default();
        let patterns = self.styles.take().map(|path| tree(&mut self.archive, &path)).transpose()?.map(|tree| patterns(&tree)).unwrap_or_default();
        let xml = decode_bytes(&part(&mut self.archive, &path)?);
        Reader { strings, patterns, from_1904: self.from_1904 }.grid(&xml)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::super::lists::{Rows, Workbook};
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    const RELATIONS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
    const SHEET: &str = r#"<x:worksheet><x:sheetData><x:row r="1"><x:c r="A1" t="s"><x:v>0</x:v></x:c><x:c r="B1" t="inlineStr"><x:is><x:t>Ngày</x:t></x:is></x:c><x:c r="D1" t="str"><x:v>Tiền</x:v></x:c></x:row><x:row r="2" /><x:row r="9"><x:c t="s"><x:v>1</x:v></x:c><x:c s="1"><x:v>46000</x:v></x:c><x:c s="2"/><x:c s="2"><x:v>1200000</x:v></x:c><x:c t="b"><x:v>1</x:v></x:c><x:c><x:v>7.25</x:v></x:c></x:row></x:sheetData><x:rowBreaks/></x:worksheet>"#;

    pub(crate) fn package(parts: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        for (path, xml) in parts {
            writer.start_file(*path, SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)).unwrap();
            writer.write_all(xml.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    pub(crate) fn excel(sheet: &str, settings: &str) -> Vec<u8> {
        let link = |id: &str, kind: &str, target: &str| format!(r#"<Relationship Id="{id}" Type="{RELATIONS}/{kind}" Target="{target}"/>"#);
        let start = format!("<Relationships>{}</Relationships>", link("r1", "officeDocument", "/xl/workbook.xml"));
        let all = [link("r1", "worksheet", "worksheets/hidden.xml"), link("r2", "worksheet", "worksheets/people.xml"), link("r3", "styles", "styles.xml"), link("r4", "sharedStrings", "sharedStrings.xml")];
        let book = format!(r#"<workbook>{settings}<sheets><sheet name="Ẩn" state="hidden" r:id="r1"/><sheet name="Người nhận" r:id="r2"/></sheets></workbook>"#);
        package(&[
            ("_rels/.rels", &start),
            ("xl/workbook.xml", &book),
            ("xl/_rels/workbook.xml.rels", &format!("<Relationships>{}</Relationships>", all.concat())),
            ("xl/worksheets/people.xml", sheet),
            ("xl/styles.xml", r##"<styleSheet><numFmts><numFmt numFmtId="164" formatCode="#,##0 &quot;đ&quot;"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>"##),
            ("xl/sharedStrings.xml", "<sst><si><t>Họ tên</t></si><si><r><t>Nguyễn </t></r><r><t>Văn &amp; A</t></r><rPh><t>x</t></rPh></si></sst>"),
        ])
    }

    #[test]
    fn a_workbook_gives_the_shown_texts_of_the_first_visible_sheet() {
        let bytes = excel(SHEET, "");
        assert_eq!(Workbook::Excel(&bytes).sheets().unwrap(), ["Người nhận"]);
        let wanted: Rows = [["Họ tên", "Ngày", "", "Tiền", "", ""], ["Nguyễn Văn & A", "09/12/2025", "", "1.200.000 đ", "TRUE", "7.25"]].iter().map(|row| row.map(str::to_owned).to_vec()).collect();
        assert_eq!(Workbook::Excel(&bytes).rows(0).unwrap(), wanted);
    }

    #[test]
    fn dates_counted_from_1904_are_moved() {
        let sheet = r#"<worksheet><sheetData><row><c s="1"><v>44538</v></c><c><v>44538</v></c></row></sheetData></worksheet>"#;
        let bytes = excel(sheet, r#"<workbookPr date1904="1"/>"#);
        assert_eq!(Workbook::Excel(&bytes).rows(0).unwrap(), [["09/12/2025", "44538"]]);
    }

    #[test]
    fn damaged_and_oversized_workbooks_are_refused() {
        let wide = r#"<worksheet><sheetData><row><c r="ZZZ1"><v>1</v></c></row></sheetData></worksheet>"#;
        assert_eq!(Workbook::Excel(&excel(wide, "")).rows(0), Err(ListError::TooLarge));
        let long = format!("<worksheet><sheetData>{}</sheetData></worksheet>", "<row><c><v>1</v></c></row>".repeat(MOST_ROWS + 1));
        assert_eq!(Workbook::Excel(&excel(&long, "")).rows(0), Err(ListError::TooLarge));
        for bytes in [&b"PK\x03\x04"[..], b"", &package(&[("a.xml", "<a/>")])] {
            assert_eq!(Workbook::Excel(bytes).rows(0), Err(ListError::Unreadable));
        }
        assert_eq!(Workbook::Excel(&excel(SHEET, "")).rows(5), Err(ListError::Unreadable));
    }
}
