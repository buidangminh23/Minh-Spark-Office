use super::names::{fold, StdField};
use super::recipients::Recipients;
use super::word;
use serde_json::{json, Value as Json};

const USUAL_NAME: &str = "title-full";
const FOREIGN: &str = "foreign";
pub const NAME_STYLES: [(&str, &str); 5] = [
    ("Danh xưng + Họ và tên (Ông Nguyễn Văn A)", USUAL_NAME),
    ("Họ và tên (Nguyễn Văn A)", "full"),
    ("Danh xưng + Tên (Ông A)", "title-first"),
    ("Danh xưng + Họ (Ông Nguyễn)", "title-last"),
    ("Chỉ tên (A)", "first"),
];

#[derive(Clone, Debug, PartialEq)]
pub struct Address {
    pub name: String,
    pub company: bool,
    pub country: String,
    pub home: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Greeting {
    pub opening: String,
    pub name: String,
    pub ending: String,
    pub fallback: String,
}

impl Default for Address {
    fn default() -> Self {
        Self { name: USUAL_NAME.to_owned(), company: true, country: FOREIGN.to_owned(), home: "Việt Nam".to_owned() }
    }
}

impl Default for Greeting {
    fn default() -> Self {
        Self { opening: "Kính gửi".to_owned(), name: USUAL_NAME.to_owned(), ending: ",".to_owned(), fallback: "Kính gửi Quý khách,".to_owned() }
    }
}

impl Address {
    pub fn read(options: &Json) -> Self {
        let usual = Self::default();
        Self {
            name: word(options, "nameFormat", &usual.name),
            company: options["company"].as_bool().unwrap_or(usual.company),
            country: word(options, "country", &usual.country),
            home: word(options, "homeCountry", &usual.home),
        }
    }

    pub fn options(&self) -> Json {
        json!({ "nameFormat": self.name, "company": self.company, "country": self.country, "homeCountry": self.home })
    }
}

impl Greeting {
    pub fn read(options: &Json) -> Self {
        let usual = Self::default();
        Self {
            opening: word(options, "salutation", &usual.opening),
            name: word(options, "nameFormat", &usual.name),
            ending: word(options, "punctuation", &usual.ending),
            fallback: word(options, "fallback", &usual.fallback),
        }
    }

    pub fn options(&self) -> Json {
        json!({ "salutation": self.opening, "nameFormat": self.name, "punctuation": self.ending, "fallback": self.fallback })
    }
}

fn joined(parts: &[String], between: &str) -> String {
    parts.iter().map(String::as_str).filter(|part| !part.is_empty()).collect::<Vec<_>>().join(between)
}

fn name_of(list: &Recipients, row: usize, style: &str) -> String {
    let value = |field| list.std_value(row, field);
    match style {
        "full" => value(StdField::FullName),
        "first" => value(StdField::FirstName),
        "title-last" => joined(&[value(StdField::Title), value(StdField::LastName)], " "),
        "title-first" => joined(&[value(StdField::Title), value(StdField::FirstName)], " "),
        _ => joined(&[value(StdField::Title), value(StdField::FullName)], " "),
    }
}

pub fn address_lines(list: &Recipients, row: usize, options: &Address) -> Vec<String> {
    let value = |field| list.std_value(row, field);
    let country = value(StdField::Country);
    let shows_country = options.country == "always" || options.country == FOREIGN && fold(&country) != fold(&options.home);
    let area = joined(&[value(StdField::District), value(StdField::Province)], ", ");
    let lines = [
        name_of(list, row, &options.name),
        if options.company { value(StdField::Company) } else { String::new() },
        value(StdField::Address1),
        value(StdField::Address2),
        joined(&[area, value(StdField::Postal)], " "),
        if shows_country { country } else { String::new() },
    ];
    lines.iter().map(|line| line.trim().to_owned()).filter(|line| !line.is_empty()).collect()
}

pub fn greeting_line(list: &Recipients, row: usize, options: &Greeting) -> String {
    let name = name_of(list, row, &options.name);
    if name.trim().is_empty() {
        return options.fallback.clone();
    }
    format!("{} {name}{}", options.opening, options.ending).trim().to_owned()
}
