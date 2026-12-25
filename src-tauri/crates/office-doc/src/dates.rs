use chrono::{DateTime, Datelike, Local, Timelike};

const WEEKDAYS: [&str; 7] = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];
pub const DATE_FORMATS: [&str; 14] = ["short", "dash", "iso", "long", "long-cap", "weekday", "place", "month", "month-short", "en-long", "en-short", "time", "time-seconds", "datetime"];

pub fn format_date(format: &str, moment: &DateTime<Local>) -> String {
    let long = || format!("ngày {} tháng {} năm {}", moment.day(), moment.month(), moment.year());
    let strict = |pattern: &str| moment.format(pattern).to_string();
    match format {
        "dash" => strict("%d-%m-%Y"),
        "iso" => strict("%Y-%m-%d"),
        "long" => long(),
        "long-cap" => format!("Ngày {} tháng {} năm {}", moment.day(), moment.month(), moment.year()),
        "weekday" => format!("{}, {}", WEEKDAYS[moment.weekday().num_days_from_sunday() as usize], long()),
        "place" => format!("Hà Nội, {}", long()),
        "month" => format!("tháng {} năm {}", moment.month(), moment.year()),
        "month-short" => strict("%m/%Y"),
        "en-long" => strict("%B %-d, %Y"),
        "en-short" => strict("%-m/%-d/%Y"),
        "time" => strict("%H:%M"),
        "time-seconds" => format!("{:02}:{:02}:{:02}", moment.hour(), moment.minute(), moment.second()),
        "datetime" => strict("%H:%M %d/%m/%Y"),
        _ => strict("%d/%m/%Y"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn dates_read_as_the_web_writes_them() {
        let moment = Local.with_ymd_and_hms(2026, 3, 2, 8, 5, 9).unwrap();
        let shown = ["", "long", "weekday", "place", "month-short", "en-long", "en-short", "datetime", "time-seconds"].map(|format| format_date(format, &moment));
        let wanted = ["02/03/2026", "ngày 2 tháng 3 năm 2026", "Thứ Hai, ngày 2 tháng 3 năm 2026", "Hà Nội, ngày 2 tháng 3 năm 2026", "03/2026", "March 2, 2026", "3/2/2026", "08:05 02/03/2026", "08:05:09"];
        assert_eq!(shown, wanted);
    }
}
