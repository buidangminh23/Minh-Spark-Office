use crate::address::Area;
use crate::package::Relation;
use crate::sheet::Linked;
use url::Url;

const MAIL_AND_PHONE: [&str; 2] = ["mailto:", "tel:"];
const MOST_COLUMN_LETTERS: usize = 3;

pub struct Link {
    pub reference: Box<str>,
    pub area: Area,
    pub id: String,
    pub url: String,
    pub tip: Option<String>,
}

pub struct Target<'a> {
    pub id: &'a str,
    pub name: &'a str,
}

fn web_address(text: &str) -> Option<String> {
    let text = text.trim();
    let visible: String = text.chars().filter(|letter| *letter > ' ' && !('\u{7f}'..='\u{9f}').contains(letter)).collect();
    let scheme = visible.split_once(':')?.0.to_ascii_lowercase();
    if !matches!(scheme.as_str(), "http" | "https") {
        return None;
    }
    Url::parse(text).ok().filter(|url| matches!(url.scheme(), "http" | "https")).map(|_| text.to_owned())
}

fn contact(text: &str) -> Option<String> {
    let kind = MAIL_AND_PHONE.iter().find(|kind| text.get(..kind.len()).is_some_and(|start| start.eq_ignore_ascii_case(kind)))?;
    let rest = &text[kind.len()..];
    let is_clean = !rest.is_empty() && !rest.contains(|letter: char| letter.is_whitespace() || matches!(letter, '<' | '>' | '"'));
    is_clean.then(|| text.to_owned())
}

fn split_place(location: &str) -> Option<(String, &str)> {
    if let Some(quoted) = location.strip_prefix('\'') {
        let mut letters = quoted.char_indices().peekable();
        while let Some((at, letter)) = letters.next() {
            if letter != '\'' {
                continue;
            }
            if letters.next_if(|(_, next)| *next == '\'').is_none() {
                let range = quoted[at + 1..].strip_prefix('!').filter(|_| at > 0)?;
                return Some((quoted[..at].replace("''", "'"), range));
            }
        }
        return None;
    }
    let (name, range) = location.split_once('!')?;
    (!name.is_empty() && !name.contains('\'')).then(|| (name.to_owned(), range))
}

fn is_cell(text: &str) -> bool {
    let letters = text.bytes().take_while(u8::is_ascii_alphabetic).count();
    (1..=MOST_COLUMN_LETTERS).contains(&letters) && text.len() > letters && text[letters..].bytes().all(|byte| byte.is_ascii_digit())
}

fn place(location: &str, sheets: &[Target<'_>], own: &str) -> Option<String> {
    let (sheet, range) = match split_place(location) {
        Some((name, range)) => {
            let name = name.to_lowercase();
            (sheets.iter().find(|sheet| sheet.name.to_lowercase() == name)?.id, range)
        }
        None => (own, location),
    };
    let range = range.replace('$', "");
    (range.split(':').all(is_cell) && Area::parse(&range).is_some()).then(|| format!("#gid={sheet}&range={}", range.to_uppercase()))
}

pub fn usable(items: &[Linked], relations: &[Relation], sheets: &[Target<'_>], own: usize) -> Vec<Link> {
    let read = |(position, item): (usize, &Linked)| {
        let relation = match item.relation.as_deref().filter(|id| !id.is_empty()) {
            Some(id) => Some(relations.iter().find(|relation| relation.id == id)?),
            None => None,
        };
        let location = item.location.as_deref().unwrap_or_default();
        let url = match relation.map(|relation| relation.target.as_str()).filter(|target| !target.is_empty()) {
            Some(target) => {
                let target = if location.is_empty() { target.to_owned() } else { format!("{target}#{location}") };
                web_address(&target).or_else(|| contact(&target))?
            }
            None => place(location, sheets, sheets[own].id)?,
        };
        Some(Link {
            area: Area::parse(&item.reference)?,
            reference: item.reference.clone(),
            id: format!("xl-link-{}-{}", own + 1, position + 1),
            url,
            tip: item.tip.as_deref().filter(|tip| !tip.is_empty()).map(str::to_owned),
        })
    };
    items.iter().enumerate().filter_map(read).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_that_are_safe_to_open_are_kept() {
        assert_eq!(web_address(" https://a.vn/x?y=1 ").as_deref(), Some("https://a.vn/x?y=1"));
        assert!(["javascript:alert(1)", "file:///c:/a", "https://", "a.vn", "java\tscript:x"].iter().all(|text| web_address(text).is_none()));
        assert!(contact("MailTo:a@b.vn").is_some() && contact("tel:0123").is_some());
        assert!(contact("mailto:").is_none() && contact("mailto:a b").is_none() && contact("đ").is_none());
    }

    #[test]
    fn places_name_a_sheet_and_a_range() {
        let sheets = [Target { id: "a", name: "Bìa" }, Target { id: "b", name: "Kê 'khai' 1" }];
        let at = |location: &str| place(location, &sheets, "a");
        assert_eq!(at("$b$2").as_deref(), Some("#gid=a&range=B2"));
        assert_eq!(at("bìa!A1:C3").as_deref(), Some("#gid=a&range=A1:C3"));
        assert_eq!(at("'KÊ ''khai'' 1'!A1").as_deref(), Some("#gid=b&range=A1"));
        assert!(["Khác!A1", "TenVung", "A0", "XFE1", "A1:B2:C3", "''!A1", "'x", ""].iter().all(|location| at(location).is_none()));
    }
}
