use crate::desk::menus::Line::{self, Do, Rule, Title};
use crate::text::Translator;
use crate::Act;
use chrono::{Datelike, Days, Local, NaiveDate};
use serde_json::{json, Value};

const WEEKDAYS: [&str; 7] = ["T2", "T3", "T4", "T5", "T6", "T7", "CN"];
const LIST: &[&[&str]] = &[&["Mục", "Mô tả"], &["Mục 1", ""], &["Mục 2", ""], &["Mục 3", ""]];
const MATRIX: &[&[&str]] = &[&["", "Tiêu chí 1", "Tiêu chí 2", "Tiêu chí 3"], &["Phương án A", "", "", ""], &["Phương án B", "", "", ""], &["Phương án C", "", "", ""]];
const QUOTE: &[&[&str]] = &[
    &["STT", "Hàng hoá, dịch vụ", "ĐVT", "Số lượng", "Đơn giá", "Thành tiền"],
    &["1", "", "", "", "", ""],
    &["2", "", "", "", "", ""],
    &["3", "", "", "", "", ""],
    &["", "Tổng cộng", "", "", "", ""],
];
const SCHEDULE: &[&[&str]] = &[&["Thứ", "Sáng", "Chiều", "Ghi chú"], &["Thứ Hai", "", "", ""], &["Thứ Ba", "", "", ""], &["Thứ Tư", "", "", ""], &["Thứ Năm", "", "", ""], &["Thứ Sáu", "", "", ""]];
const TASKS: &[&[&str]] = &[&["Công việc", "Người phụ trách", "Hạn", "Trạng thái"], &["", "", "", "Chưa bắt đầu"], &["", "", "", "Đang làm"], &["", "", "", "Hoàn thành"]];
const SIGN_OFF: &[&[&str]] = &[&["ĐẠI DIỆN BÊN A", "ĐẠI DIỆN BÊN B"], &["", ""], &["", ""], &["", ""]];

pub(super) const READY: &[Line] = &[
    Rule,
    Title("Bảng nhanh"),
    Do("Lịch tháng này", Act::DocPart, "table-calendar"),
    Do("Danh sách hai cột", Act::DocPart, "table-list"),
    Do("Ma trận so sánh", Act::DocPart, "table-matrix"),
    Do("Bảng báo giá", Act::DocPart, "table-quote"),
    Do("Lịch công tác tuần", Act::DocPart, "table-schedule"),
    Do("Theo dõi công việc", Act::DocPart, "table-tasks"),
    Do("Khối ký hai bên", Act::DocPart, "table-signoff"),
];

fn table(rows: &[Vec<String>], style: &str, headed: bool) -> Value {
    let cell = |line: usize, text: &String| {
        let words = if text.is_empty() { json!([]) } else { json!([{"type": "text", "text": text}]) };
        json!({"type": if headed && line == 0 { "tableHeader" } else { "tableCell" }, "content": [{"type": "paragraph", "content": words}]})
    };
    let row = |(line, row): (usize, &Vec<String>)| json!({"type": "tableRow", "content": row.iter().map(|text| cell(line, text)).collect::<Vec<_>>()});
    json!([{"type": "table", "attrs": {"tableStyle": style}, "content": rows.iter().enumerate().map(row).collect::<Vec<_>>()}])
}

fn calendar(today: NaiveDate) -> Vec<Vec<String>> {
    let first = today.with_day(1).unwrap_or(today);
    let length = first.checked_add_months(chrono::Months::new(1)).map_or(0, |next| (next - first).num_days());
    let days = (0..length as u64).filter_map(|day| first.checked_add_days(Days::new(day))).map(|date| date.day().to_string());
    let mut cells: Vec<String> = vec![String::new(); first.weekday().num_days_from_monday() as usize];
    cells.extend(days);
    cells.resize(cells.len().next_multiple_of(WEEKDAYS.len()), String::new());
    std::iter::once(WEEKDAYS.map(str::to_owned).to_vec()).chain(cells.chunks(WEEKDAYS.len()).map(<[String]>::to_vec)).collect()
}

pub(super) fn ready_table(name: &str, text: &Translator) -> Option<Value> {
    let (rows, style) = match name {
        "calendar" => return Some(table(&calendar(Local::now().date_naive()), "blue", true)),
        "list" => (LIST, "lines"),
        "matrix" => (MATRIX, "grid"),
        "quote" => (QUOTE, "report"),
        "schedule" => (SCHEDULE, "green"),
        "tasks" => (TASKS, "striped"),
        "signoff" => (SIGN_OFF, "plain"),
        _ => return None,
    };
    let rows: Vec<Vec<String>> = rows.iter().map(|row| row.iter().map(|&words| text.t(words)).collect()).collect();
    Some(table(&rows, style, name != "signoff"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_month_starts_under_its_weekday() {
        let rows = calendar(NaiveDate::from_ymd_opt(2026, 12, 25).unwrap());
        assert_eq!((rows.len(), rows[1][0].as_str(), rows[1][1].as_str(), rows[5][3].as_str(), rows[5][4].as_str()), (6, "", "1", "31", ""));
        assert_eq!(calendar(NaiveDate::from_ymd_opt(2027, 2, 9).unwrap()).len(), 5);
    }
}
