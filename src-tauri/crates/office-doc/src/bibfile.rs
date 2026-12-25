use regex::{Captures, Regex};
use serde_json::{json, Map, Value as Json};
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

const LATEX_ROUNDS: usize = 3;
const YEAR_DIGITS: usize = 4;
const SKIPPED: [&str; 3] = ["comment", "string", "preamble"];
const ACCENTS: [(char, char); 15] = [('\'', '\u{301}'), ('`', '\u{300}'), ('^', '\u{302}'), ('"', '\u{308}'), ('~', '\u{303}'), ('=', '\u{304}'), ('.', '\u{307}'), ('u', '\u{306}'), ('v', '\u{30c}'), ('H', '\u{30b}'), ('c', '\u{327}'), ('k', '\u{328}'), ('r', '\u{30a}'), ('d', '\u{323}'), ('h', '\u{309}')];
const LETTERS: [(&str, &str); 15] = [("ss", "ß"), ("ae", "æ"), ("AE", "Æ"), ("oe", "œ"), ("OE", "Œ"), ("aa", "å"), ("AA", "Å"), ("dj", "đ"), ("DJ", "Đ"), ("o", "ø"), ("O", "Ø"), ("l", "ł"), ("L", "Ł"), ("i", "i"), ("j", "j")];
const KINDS: [(&str, &str); 5] = [("book", "book"), ("article", "article"), ("web", "online"), ("report", "techreport"), ("other", "misc")];

fn fixed(pattern: &str) -> Regex {
    Regex::new(pattern).unwrap_or_else(|error| unreachable!("{error}"))
}

