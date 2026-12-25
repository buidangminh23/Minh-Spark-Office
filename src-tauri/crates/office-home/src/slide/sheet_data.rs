use crate::text::Translator;
use office_sheet::{cell_name, Area, Document, Opened, Sheet, Value};
use office_slide::{LinkedData, Series};

const MOST_CELLS: u32 = 10_000;
const GROUP: usize = 3;
const NOT_A_BOOK: &str = "Tệp đã chọn không phải sổ tính 23 Sheets hoặc chưa có nội dung.";

fn ungrouped(text: &str, mark: char) -> Option<String> {
    let parts: Vec<&str> = text.split(mark).collect();
    let is_number = |part: &&str| !part.is_empty() && part.bytes().all(|letter| letter.is_ascii_digit());
    (parts.iter().all(is_number) && parts[1..].iter().all(|part| part.len() == GROUP)).then(|| parts.concat())
}

fn is_grouped_once(whole: &str, rest: &str) -> bool {
    (1..=GROUP).contains(&whole.len()) && !whole.starts_with('0') && rest.len() == GROUP
}

fn plain_number(body: &str) -> Option<String> {
    match (body.rfind('.'), body.rfind(',')) {
        (Some(dot), Some(comma)) => {
            let (at, mark) = if dot > comma { (dot, ',') } else { (comma, '.') };
            Some(format!("{}.{}", ungrouped(&body[..at], mark)?, &body[at + 1..]))
        }
        (None, None) => Some(body.to_owned()),
        (dot, _) => {
            let mark = if dot.is_some() { '.' } else { ',' };
            let (whole, rest) = body.split_once(mark)?;
            if rest.contains(mark) || (mark == ',' && is_grouped_once(whole, rest)) { ungrouped(body, mark) } else { Some(format!("0{whole}.{rest}")) }
        }
    }
}

fn text_number(text: &str) -> Option<f64> {
    let compact: String = text.chars().filter(|letter| !letter.is_whitespace()).collect();
    let body = compact.trim_start_matches(['+', '-']);
    let is_figure = body.bytes().any(|letter| letter.is_ascii_digit()) && body.bytes().all(|letter| letter.is_ascii_digit() || matches!(letter, b'.' | b','));
    if !is_figure || compact.len() > body.len() + 1 {
        return None;
    }
    let value: f64 = plain_number(body)?.parse().ok()?;
    Some(if compact.starts_with('-') { -value } else { value })
}

pub(super) fn book_of(bytes: Option<Vec<u8>>) -> Result<Document, &'static str> {
    match bytes.map(|bytes| Document::open(&bytes)) {
        Some(Ok(Opened::Ready(document))) => Ok(*document),
        _ => Err(NOT_A_BOOK),
    }
}

pub(super) fn split_range(range: &str) -> (Option<String>, &str) {
    let Some((name, cells)) = range.rsplit_once('!') else { return (None, range) };
    let bare = name.trim();
    let quoted = bare.strip_prefix('\'').and_then(|name| name.strip_suffix('\'')).map(|name| name.replace("''", "'"));
    (Some(quoted.unwrap_or_else(|| bare.to_owned())), cells)
}

pub(super) fn range_label(name: &str, area: Area) -> String {
    let is_plain = name.bytes().all(|letter| letter.is_ascii_alphanumeric() || letter == b'_');
    if is_plain { format!("{name}!{}", area.label()) } else { format!("'{}'!{}", name.replace('\'', "''"), area.label()) }
}

pub(super) struct Grid<'a> {
    pub text: &'a Translator,
    pub book: &'a Document,
    pub sheet: &'a Sheet,
    pub area: Area,
}

impl Grid<'_> {
    pub fn area_of(text: &Translator, range: &str, sheet: &str) -> Result<Area, String> {
        let (name, cells) = split_range(range.trim());
        if name.is_some_and(|name| name != sheet) {
            return Err(text.t("Chỉ nhập vùng ô (ví dụ B2:E7); chọn trang tính ở ô phía trên."));
        }
        let area = Area::parse(cells).ok_or_else(|| text.fill("Vùng “{0}” không hợp lệ (ví dụ đúng: A1:D5).", &[cells]))?;
        if area.rows().saturating_mul(area.columns()) > MOST_CELLS {
            return Err(text.fill("Vùng dữ liệu quá lớn (tối đa {0} ô).", &[&MOST_CELLS.to_string()]));
        }
        Ok(area)
    }

    fn shown(&self, row: u32, column: u32) -> String {
        self.book.shown_at(&self.sheet.id, row, column).text.trim().to_owned()
    }

    fn number(&self, row: u32, column: u32) -> Result<f64, String> {
        let found = match self.book.value_at(&self.sheet.id, row, column) {
            Value::Empty => Some(0.0),
            Value::Number(value) => Some(value),
            Value::Text(text) if text.is_empty() => Some(0.0),
            Value::Text(text) => text_number(&text),
            Value::Boolean(_) => None,
        };
        found.ok_or_else(|| self.text.fill("Ô {0} chứa “{1}” không phải là số nên không vẽ được biểu đồ.", &[&cell_name(row, column), &self.shown(row, column)]))
    }

    pub fn table(&self) -> LinkedData {
        LinkedData::Table((self.area.top..=self.area.bottom).map(|row| (self.area.left..=self.area.right).map(|column| self.shown(row, column)).collect()).collect())
    }

    pub fn chart(&self) -> Result<LinkedData, String> {
        let Area { top, left, bottom, right } = self.area;
        if top == bottom || left == right {
            return Err(self.text.t("Vùng dữ liệu biểu đồ cần ít nhất 2 hàng và 2 cột: hàng đầu là tên chuỗi, cột đầu là nhãn."));
        }
        let line = |column: u32| {
            let name = Some(self.shown(top, column)).filter(|name| !name.is_empty()).unwrap_or_else(|| self.text.fill("Chuỗi {0}", &[&(column - left).to_string()]));
            Ok(Series { name, values: (top + 1..=bottom).map(|row| self.number(row, column)).collect::<Result<_, String>>()? })
        };
        Ok(LinkedData::Chart { categories: (top + 1..=bottom).map(|row| self.shown(row, left)).collect(), series: (left + 1..=right).map(line).collect::<Result<_, String>>()? })
    }
}

#[cfg(test)]
mod tests {
    use super::{range_label, split_range, text_number};
    use office_sheet::Area;

    #[test]
    fn numbers_written_as_text_are_understood() {
        let cases = [("1.234,5", 1234.5), ("1,234.5", 1234.5), ("12,5", 12.5), ("1,234", 1234.0), ("0,234", 0.234), ("1.234", 1.234), ("1.234.567", 1_234_567.0), ("- 7", -7.0), (",5", 0.5), ("+3", 3.0)];
        for (text, value) in cases {
            assert_eq!(text_number(text), Some(value), "{text}");
        }
        for text in ["", "abc", "1,23,4", "12%", "--1", ".", "1.2,3.4"] {
            assert_eq!(text_number(text), None, "{text}");
        }
    }

    #[test]
    fn a_range_keeps_the_name_of_its_sheet() {
        let area = Area::new(0, 0, 4, 3);
        assert_eq!(range_label("Q1", area), "Q1!A1:D5");
        let label = range_label("Quý 1's", area);
        assert_eq!(label, "'Quý 1''s'!A1:D5");
        assert_eq!(split_range(&label), (Some("Quý 1's".to_owned()), "A1:D5"));
        assert_eq!(split_range("B2"), (None, "B2"));
    }
}
