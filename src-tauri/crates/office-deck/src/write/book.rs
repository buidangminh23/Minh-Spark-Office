use crate::error::DeckError;
use crate::js;
use crate::package::{Package, CONTENT_TYPES};
use crate::rels::{rels_path, Rels, HEADER};
use crate::xml::escape;

use super::page::OFFICE;

const MAIN: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const KINDS: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const WORKBOOK: &str = "xl/workbook.xml";
const LETTERS: usize = 26;

pub enum Cell {
    Empty,
    Text(String),
    Number(f64),
}

pub struct Column {
    pub name: String,
    pub cells: Vec<Cell>,
}

pub fn letters(mut column: usize) -> String {
    let mut name = String::new();
    loop {
        name.insert(0, char::from(b'A' + (column % LETTERS) as u8));
        if column < LETTERS {
            return name;
        }
        column = column / LETTERS - 1;
    }
}

pub fn range(column: usize, count: usize) -> String {
    let letters = letters(column);
    format!("Sheet1!${letters}$2:${letters}${}", count.max(1) + 1)
}

fn cell_xml(place: &str, cell: &Cell) -> String {
    match cell {
        Cell::Empty => String::new(),
        Cell::Text(text) => {
            let space = if text.trim() == text { "" } else { " xml:space=\"preserve\"" };
            format!("<c r=\"{place}\" t=\"inlineStr\"><is><t{space}>{}</t></is></c>", escape(text))
        }
        Cell::Number(number) => format!("<c r=\"{place}\"><v>{}</v></c>", js::text_of(*number)),
    }
}

fn sheet(columns: &[Column]) -> String {
    let depth = columns.iter().map(|column| column.cells.len()).max().unwrap_or(0);
    let names: String = columns.iter().enumerate().filter(|(_, column)| !column.name.is_empty()).map(|(index, column)| cell_xml(&format!("{}1", letters(index)), &Cell::Text(column.name.clone()))).collect();
    let mut rows = format!("<row r=\"1\">{names}</row>");
    for row in 0..depth {
        let cells: String = columns.iter().enumerate().filter_map(|(index, column)| Some(cell_xml(&format!("{}{}", letters(index), row + 2), column.cells.get(row)?))).collect();
        rows += &format!("<row r=\"{}\">{cells}</row>", row + 2);
    }
    format!("{HEADER}<worksheet xmlns=\"{MAIN}\"><sheetData>{rows}</sheetData></worksheet>")
}

pub fn workbook(columns: &[Column]) -> Result<Vec<u8>, DeckError> {
    let mut package = Package::default();
    let mut rels = Rels::default();
    rels.add(&format!("{OFFICE}/officeDocument"), WORKBOOK);
    package.put("_rels/.rels", rels.xml());
    let mut rels = Rels::default();
    let id = rels.add(&format!("{OFFICE}/worksheet"), "worksheets/sheet1.xml");
    package.put(rels_path(WORKBOOK), rels.xml());
    package.put(WORKBOOK, format!("{HEADER}<workbook xmlns=\"{MAIN}\" xmlns:r=\"{OFFICE}\"><sheets><sheet name=\"Sheet1\" sheetId=\"1\" r:id=\"{id}\"/></sheets></workbook>"));
    package.put("xl/worksheets/sheet1.xml", sheet(columns));
    package.put(CONTENT_TYPES, format!("{HEADER}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/{WORKBOOK}\" ContentType=\"{KINDS}.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\"{KINDS}.worksheet+xml\"/></Types>"));
    package.save()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_are_named_like_a_spreadsheet() {
        assert_eq!([0, 25, 26, 701, 702].map(letters), ["A", "Z", "AA", "ZZ", "AAA"]);
        assert_eq!(range(1, 3), "Sheet1!$B$2:$B$4");
        let columns = [Column { name: String::new(), cells: vec![Cell::Text("a & b".to_owned())] }, Column { name: "N".to_owned(), cells: vec![Cell::Number(1.5)] }];
        assert!(sheet(&columns).contains("<row r=\"2\"><c r=\"A2\" t=\"inlineStr\"><is><t>a &amp; b</t></is></c><c r=\"B2\"><v>1.5</v></c></row>"));
    }
}
