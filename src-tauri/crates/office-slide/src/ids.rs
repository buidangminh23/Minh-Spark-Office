use chrono::Utc;
use uuid::Uuid;

const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
const RANDOM_LENGTH: usize = 8;
const STAMP_LENGTH: usize = 7;
const CLOCK_LENGTH: usize = 4;

fn base36(mut value: u128, length: usize) -> String {
    let mut digits = Vec::with_capacity(length);
    for _ in 0..length {
        digits.push(char::from(DIGITS[(value % 36) as usize]));
        value /= 36;
    }
    digits.iter().rev().collect()
}

pub fn fresh(prefix: &str) -> String {
    let clock = Utc::now().timestamp_millis().unsigned_abs();
    format!("{prefix}-{}{}", base36(Uuid::new_v4().as_u128(), RANDOM_LENGTH), base36(clock.into(), CLOCK_LENGTH))
}

pub fn stamp() -> String {
    format!("{}-{}", Utc::now().timestamp_millis(), base36(Uuid::new_v4().as_u128(), STAMP_LENGTH))
}
