use chrono::{DateTime, Datelike, Local, Timelike};

pub const DEFAULT_DATE: &str = "dd/MM/yyyy";
const WEEKDAYS: [&str; 7] = ["Chủ Nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
const TOKENS: [&str; 11] = ["EEEE", "MMMM", "yyyy", "yy", "MM", "dd", "HH", "mm", "ss", "M", "d"];

fn token_text(token: &str, date: &DateTime<Local>) -> String {
    match token {
        "EEEE" => WEEKDAYS[date.weekday().num_days_from_sunday() as usize].to_owned(),
        "MMMM" => format!("tháng {}", date.month()),
        "yyyy" => date.year().to_string(),
        "yy" => format!("{:02}", date.year().rem_euclid(100)),
        "MM" => format!("{:02}", date.month()),
        "dd" => format!("{:02}", date.day()),
        "HH" => format!("{:02}", date.hour()),
        "mm" => format!("{:02}", date.minute()),
        "ss" => format!("{:02}", date.second()),
        "M" => date.month().to_string(),
        _ => date.day().to_string(),
    }
}

pub fn date_text(date: &DateTime<Local>, pattern: &str) -> String {
    let (mut rest, mut text) = (pattern, String::new());
    while let Some(letter) = rest.chars().next() {
        let taken = match TOKENS.iter().find(|token| rest.starts_with(**token)) {
            Some(token) => {
                text.push_str(&token_text(token, date));
                token.len()
            }
            None => {
                text.push(letter);
                letter.len_utf8()
            }
        };
        rest = &rest[taken..];
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn dates_are_written_in_vietnamese() {
        let date = Local.with_ymd_and_hms(2026, 12, 6, 9, 5, 0).unwrap();
        assert_eq!(date_text(&date, "EEEE, dd MMMM yyyy"), "Chủ Nhật, 06 tháng 12 2026");
        assert_eq!(date_text(&date, "d/M/yy HH:mm"), "6/12/26 09:05");
    }
}
