use crate::fields::Fields;
use serde_json::Value as Json;

const MOST_SOURCES: usize = 5_000;
const MOST_NAMED: usize = 2;
const FAMILIES: [&str; 16] = ["nguyen", "tran", "le", "pham", "hoang", "huynh", "phan", "vu", "vo", "dang", "bui", "do", "ho", "ngo", "duong", "ly"];
pub const LOST_SOURCE: &str = "[?]";

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Source {
    pub id: String,
    pub kind: String,
    pub authors: String,
    pub title: String,
    pub year: String,
    pub publisher: String,
    pub url: String,
    pub pages: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CitationStyle {
    #[default]
    Apa,
    Ieee,
    Vancouver,
    Mla,
    Chicago,
}

impl CitationStyle {
    pub fn parse(name: &str) -> Self {
        match name {
            "ieee" => Self::Ieee,
            "vancouver" => Self::Vancouver,
            "mla" => Self::Mla,
            "chicago" => Self::Chicago,
            _ => Self::Apa,
        }
    }
}

fn words(json: &Json, key: &str) -> String {
    match &json[key] {
        Json::String(text) => text.clone(),
        Json::Number(number) => number.to_string(),
        _ => String::new(),
    }
}

pub fn sources(page: &Fields) -> Vec<Source> {
    let listed = page.json("sources").unwrap_or_default();
    listed.as_array().into_iter().flatten().take(MOST_SOURCES).map(|json| {
        let word = |key: &str| words(json, key);
        Source { id: word("id"), kind: word("type"), authors: word("authors"), title: word("title"), year: word("year"), publisher: word("publisher"), url: word("url"), pages: word("pages") }
    }).collect()
}

fn family_name(author: &str) -> String {
    let name = author.trim();
    if let Some((family, _)) = name.split_once(',') {
        return family.trim().to_owned();
    }
    let first = name.split_whitespace().next().unwrap_or_default().to_lowercase();
    if !name.is_ascii() || FAMILIES.contains(&first.as_str()) {
        return name.to_owned();
    }
    name.split_whitespace().last().unwrap_or(name).to_owned()
}

fn authors(list: &str, joiner: &str) -> String {
    let names: Vec<String> = list.split([';', '&']).map(family_name).filter(|name| !name.is_empty()).collect();
    if names.len() > MOST_NAMED { format!("{} et al.", names[0]) } else { names.join(joiner) }
}

impl Source {
    pub fn label(&self, style: CitationStyle, number: usize) -> String {
        match style {
            CitationStyle::Ieee => format!("[{number}]"),
            CitationStyle::Vancouver => format!("({number})"),
            CitationStyle::Mla => format!("({})", authors(&self.authors, " and ")),
            CitationStyle::Chicago => format!("({} {})", authors(&self.authors, " and "), self.year),
            CitationStyle::Apa => format!("({}, {})", authors(&self.authors, " & "), self.year),
        }
    }

    pub fn entry(&self, style: CitationStyle, number: usize) -> String {
        let pages = if self.pages.is_empty() { String::new() } else { format!("tr. {}", self.pages) };
        let place: Vec<&str> = [self.publisher.as_str(), &pages, &self.url].into_iter().filter(|part| !part.is_empty()).collect();
        let tail = if place.is_empty() { String::new() } else { format!(" {}.", place.join(". ")) };
        let Self { authors, title, year, .. } = self;
        match style {
            CitationStyle::Ieee => format!("[{number}] {authors}, \"{title},\" {year}.{tail}"),
            CitationStyle::Vancouver => format!("{number}. {authors}. {title}. {year}.{tail}"),
            CitationStyle::Mla => format!("{authors}. \"{title}.\" {year}.{tail}"),
            CitationStyle::Chicago => format!("{authors}. {year}. \"{title}.\"{tail}"),
            CitationStyle::Apa => format!("{authors} ({year}). {title}.{tail}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn labels_and_entries_follow_the_chosen_style() {
        let page = Fields::parse(r#"{"sources":[{"id":"a","type":"book","authors":"Nguyễn Văn A; John Smith","title":"Kết cấu","year":"2020","publisher":"NXB Mẫu","pages":"3-5"}]}"#).unwrap();
        let source = &sources(&page)[0];
        let styles = [CitationStyle::Apa, CitationStyle::Ieee, CitationStyle::Vancouver, CitationStyle::Mla, CitationStyle::Chicago];
        assert_eq!(styles.map(|style| source.label(style, 2)), ["(Nguyễn Văn A & Smith, 2020)", "[2]", "(2)", "(Nguyễn Văn A and Smith)", "(Nguyễn Văn A and Smith 2020)"]);
        assert_eq!(source.entry(CitationStyle::Apa, 2), "Nguyễn Văn A; John Smith (2020). Kết cấu. NXB Mẫu. tr. 3-5.");
        assert_eq!(source.entry(CitationStyle::Ieee, 2), "[2] Nguyễn Văn A; John Smith, \"Kết cấu,\" 2020. NXB Mẫu. tr. 3-5.");
    }
}
