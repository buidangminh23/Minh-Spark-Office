use crate::error::SlideError;
use crate::fields::Fields;
use std::ops::Range;

pub const MARKS: &str = "textMarks";
pub const PARAGRAPHS: &str = "textParagraphs";
const LINKS: &str = "textLinks";
const START: &str = "start";
const TEXT: &str = "text";
pub const EQUATION: &str = "equation";
const LONGEST_AMOUNTS: [(&str, f64); 5] = [("fontSize", 4000.0), ("lineHeight", 100.0), ("spaceBefore", 1584.0), ("spaceAfter", 1584.0), ("indentLevel", 8.0)];

#[derive(Clone, Debug)]
pub struct Format {
    pub range: Range<usize>,
    pub fields: Fields,
}

pub fn amount(fields: &Fields, key: &str) -> Option<f64> {
    let most = LONGEST_AMOUNTS.iter().find(|(known, _)| *known == key).map_or(f64::MAX, |(_, most)| *most);
    fields.number(key).filter(|value| *value > 0.0 && *value <= most)
}

pub fn byte_of(text: &str, unit: usize) -> Option<usize> {
    let mut units = 0;
    for (index, letter) in text.char_indices() {
        if units >= unit {
            return (units == unit).then_some(index);
        }
        units += letter.len_utf16();
    }
    (units == unit).then_some(text.len())
}

pub fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

struct Places<'a> {
    text: &'a str,
    known: (usize, usize),
}

impl<'a> Places<'a> {
    fn new(text: &'a str) -> Self {
        Self { text, known: (0, 0) }
    }

    fn byte(&mut self, unit: usize) -> Option<usize> {
        if unit < self.known.0 {
            self.known = (0, 0);
        }
        let byte = self.known.1 + byte_of(&self.text[self.known.1..], unit - self.known.0)?;
        self.known = (unit, byte);
        Some(byte)
    }

    fn unit(&mut self, byte: usize) -> usize {
        if byte < self.known.1 {
            self.known = (0, 0);
        }
        self.known = (self.known.0 + units(&self.text[self.known.1..byte]), byte);
        self.known.0
    }
}

fn anchored(fields: &Fields, key: &str, text: &str) -> Vec<Format> {
    let mut places = Places::new(text);
    let read = |fields: Fields| {
        let label = fields.get::<String>(TEXT)?;
        let start = places.byte(fields.number(START).filter(|start| *start >= 0.0 && start.fract() == 0.0)? as usize)?;
        text[start..].starts_with(&label).then(|| Format { range: start..start + label.len(), fields })
    };
    fields.get::<Vec<Option<Fields>>>(key).unwrap_or_default().into_iter().flatten().filter_map(read).collect()
}

fn is_formatted(fields: &Fields) -> bool {
    fields.keys().any(|key| key != START && key != TEXT)
}

pub fn marks_of(fields: &Fields, text: &str) -> Vec<Format> {
    if fields.text("field").is_some() {
        return Vec::new();
    }
    let mut marks = anchored(fields, MARKS, text);
    marks.retain(|mark| !mark.range.is_empty() && is_formatted(&mark.fields));
    marks.sort_by_key(|mark| mark.range.start);
    let mut end = 0;
    marks.retain_mut(|mark| {
        let is_free = mark.range.start >= end;
        end = if is_free { mark.range.end } else { end };
        is_free
    });
    marks
}

pub fn line_ranges(text: &str) -> impl Iterator<Item = Range<usize>> + '_ {
    let mut start = 0;
    text.split('\n').map(move |line| {
        let range = start..start + line.len();
        start = range.end + 1;
        range
    })
}

pub fn lines_of(fields: &Fields, text: &str) -> Vec<Option<Fields>> {
    let mut lines = vec![None; text.matches('\n').count() + 1];
    if fields.text("field").is_some() || fields.raw(PARAGRAPHS).is_none() {
        return lines;
    }
    let ranges: Vec<_> = line_ranges(text).collect();
    for paragraph in anchored(fields, PARAGRAPHS, text) {
        let Ok(first) = ranges.binary_search_by_key(&paragraph.range.start, |range| range.start) else { continue };
        let Some(last) = ranges[first..].iter().position(|range| range.end == paragraph.range.end) else { continue };
        lines[first..=first + last].fill(Some(paragraph.fields));
    }
    lines
}

