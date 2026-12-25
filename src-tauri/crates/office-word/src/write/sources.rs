use super::attrs::Attrs;
use super::Writer;
use serde_json::Value;

const FAMILIES: [&str; 16] = ["nguyen", "tran", "le", "pham", "hoang", "huynh", "phan", "vu", "vo", "dang", "bui", "do", "ho", "ngo", "duong", "ly"];
const MISSING: &str = "[?]";

fn author_name(author: &str) -> &str {
    if let Some((family, _)) = author.split_once(',') {
        return family.trim();
    }
    let first = author.split_whitespace().next().unwrap_or_default().to_lowercase();
    if !author.is_ascii() || FAMILIES.contains(&first.as_str()) { author } else { author.split_whitespace().last().unwrap_or(author) }
}

fn authors(list: &str, between: &str) -> String {
    let names: Vec<&str> = list.split([';', '&']).map(str::trim).filter(|name| !name.is_empty()).map(author_name).collect();
    if names.len() > 2 { format!("{} et al.", names[0]) } else { names.join(between) }
}

pub fn entry(source: Attrs<'_>, style: &str, number: usize) -> String {
    let own = |name: &str| source.shown(name).map(str::to_owned).unwrap_or_else(|| source.given(name).map(|value| value.to_string()).unwrap_or_default());
    let pages = Some(own("pages")).filter(|pages| !pages.is_empty()).map(|pages| format!("tr. {pages}"));
    let place: Vec<String> = [Some(own("publisher")), pages, Some(own("url"))].into_iter().flatten().filter(|part| !part.is_empty()).collect();
    let tail = if place.is_empty() { String::new() } else { format!(" {}.", place.join(". ")) };
    let (authors, title, year) = (own("authors"), own("title"), own("year"));
    match style {
        "ieee" => format!("[{number}] {authors}, \"{title},\" {year}.{tail}"),
        "vancouver" => format!("{number}. {authors}. {title}. {year}.{tail}"),
        "mla" => format!("{authors}. \"{title}.\" {year}.{tail}"),
        "chicago" => format!("{authors}. {year}. \"{title}.\"{tail}"),
        _ => format!("{authors} ({year}). {title}.{tail}"),
    }
}

impl Writer<'_> {
    pub fn source(&self, id: &str) -> Option<&Value> {
        self.page.get("sources").as_array()?.iter().find(|source| source["id"] == id)
    }

    pub fn citation(&self, id: &str) -> String {
        let Some(source) = self.source(id) else { return MISSING.to_owned() };
        let number = self.outline.cited.iter().position(|cited| cited == id).map_or(1, |at| at + 1);
        let source = Attrs(source);
        let year = source.shown("year").map(str::to_owned).unwrap_or_else(|| source.given("year").map(|year| year.to_string()).unwrap_or_default());
        match self.page.text("citationStyle") {
            "ieee" => format!("[{number}]"),
            "vancouver" => format!("({number})"),
            "mla" => format!("({})", authors(source.text("authors"), " and ")),
            "chicago" => format!("({} {year})", authors(source.text("authors"), " and ")),
            _ => format!("({}, {year})", authors(source.text("authors"), " & ")),
        }
    }
}