static ENTRY: LazyLock<Regex> = LazyLock::new(|| fixed(r"@(\w+)\s*\{"));
static MARKED: LazyLock<Regex> = LazyLock::new(|| fixed(r#"\\(['`^"~=.])\s*\{?(\\?\p{L}\p{M}*)\}?"#));
static NAMED: LazyLock<Regex> = LazyLock::new(|| fixed(r"\\([uvHckrdh])\s*\{(\\?\p{L}\p{M}*)\}"));
static LETTER: LazyLock<Regex> = LazyLock::new(|| fixed(r"\\(ss|ae|AE|oe|OE|aa|AA|dj|DJ|[oOlLij])(?:(\s)|\b|([{}]))"));
static ESCAPED: LazyLock<Regex> = LazyLock::new(|| fixed(r"\\([&%$#_])"));
static ESCAPED_LINK: LazyLock<Regex> = LazyLock::new(|| fixed(r"\\([&%$#_~])"));
static TIE: LazyLock<Regex> = LazyLock::new(|| fixed(r"(^|[^\\/])~"));
static DOI: LazyLock<Regex> = LazyLock::new(|| fixed(r"(?i)^(?:https?://(?:dx\.)?doi\.org/|doi:\s*)"));
static AND: LazyLock<Regex> = LazyLock::new(|| fixed(r"(?i)\s+and\s+"));
static TAG: LazyLock<Regex> = LazyLock::new(|| fixed(r"^([A-Z][A-Z0-9])\s{1,2}-\s?(.*)$"));

fn accented(found: &Captures) -> String {
    let mark = found[1].chars().next().and_then(|name| ACCENTS.iter().find(|accent| accent.0 == name));
    format!("{}{}", found[2].replace('\\', ""), mark.map(|accent| accent.1.to_string()).unwrap_or_default())
}

fn letter(found: &Captures) -> String {
    let shown = LETTERS.iter().find(|entry| entry.0 == &found[1]).map_or("", |entry| entry.1);
    format!("{shown}{}", found.get(3).map_or("", |brace| brace.as_str()))
}

fn from_latex(value: &str) -> String {
    let mut text = value.to_owned();
    for _ in 0..LATEX_ROUNDS {
        text = NAMED.replace_all(&MARKED.replace_all(&text, accented), accented).into_owned();
    }
    let text = LETTER.replace_all(&text, letter);
    let text = ESCAPED.replace_all(&text, "$1");
    TIE.replace_all(&text, "$1 ").nfc().collect()
}

fn cleaned(name: &str, value: &str) -> String {
    let text = if matches!(name, "url" | "doi") { ESCAPED_LINK.replace_all(value, "$1").into_owned() } else { from_latex(value) };
    text.replace(['{', '}'], "").split_whitespace().collect::<Vec<_>>().join(" ")
}

fn doi_link(doi: &str) -> String {
    if doi.is_empty() { String::new() } else { format!("https://doi.org/{}", DOI.replace(doi, "")) }
}

fn closing(text: &str, is_end: impl Fn(char, i32) -> bool) -> usize {
    let mut depth = 0;
    for (at, letter) in text.char_indices() {
        if is_end(letter, depth) {
            return at;
        }
        depth += i32::from(letter == '{') - i32::from(letter == '}');
    }
    text.len()
}

fn bib_value(text: &str) -> (String, &str) {
    let text = text.trim_start();
    let quoted = |body: &str, end: usize| (body[..end].to_owned(), end + 2);
    let (value, end) = match text.chars().next() {
        Some('{') => quoted(&text[1..], closing(&text[1..], |letter, depth| letter == '}' && depth == 0)),
        Some('"') => quoted(&text[1..], closing(&text[1..], |letter, depth| letter == '"' && depth == 0)),
        _ => {
            let end = text.find([',', '}', '\n', '#']).unwrap_or(text.len());
            (text[..end].trim().to_owned(), end)
        }
    };
    let rest = text.get(end..).unwrap_or_default();
    match rest.trim_start().strip_prefix('#') {
        Some(more) => {
            let (next, rest) = bib_value(more);
            (value + &next, rest)
        }
        None => (value, rest),
    }
}

fn bib_fields(mut text: &str) -> (Map<String, Json>, &str) {
    let mut fields = Map::new();
    loop {
        text = text.trim_start_matches(|letter: char| letter.is_whitespace() || letter == ',');
        let Some((name, rest)) = text.split_once('=').filter(|_| !text.starts_with('}')) else { return (fields, text) };
        let name = name.trim().to_lowercase();
        let (value, rest) = bib_value(rest);
        fields.insert(name.clone(), cleaned(&name, &value).into());
        text = rest;
    }
}

fn bib_kind(kind: &str) -> &'static str {
    let has = |words: &[&str]| words.iter().any(|word| kind.contains(word));
    match kind {
        _ if has(&["book", "incollection"]) => "book",
        _ if has(&["article", "inproceedings", "conference"]) => "article",
        _ if has(&["online", "misc", "electronic", "www"]) => "web",
        _ if has(&["report", "thesis"]) => "report",
        _ => "other",
    }
}

fn first_of(fields: &Map<String, Json>, names: &[&str]) -> String {
    names.iter().filter_map(|name| fields.get(*name)?.as_str()).find(|word| !word.is_empty()).unwrap_or_default().to_owned()
}

fn year_of(date: &str) -> String {
    date.chars().take(YEAR_DIGITS).collect()
}

fn bib_source(kind: &str, fields: &Map<String, Json>) -> Option<Json> {
    let word = |names: &[&str]| first_of(fields, names);
    let title = Some(word(&["title"])).filter(|title| !title.is_empty())?;
    let kind = bib_kind(kind);
    let holders: &[&str] = if kind == "article" { &["journal", "journaltitle", "booktitle", "publisher", "institution", "school"] } else { &["publisher", "journal", "journaltitle", "booktitle", "institution", "school"] };
    let people = word(&["author", "editor"]);
    let authors: Vec<&str> = AND.split(&people).filter(|name| !name.is_empty()).collect();
    let year = Some(word(&["year"])).filter(|year| !year.is_empty()).unwrap_or_else(|| year_of(&word(&["date"])));
    let url = Some(word(&["url"])).filter(|url| !url.is_empty()).unwrap_or_else(|| doi_link(&word(&["doi"])));
    Some(json!({ "type": kind, "authors": authors.join("; "), "title": title, "year": year, "publisher": word(holders), "url": url, "pages": word(&["pages"]).replace("--", "-") }))
}

fn from_bibtex(mut text: &str) -> Vec<Json> {
    let mut found = Vec::new();
    while let Some(entry) = ENTRY.captures(text) {
        let kind = entry[1].to_lowercase();
        text = &text[entry.get(0).map_or(0, |whole| whole.end())..];
        if SKIPPED.contains(&kind.as_str()) {
            continue;
        }
        let Some((_, body)) = text.split_once(',') else { break };
        let (fields, rest) = bib_fields(body);
        found.extend(bib_source(&kind, &fields));
        text = rest;
    }
    found
}

fn ris_kind(kind: &str) -> &'static str {
    match kind {
        "BOOK" | "CHAP" | "EBOOK" | "ECHAP" => "book",
        "JOUR" | "JFULL" | "CONF" | "CPAPER" | "MGZN" | "NEWS" => "article",
        "ELEC" | "WEB" | "BLOG" => "web",
        "RPRT" | "THES" | "STAND" => "report",
        _ => "other",
    }
}

fn ris_source(tags: &[(String, String)]) -> Option<Json> {
    let word = |names: &[&str]| names.iter().find_map(|name| tags.iter().find(|tag| tag.0 == *name && !tag.1.is_empty())).map(|tag| tag.1.clone()).unwrap_or_default();
    let title = Some(word(&["TI", "T1", "CT", "BT"])).filter(|title| !title.is_empty())?;
    let kind = ris_kind(&word(&["TY"]));
    let people = |name: &'static str| tags.iter().filter(move |tag| tag.0 == name).map(|tag| tag.1.as_str());
    let authors: Vec<&str> = people("AU").chain(people("A1")).collect();
    let pages: Vec<String> = [word(&["SP"]), word(&["EP"])].into_iter().filter(|page| !page.is_empty()).collect();
    let holders: &[&str] = if kind == "article" { &["JF", "T2", "JO", "PB"] } else { &["PB", "JF", "T2", "JO"] };
    let url = Some(word(&["UR"])).filter(|url| !url.is_empty()).unwrap_or_else(|| doi_link(&word(&["DO"])));
    Some(json!({ "type": kind, "authors": authors.join("; "), "title": title, "year": year_of(&word(&["PY", "Y1", "DA"])), "publisher": word(holders), "url": url, "pages": pages.join("-") }))
}

