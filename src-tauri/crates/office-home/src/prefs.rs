use crate::text::Language;
use office_doc::Autocorrect;
use serde_json::Value;
use std::path::Path;

pub const APP_CARDS: usize = 5;
const APP_NAMES: [&str; APP_CARDS] = ["doc", "sheet", "slide", "pdf", "image"];
const DEFAULT_RECENT: i32 = 5;
const MAX_RECENT: i64 = 50;

#[derive(Clone, Debug, PartialEq)]
pub struct Preferences {
    pub recent_count: i32,
    pub home_apps: [bool; APP_CARDS],
    pub language: Language,
    pub accent: Option<(u8, u8, u8)>,
    pub auto_update: bool,
    pub auto_save: bool,
    pub autocorrect: Autocorrect,
}

impl Default for Preferences {
    fn default() -> Self {
        Self { recent_count: DEFAULT_RECENT, home_apps: [true; APP_CARDS], language: Language::default(), accent: None, auto_update: true, auto_save: false, autocorrect: Autocorrect::default() }
    }
}

fn parse_color(text: &str) -> Option<(u8, u8, u8)> {
    let digits = text.strip_prefix('#').filter(|digits| digits.len() == 6)?;
    let value = u32::from_str_radix(digits, 16).ok()?;
    Some(((value >> 16) as u8, (value >> 8) as u8, value as u8))
}

fn read_autocorrect(settings: &Value) -> Autocorrect {
    let usual = Autocorrect::default();
    let flag = |key: &str, plain: bool| settings[key].as_bool().unwrap_or(plain);
    Autocorrect {
        enabled: flag("acEnabled", usual.enabled),
        capitals: flag("acCapitalize", usual.capitals),
        symbols: flag("acSymbols", usual.symbols),
        math: flag("acMath", usual.math),
        powers: flag("acSuperscript", usual.powers),
        quotes: flag("acSmartQuotes", usual.quotes),
        shorthand: flag("acCustomList", usual.shorthand),
        words: usual.words,
    }
}

impl Preferences {
    pub fn parse(json: &[u8]) -> Self {
        let value: Value = serde_json::from_slice(json).unwrap_or_default();
        let defaults = Self::default();
        Self {
            recent_count: value["recentCount"].as_i64().map_or(defaults.recent_count, |count| count.clamp(1, MAX_RECENT) as i32),
            home_apps: APP_NAMES.map(|name| value["homeApps"][name].as_bool().unwrap_or(true)),
            language: if value["language"] == "en" { Language::English } else { Language::Vietnamese },
            accent: value["accent"].as_str().and_then(parse_color),
            auto_update: value["autoUpdate"].as_bool().unwrap_or(true),
            auto_save: value["autoSave"].as_bool().unwrap_or(false),
            autocorrect: read_autocorrect(&value),
        }
    }

    pub fn read(path: &Path) -> Self {
        std::fs::read(path).map_or_else(|_| Self::default(), |json| Self::parse(&json))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn autocorrect_follows_the_settings_of_the_web_app() {
        let read = Preferences::parse(br#"{"acEnabled":true,"acSymbols":false,"acSmartQuotes":true}"#).autocorrect;
        assert_eq!(read, Autocorrect { symbols: false, quotes: true, ..Autocorrect::default() });
    }

    #[test]
    fn broken_or_partial_settings_fall_back_to_defaults() {
        assert_eq!(Preferences::parse(b"{"), Preferences::default());
        let read = Preferences::parse(br##"{"recentCount":900,"homeApps":{"sheet":false},"language":"en","accent":"#0a0b0c","autoUpdate":false,"autoSave":true}"##);
        assert_eq!((read.recent_count, read.home_apps, read.language), (50, [true, false, true, true, true], Language::English));
        assert_eq!((read.accent, read.auto_update, read.auto_save), (Some((10, 11, 12)), false, true));
        assert_eq!(Preferences::parse(r##"{"accent":"#đỏ1"}"##.as_bytes()).accent, None);
    }
}