fn is_same_format(one: &Fields, two: &Fields) -> bool {
    let bare = |fields: &Fields| {
        let mut kept: Vec<_> = fields.keys().filter(|key| *key != START && *key != TEXT).map(|key| (key.to_owned(), fields.raw(key).map(|raw| raw.get().to_owned()))).collect();
        kept.sort();
        kept
    };
    bare(one) == bare(two)
}

fn write(fields: &mut Fields, key: &str, text: &str, formats: Vec<Format>) -> Result<(), SlideError> {
    let mut places = Places::new(text);
    let mut written = Vec::with_capacity(formats.len());
    for Format { range, fields: mut format } in formats {
        format.set(START, &places.unit(range.start))?;
        format.set(TEXT, &text[range])?;
        written.push(format);
    }
    if written.is_empty() {
        fields.remove(key);
        return Ok(());
    }
    fields.set(key, &written)
}

pub fn write_marks(fields: &mut Fields, text: &str, marks: Vec<Format>) -> Result<(), SlideError> {
    let mut kept: Vec<Format> = Vec::with_capacity(marks.len());
    for mark in marks.into_iter().filter(|mark| !mark.range.is_empty() && is_formatted(&mark.fields)) {
        match kept.last_mut().filter(|last| last.range.end == mark.range.start && last.fields.raw(EQUATION).is_none() && is_same_format(&last.fields, &mark.fields)) {
            Some(last) => last.range.end = mark.range.end,
            None => kept.push(mark),
        }
    }
    write(fields, MARKS, text, kept)
}

pub fn write_lines(fields: &mut Fields, text: &str, lines: Vec<Option<Fields>>) -> Result<(), SlideError> {
    let formats = line_ranges(text).zip(lines).filter_map(|(range, line)| line.filter(is_formatted).map(|fields| Format { range, fields })).collect();
    write(fields, PARAGRAPHS, text, formats)
}

pub fn retext(fields: &mut Fields, before: &str, after: &str) -> Result<(), SlideError> {
    let mut places = (Places::new(before), Places::new(after));
    for key in [MARKS, PARAGRAPHS, LINKS] {
        let mut formats = anchored(fields, key, before);
        for format in &mut formats {
            let mut moved = |at: usize| places.1.byte(places.0.unit(at)).unwrap_or(after.len());
            format.range = moved(format.range.start)..moved(format.range.end);
        }
        if !formats.is_empty() {
            write(fields, key, after, formats)?;
        }
    }
    Ok(())
}

pub struct Change<'a> {
    pub range: Range<usize>,
    pub text: &'a str,
}

fn source_of(text: &str, range: &Range<usize>) -> Option<usize> {
    let is_letter = |at: usize| text.as_bytes().get(at).is_some_and(|byte| *byte != b'\n');
    if !range.is_empty() && is_letter(range.start) {
        return Some(range.start);
    }
    match range.start.checked_sub(1).filter(|at| is_letter(*at)) {
        Some(before) => Some(before),
        None => Some(range.start).filter(|at| is_letter(*at)),
    }
}

fn moved_mark(mark: Format, before: &str, change: &Change) -> Vec<Format> {
    let (range, removed) = (mark.range.clone(), &change.range);
    let is_equation = mark.fields.raw(EQUATION).is_some();
    if is_equation && range.start < removed.end && range.end > removed.start {
        return Vec::new();
    }
    let after = |at: usize| at - removed.end + removed.start + change.text.len();
    let owns = !is_equation && source_of(before, removed).is_some_and(|at| range.contains(&at));
    let parts = [
        (range.start < removed.start).then(|| range.start..range.end.min(removed.start)),
        owns.then(|| removed.start..removed.start + change.text.len()),
        (range.end > removed.end).then(|| after(range.start.max(removed.end))..after(range.end)),
    ];
    let mut kept: Vec<Format> = Vec::new();
    for part in parts.into_iter().flatten().filter(|part| !part.is_empty()) {
        match kept.last_mut().filter(|last| last.range.end == part.start) {
            Some(last) => last.range.end = part.end,
            None => kept.push(Format { range: part, fields: mark.fields.clone() }),
        }
    }
    kept
}

fn moved_lines(lines: &[Option<Fields>], before: &str, change: &Change) -> Vec<Option<Fields>> {
    let line_at = |at: usize| before[..at].matches('\n').count();
    let (first, last) = (line_at(change.range.start), line_at(change.range.end));
    let has_head = before[..change.range.start].chars().next_back().is_some_and(|letter| letter != '\n');
    let has_tail = before[change.range.end..].chars().next().is_some_and(|letter| letter != '\n');
    let added = change.text.matches('\n').count();
    let ends_empty = change.text.ends_with('\n');
    let source = |index: usize| match index {
        0 if has_head => first,
        0 if added == 0 && has_tail => last,
        index if index == added && added > 0 && (has_tail || ends_empty) => last,
        index => (first + index).min(last),
    };
    let mut kept = lines[..first].to_vec();
    kept.extend((0..=added).map(|index| lines[source(index)].clone()));
    kept.extend_from_slice(&lines[last + 1..]);
    kept
}

