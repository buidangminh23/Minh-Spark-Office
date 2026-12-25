use crate::js;

const SHORT: &str = "dd/MM/yyyy";
const LAST_SERIAL: f64 = 2_958_465.0;
const LEAP_SERIAL: f64 = 60.0;
const DAY_SECONDS: f64 = 86_400.0;
const EPOCH_1904: i64 = -24_107;
const EPOCH_1900: i64 = -25_569;

pub fn field_format(kind: &str, shown: &str) -> Option<&'static str> {
    let number = kind.to_ascii_lowercase().strip_prefix("datetime")?.to_owned();
    if number != "figureout" && (number.is_empty() || !number.bytes().all(|byte| byte.is_ascii_digit())) {
        return None;
    }
    let shown = shown.trim().as_bytes();
    let iso = shown.len() == 10 && shown.iter().enumerate().all(|(index, byte)| if matches!(index, 4 | 7) { *byte == b'-' } else { byte.is_ascii_digit() });
    if iso {
        return Some("yyyy-MM-dd");
    }
    Some(match number.parse::<u32>().unwrap_or(0) {
        2 => "EEEE, dd MMMM yyyy",
        3 => "dd MMMM yyyy",
        4 | 5 => "d/M/yy",
        6 | 7 => "MMMM yyyy",
        8 | 9 => "dd/MM/yyyy HH:mm",
        10 | 12 => "HH:mm",
        11 | 13 => "HH:mm:ss",
        _ => SHORT,
    })
}

pub fn field_type(format: &str) -> u32 {
    match format {
        "d/M/yy" => 4,
        "EEEE, dd MMMM yyyy" => 2,
        "dd MMMM yyyy" => 3,
        "MMMM yyyy" => 7,
        "HH:mm" => 12,
        "dd/MM/yyyy HH:mm" => 8,
        "HH:mm:ss" => 13,
        _ => 1,
    }
}

pub fn is_date_format(code: &str) -> bool {
    let bare = bare_format(code).to_ascii_lowercase();
    bare.contains(['d', 'y']) || bare.contains("mmm") || (bare.contains('m') && !bare.contains(['h', 's']))
}

fn bare_format(code: &str) -> String {
    let mut output = String::new();
    let mut characters = code.chars();
    while let Some(character) = characters.next() {
        match character {
            '"' => while characters.next().is_some_and(|next| next != '"') {},
            '[' => while characters.next().is_some_and(|next| next != ']') {},
            '\\' | '_' | '*' => {
                characters.next();
            }
            ';' => break,
            _ => output.push(character),
        }
    }
    output
}

pub fn civil(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (year_of_era + era * 400 + i64::from(month <= 2), month as u32, day as u32)
}

pub fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = year - i64::from(month <= 2);
    let era = year.div_euclid(400);
    let year_of_era = year.rem_euclid(400);
    let shifted_month = (i64::from(month) + 9) % 12;
    let day_of_year = (153 * shifted_month + 2) / 5 + i64::from(day) - 1;
    era * 146_097 + year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year - 719_468
}

pub fn serial_text(value: &str, from_1904: bool) -> String {
    let first = if from_1904 { 0.0 } else { 1.0 };
    let serial = js::to_number(value).filter(|_| !value.trim().is_empty());
    let Some(serial) = serial.filter(|serial| (first..=LAST_SERIAL).contains(serial) && serial.floor() != LEAP_SERIAL) else { return value.to_owned() };
    let epoch = if from_1904 { EPOCH_1904 } else { EPOCH_1900 + i64::from(serial < LEAP_SERIAL) };
    let seconds = js::round(serial * DAY_SECONDS) as i64;
    let (year, month, day) = civil(epoch + seconds.div_euclid(DAY_SECONDS as i64));
    let date = format!("{day:02}/{month:02}/{year}");
    if serial.fract() == 0.0 {
        return date;
    }
    let left = seconds.rem_euclid(DAY_SECONDS as i64);
    let clock = format!("{date} {:02}:{:02}", left / 3600, left / 60 % 60);
    if left % 60 == 0 { clock } else { format!("{clock}:{:02}", left % 60) }
}

pub fn iso_millis(text: &str) -> Option<i64> {
    let (date, time) = text.trim().split_once(['T', ' ']).unwrap_or((text.trim(), "00:00"));
    let mut parts = date.splitn(3, '-').map(|part| part.parse::<i64>().ok());
    let (year, month, day) = (parts.next()??, parts.next()??, parts.next()??);
    if !(0..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (time, zone) = split_zone(time)?;
    let mut clock = time.splitn(3, ':');
    let hour: i64 = clock.next()?.parse().ok()?;
    let minute: i64 = clock.next().unwrap_or("0").parse().ok()?;
    let second = clock.next().map_or(Some(0.0), |text| text.parse::<f64>().ok())?;
    if !(0..=24).contains(&hour) || !(0..60).contains(&minute) || !(0.0..60.0).contains(&second) {
        return None;
    }
    let minutes = days_from_civil(year, month as u32, day as u32) * 1440 + hour * 60 + minute - zone;
    Some(minutes * 60_000 + (second * 1000.0) as i64)
}

fn split_zone(time: &str) -> Option<(&str, i64)> {
    if let Some(time) = time.strip_suffix(['Z', 'z']) {
        return Some((time, 0));
    }
    let Some(at) = time.rfind(['+', '-']) else { return Some((time, 0)) };
    let digits = time[at + 1..].replace(':', "");
    let zone: i64 = digits.get(..2)?.parse::<i64>().ok()? * 60 + digits.get(2..4).unwrap_or("0").parse::<i64>().ok()?;
    Some((&time[..at], if time[at..].starts_with('-') { -zone } else { zone }))
}

pub fn iso_text(millis: i64) -> String {
    let (year, month, day) = civil(millis.div_euclid(86_400_000));
    let left = millis.rem_euclid(86_400_000);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}", left / 3_600_000, left / 60_000 % 60, left / 1000 % 60, left % 1000)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_round_trip() {
        assert_eq!(serial_text("45292", false), "01/01/2024");
        assert_eq!(serial_text("1", false), "01/01/1900");
        assert_eq!(serial_text("0", true), "01/01/1904");
        assert_eq!(iso_millis("1970-01-02T00:00:00+01:00"), Some(82_800_000));
        assert_eq!(iso_text(iso_millis("2026-12-25T10:20:30.123Z").expect("time")), "2026-12-25T10:20:30.123");
        assert!(is_date_format("dd/mm/yyyy") && !is_date_format("\"day\" 0.00") && !is_date_format("h:mm"));
        assert_eq!(field_format("datetime12", "10:20"), Some("HH:mm"));
    }
}