fn from_ris(text: &str) -> Vec<Json> {
    let (mut found, mut tags) = (Vec::new(), Vec::new());
    for line in text.lines() {
        let Some(parts) = TAG.captures(line.trim_end()) else { continue };
        match &parts[1] {
            "ER" => found.extend(ris_source(&std::mem::take(&mut tags))),
            name => {
                if name == "TY" {
                    tags.clear();
                }
                tags.push((name.to_owned(), parts[2].trim().to_owned()));
            }
        }
    }
    found
}

pub fn read_sources(name: &str, text: &str) -> Vec<Json> {
    let name = name.to_lowercase();
    let is_bibtex = name.ends_with(".bib") || name.ends_with(".bibtex");
    let is_ris = name.ends_with(".ris") || text.lines().any(|line| TAG.captures(line).is_some_and(|parts| &parts[1] == "TY"));
    if is_ris && !is_bibtex { from_ris(text) } else { from_bibtex(text) }
}

pub fn write_sources(sources: &[Json]) -> String {
    let entry = |(index, source): (usize, &Json)| {
        let word = |key: &str| source[key].as_str().unwrap_or_default().to_owned();
        let kind = word("type");
        let holder = match kind.as_str() {
            "article" => "journal",
            "report" => "institution",
            _ => "publisher",
        };
        let authors = word("authors").split(';').map(str::trim).filter(|name| !name.is_empty()).collect::<Vec<_>>().join(" and ");
        let fields = [("title", word("title")), ("author", authors), ("year", word("year")), (holder, word("publisher")), ("pages", word("pages")), ("url", word("url"))];
        let lines: Vec<String> = fields.into_iter().filter(|field| !field.1.is_empty()).map(|(name, value)| format!("  {name} = {{{value}}}")).collect();
        let kind = KINDS.iter().find(|entry| entry.0 == kind).map_or("misc", |entry| entry.1);
        format!("@{kind}{{ref{},\n{}\n}}", index + 1, lines.join(",\n"))
    };
    sources.iter().enumerate().map(entry).collect::<Vec<_>>().join("\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    const BIB: &str = "@comment{x}\n@Article{a1,\n author = {Nguy{\\~{\\^e}}n V{\\u{a}}n A and Tr\\'an, B},\n title = \"Kết {Cấu} \\& thép\",\n journal = {Tạp chí} # { Xây dựng},\n year = 2024, pages = {10--20}, doi = {https://doi.org/10.1/x_y}\n}\n@book{b, title={Sách}, publisher={NXB}, date={2020-05-01}}\n@misc{c, note={không tên}}";

    #[test]
    fn bibtex_entries_become_sources() {
        let found = read_sources("a.bib", BIB);
        assert_eq!(found.len(), 2);
        assert_eq!(found[0], json!({ "type": "article", "authors": "Nguyễn Văn A; Trán, B", "title": "Kết Cấu & thép", "year": "2024", "publisher": "Tạp chí Xây dựng", "url": "https://doi.org/10.1/x_y", "pages": "10-20" }));
        assert_eq!((&found[1]["type"], &found[1]["year"], &found[1]["publisher"]), (&json!("book"), &json!("2020"), &json!("NXB")));
    }

    #[test]
    fn ris_records_become_sources() {
        let text = "TY  - JOUR\r\nAU  - A, B\r\nAU  - C, D\r\nTI  - Tên\r\nPY  - 2021/03\r\nJO  - Báo\r\nSP  - 5\r\nEP  - 9\r\nDO  - 10.2/z\r\nER  - \r\nTY  - BOOK\r\nER  -";
        let found = read_sources("a.txt", text);
        assert_eq!(found, [json!({ "type": "article", "authors": "A, B; C, D", "title": "Tên", "year": "2021", "publisher": "Báo", "url": "https://doi.org/10.2/z", "pages": "5-9" })]);
    }

    #[test]
    fn written_sources_read_back_the_same() {
        let sources = read_sources("a.bib", BIB);
        assert_eq!(read_sources("b.bib", &write_sources(&sources)), sources);
    }

    #[test]
    fn broken_files_give_nothing_and_do_not_hang() {
        for text in ["", "@article{", "@article{a", "@article{a, title = {b", "@article{a, title", "@a{b,c=\"", "TY  - JOUR", "đ@book{đ,đ=đ}"] {
            assert!(read_sources("a.bib", text).iter().all(|source| source["title"] == "b"), "{text}");
            read_sources("a.ris", text);
        }
    }
}
