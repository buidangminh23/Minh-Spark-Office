use crate::error::SlideError;
use crate::fields::Fields;
use std::ops::Range;

const LINKS: &str = "textLinks";
const SAFE: [&str; 4] = ["https://", "http://", "mailto:", "tel:"];

pub struct Link {
    pub range: Range<usize>,
    pub fields: Fields,
}

fn is_safe(url: &str) -> bool {
    SAFE.iter().any(|scheme| url.get(..scheme.len()).is_some_and(|start| start.eq_ignore_ascii_case(scheme)))
}

fn byte_of(text: &str, unit: usize) -> Option<usize> {
    let mut units = 0;
    for (index, letter) in text.char_indices() {
        if units >= unit {
            return (units == unit).then_some(index);
        }
        units += letter.len_utf16();
    }
    (units == unit).then_some(text.len())
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

pub fn links_of(fields: &Fields, text: &str) -> Vec<Link> {
    let mut end = 0;
    let read = |link: Fields| {
        let label = link.text("text")?;
        let start = byte_of(text, link.number("start").filter(|start| *start >= 0.0)? as usize)?;
        let goes = link.text("url").is_some_and(|url| is_safe(&url)) || link.text("slideId").is_some();
        let fits = goes && start >= end && text[start..].starts_with(&label);
        fits.then(|| {
            end = start + label.len();
            Link { range: start..end, fields: link }
        })
    };
    fields.get::<Vec<Fields>>(LINKS).unwrap_or_default().into_iter().filter_map(read).collect()
}

fn common(one: impl Iterator<Item = char>, two: impl Iterator<Item = char>) -> usize {
    one.zip(two).take_while(|(one, two)| one == two).map(|(letter, _)| letter.len_utf16()).sum()
}

pub fn follow_text(fields: &mut Fields, before: &str, after: &str) -> Result<(), SlideError> {
    let Some(links) = fields.get::<Vec<Fields>>(LINKS) else { return Ok(()) };
    let (old, new) = (units(before), units(after));
    let prefix = common(before.chars(), after.chars());
    let suffix = common(before.chars().rev(), after.chars().rev()).min(old.min(new) - prefix);
    let mut kept = Vec::new();
    for mut link in links {
        let start = link.number("start").unwrap_or(0.0).max(0.0) as usize;
        let end = start + units(&link.text("text").unwrap_or_default());
        if end <= prefix {
            kept.push(link);
        } else if start >= old - suffix {
            link.set("start", &(start + new - old))?;
            kept.push(link);
        } else if prefix >= start && old - suffix <= end && end + new > start + old {
            let Some((from, to)) = byte_of(after, start).zip(byte_of(after, end + new - old)) else { continue };
            link.set("text", &after[from..to])?;
            kept.push(link);
        }
    }
    fields.set(LINKS, &kept)
}
