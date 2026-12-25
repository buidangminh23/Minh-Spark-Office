const DAYS_TO_EPOCH: i64 = 719_468;
const DAYS_PER_ERA: i64 = 146_097;
const YEARS_PER_ERA: i64 = 400;
const MS_PER_SECOND: i64 = 1000;
const SECONDS_PER_DAY: i64 = 86_400;
const SECONDS_PER_MINUTE: i64 = 60;
const SECONDS_PER_HOUR: i64 = 3600;
const LAST_YEAR: i64 = 9999;

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(YEARS_PER_ERA);
    let of_era = year.rem_euclid(YEARS_PER_ERA);
    let of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    era * DAYS_PER_ERA + of_era * 365 + of_era / 4 - of_era / 100 + of_year - DAYS_TO_EPOCH
}

fn numbers<const N: usize>(text: &str, separator: char) -> Option<[i64; N]> {
    let parsed: Vec<i64> = text.split(separator).map(|part| part.parse().ok()).collect::<Option<_>>()?;
    parsed.try_into().ok()
}

fn zone(text: &str) -> (&str, i64) {
    if let Some(text) = text.strip_suffix(['Z', 'z']) {
        return (text, 0);
    }
    let Some(at) = text.rfind(['+', '-']) else { return (text, 0) };
    let sign = if text[at..].starts_with('-') { -1 } else { 1 };
    numbers::<2>(&text[at + 1..], ':').map_or((text, 0), |[hours, minutes]| (&text[..at], sign * (hours * SECONDS_PER_HOUR + minutes * SECONDS_PER_MINUTE)))
}

pub fn milliseconds(text: &str) -> Option<i64> {
    let (date, time) = text.trim().split_once('T').unwrap_or((text.trim(), "00:00:00Z"));
    let [year, month, day] = numbers::<3>(date, '-')?;
    if !(1..=LAST_YEAR).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    let (clock, offset) = zone(time);
    let (clock, fraction) = clock.split_once('.').unwrap_or((clock, "0"));
    let [hours, minutes, seconds] = numbers::<3>(clock, ':').or_else(|| numbers::<2>(clock, ':').map(|[hours, minutes]| [hours, minutes, 0]))?;
    let thousandths: i64 = format!("{fraction:0<3}").get(..3)?.parse().ok()?;
    let total = days_from_civil(year, month, day) * SECONDS_PER_DAY + hours * SECONDS_PER_HOUR + minutes * SECONDS_PER_MINUTE + seconds - offset;
    Some(total * MS_PER_SECOND + thousandths)
}

pub fn iso(milliseconds: i64) -> String {
    let seconds = milliseconds.div_euclid(MS_PER_SECOND);
    let days = seconds.div_euclid(SECONDS_PER_DAY) + DAYS_TO_EPOCH;
    let clock = seconds.rem_euclid(SECONDS_PER_DAY);
    let era = days.div_euclid(DAYS_PER_ERA);
    let of_era = days.rem_euclid(DAYS_PER_ERA);
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * of_year + 2) / 153;
    let day = of_year - (153 * shifted + 2) / 5 + 1;
    let month = if shifted < 10 { shifted + 3 } else { shifted - 9 };
    let year = year_of_era + era * YEARS_PER_ERA + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", clock / SECONDS_PER_HOUR, clock / SECONDS_PER_MINUTE % 60, clock % SECONDS_PER_MINUTE)
}