pub fn follow_change(fields: &mut Fields, before: &str, after: &str, change: &Change) -> Result<(), SlideError> {
    let is_new_line = change.range.is_empty() && change.text.ends_with('\n') && before[..change.range.start].ends_with('\n');
    let shifted = is_new_line.then(|| format!("\n{}", &change.text[..change.text.len() - 1]));
    let start = change.range.start - usize::from(is_new_line);
    let end = if is_new_line { start } else { change.range.end };
    let change = Change { range: start..end, text: shifted.as_deref().unwrap_or(change.text) };
    if fields.raw(MARKS).is_some() {
        let marks = marks_of(fields, before).into_iter().flat_map(|mark| moved_mark(mark, before, &change)).collect();
        write_marks(fields, after, marks)?;
    }
    if fields.raw(PARAGRAPHS).is_some() {
        let lines = moved_lines(&lines_of(fields, before), before, &change);
        write_lines(fields, after, lines)?;
    }
    Ok(())
}

pub fn change_between<'a>(before: &str, after: &'a str) -> Change<'a> {
    let prefix: usize = before.chars().zip(after.chars()).take_while(|(one, two)| one == two).map(|(letter, _)| letter.len_utf8()).sum();
    let (old, new) = (&before[prefix..], &after[prefix..]);
    let suffix: usize = old.chars().rev().zip(new.chars().rev()).take_while(|(one, two)| one == two).map(|(letter, _)| letter.len_utf8()).sum();
    Change { range: prefix..before.len() - suffix, text: &after[prefix..after.len() - suffix] }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXT_NOW: &str = "Tên 👍 dự án\nHai";

    fn sample() -> Fields {
        Fields::parse(r##"{"textMarks":[{"start":0,"text":"Tên","bold":true,"later":1},{"start":4,"text":"👍 dự","color":"#ff0000"}],"textParagraphs":[{"start":0,"text":"Tên 👍 dự án\nHai","textAlign":"right"}]}"##).unwrap()
    }

    fn typed(range: Range<usize>, text: &str) -> (String, Fields) {
        let mut after = TEXT_NOW.to_owned();
        after.replace_range(range.clone(), text);
        let mut fields = sample();
        follow_change(&mut fields, TEXT_NOW, &after, &Change { range, text }).unwrap();
        (after, fields)
    }

    fn marked(text: &str, fields: &Fields) -> Vec<String> {
        marks_of(fields, text).into_iter().map(|mark| text[mark.range].to_owned()).collect()
    }

    #[test]
    fn letters_typed_inside_a_mark_join_it() {
        let (text, fields) = typed(4..4, "!");
        assert_eq!(marked(&text, &fields), ["Tên!", "👍 dự"]);
        assert!(fields.raw(MARKS).unwrap().get().contains(r#""later":1"#));
        let at = TEXT_NOW.find("dự").unwrap();
        let (text, fields) = typed(at..at + 1, "D");
        assert_eq!(marked(&text, &fields), ["Tên", "👍 Dự"]);
    }

    #[test]
    fn a_removed_mark_goes_away_and_new_lines_keep_their_look() {
        let (text, fields) = typed(0.."Tên ".len(), "");
        assert_eq!(marked(&text, &fields), ["👍 dự"]);
        let end = TEXT_NOW.find('\n').unwrap();
        let (text, fields) = typed(end..end, "\nmới");
        assert_eq!(lines_of(&fields, &text).iter().filter(|line| line.is_some()).count(), 3);
    }

    #[test]
    fn a_mark_that_moved_from_its_text_is_ignored() {
        assert_eq!(marked("Khác", &sample()), Vec::<String>::new());
        assert!(lines_of(&sample(), "Khác")[0].is_none());
    }

    #[test]
    fn the_changed_part_is_found() {
        let change = change_between("một hai ba", "một bốn ba");
        assert_eq!((change.range, change.text), (6..9, "bốn"));
        let change = change_between("aa", "aaa");
        assert_eq!((change.range, change.text), (2..2, "a"));
    }
}
