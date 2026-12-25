use crate::color::color;
use crate::element::Element;
use crate::fields::Fields;
use crate::links::{links_of, Link};
use crate::ranges::{amount, marks_of, Format};
use office_paint::{Color, Run, TextStyle};
use std::ops::Range;

const LINK_COLOR: Color = Color::rgb(5, 99, 193);
const RAISED_SIZE: f32 = 0.66;
const SMALL_CAPS_SIZE: f32 = 0.7;
const HIGHEST_RAISE: f64 = 100.0;
const BOLD: f32 = 700.0;
const NORMAL: f32 = 400.0;
const NO_HIGHLIGHT: &str = "none";
const DOT: char = '•';
const FILLER: &str = "\u{34f}";

pub struct Runs {
    pub shown: String,
    pub runs: Vec<Run>,
    pub highlights: Vec<(Range<usize>, Color)>,
    pub are_highlighted: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Caps {
    None,
    Small,
    All,
}

impl Caps {
    fn read(text: Option<&str>) -> Self {
        match text {
            Some("all") => Self::All,
            Some("small") => Self::Small,
            _ => Self::None,
        }
    }

    pub fn name(self) -> Option<&'static str> {
        match self {
            Self::None => None,
            Self::Small => Some("small"),
            Self::All => Some("all"),
        }
    }

    fn within(self, outer: Self) -> Self {
        if self == Self::All || outer == Self::All { Self::All } else if self == Self::None { outer } else { self }
    }
}

struct Look<'a> {
    style: &'a TextStyle,
    weight: f32,
    caps: Caps,
    highlight: Option<Color>,
    decorates: bool,
}

pub fn flag(fields: &Fields, key: &str) -> Option<bool> {
    match fields.raw(key)?.get() {
        "true" => Some(true),
        "false" => Some(false),
        _ => None,
    }
}

pub fn highlight_of(fields: &Fields) -> Option<Option<Color>> {
    let text = fields.text("highlight").filter(|text| !text.trim().is_empty())?;
    Some(if text == NO_HIGHLIGHT { None } else { color(&text) })
}

fn pieces(text: &str, links: &[Link], marks: &[Format]) -> Vec<Range<usize>> {
    let ends = links.iter().map(|link| &link.range).chain(marks.iter().map(|mark| &mark.range)).flat_map(|range| [range.start, range.end]);
    let mut cuts: Vec<usize> = ends.chain([0, text.len()]).collect();
    cuts.sort_unstable();
    cuts.dedup();
    cuts.windows(2).map(|pair| pair[0]..pair[1]).collect()
}

impl Look<'_> {
    fn run(&self, range: Range<usize>, link: Option<&Fields>, mark: Option<&Fields>) -> Run {
        let read = |key: &str| mark.and_then(|mark| flag(mark, key));
        let ink = |fields: Option<&Fields>| fields.and_then(|fields| fields.text("color")).and_then(|text| color(&text));
        let raise = mark.and_then(|mark| mark.number("baseline")).unwrap_or(0.0).clamp(-HIGHEST_RAISE, HIGHEST_RAISE) as f32 / 100.0;
        let size = mark.and_then(|mark| amount(mark, "fontSize")).map_or(self.style.size, |size| size as f32) * if raise == 0.0 { 1.0 } else { RAISED_SIZE };
        let underline = link.map_or_else(|| read("underline").unwrap_or(false), |link| flag(link, "underline") != Some(false));
        let (inherits, base) = (self.decorates, self.style);
        let kept = |own: Option<bool>, base: bool| if inherits { own.unwrap_or(base) } else { own == Some(true) || base };
        let style = TextStyle {
            family: mark.and_then(|mark| mark.text("fontFamily")).unwrap_or_else(|| base.family.clone()),
            size,
            bold: false,
            italic: read("italic").unwrap_or(base.italic),
            underline: if link.is_some() { underline || (!inherits && base.underline) } else { kept(read("underline"), base.underline) },
            strike: kept(read("strike"), base.strike),
            color: ink(link).or_else(|| ink(mark)).unwrap_or(if link.is_some() { LINK_COLOR } else { base.color }),
        };
        let weight = read("bold").map_or(self.weight, |bold| if bold { BOLD } else { NORMAL });
        Run { range, style, weight, raise: raise / RAISED_SIZE * size }
    }

    fn is_plain(&self, run: &Run) -> bool {
        run.style == *self.style && run.weight == self.weight && run.raise == 0.0
    }
}

fn capital(letter: char) -> Option<char> {
    let mut upper = letter.to_uppercase();
    let first = upper.next().filter(|upper| *upper != letter && upper.len_utf8() == letter.len_utf8())?;
    upper.next().is_none().then_some(first)
}

fn write_capitals(shown: &mut String, range: Range<usize>) {
    let capitals: String = shown[range.clone()].chars().map(|letter| capital(letter).unwrap_or(letter)).collect();
    shown.replace_range(range, &capitals);
}

fn small_capitals(text: &str, run: Run) -> Vec<Run> {
    let small = TextStyle { size: run.style.size * SMALL_CAPS_SIZE, ..run.style.clone() };
    let mut parts: Vec<(bool, Range<usize>)> = Vec::new();
    for (index, letter) in text[run.range.clone()].char_indices() {
        let (at, is_small) = (run.range.start + index, capital(letter).is_some());
        match parts.last_mut().filter(|part| part.0 == is_small) {
            Some(part) => part.1.end = at + letter.len_utf8(),
            None => parts.push((is_small, at..at + letter.len_utf8())),
        }
    }
    parts.into_iter().map(|(is_small, range)| Run { range, style: if is_small { small.clone() } else { run.style.clone() }, ..run }).collect()
}

fn write_bullets(shown: &mut String, lines: &[Option<Fields>]) {
    let mut start = 0;
    for line in lines {
        let end = shown[start..].find('\n').map_or(shown.len(), |at| start + at);
        let sign = line.as_ref().and_then(|line| line.text("bullet"));
        let at = shown[start..end].find(|letter: char| !letter.is_whitespace()).map(|at| start + at).filter(|at| shown[*at..].starts_with(DOT));
        if let Some((at, sign)) = at.zip(sign.and_then(|sign| bullet_sign(&sign))) {
            shown.replace_range(at..at + DOT.len_utf8(), &sign);
        }
        start = end + 1;
    }
}

fn bullet_sign(sign: &str) -> Option<String> {
    let sign = if sign == "·" { "∙" } else { sign };
    let mut letters = sign.chars();
    let letter = letters.next().filter(|_| letters.next().is_none())?;
    match DOT.len_utf8() - letter.len_utf8().min(DOT.len_utf8()) {
        0 if letter.len_utf8() == DOT.len_utf8() => Some(sign.to_owned()),
        room if room == FILLER.len() => Some(format!("{letter}{FILLER}")),
        _ => None,
    }
}

fn covering<'a>(formats: impl Iterator<Item = (&'a Range<usize>, &'a Fields)>, range: &Range<usize>) -> Option<&'a Fields> {
    formats.filter(|(whole, _)| whole.start <= range.start && range.end <= whole.end).map(|(_, fields)| fields).next()
}

struct Marks {
    links: Vec<Link>,
    marks: Vec<Format>,
}

impl Marks {
    fn of(fields: &Fields, text: &str) -> Self {
        Self { links: links_of(fields, text), marks: marks_of(fields, text) }
    }

    fn at(&self, range: &Range<usize>) -> (Option<&Fields>, Option<&Fields>) {
        (covering(self.links.iter().map(|link| (&link.range, &link.fields)), range), covering(self.marks.iter().map(|mark| (&mark.range, &mark.fields)), range))
    }

    fn look<'a>(&self, fields: &Fields, (style, weight): (&'a TextStyle, f32)) -> Look<'a> {
        let denies = |key: &str| self.marks.iter().any(|mark| flag(&mark.fields, key) == Some(false));
        Look {
            style,
            weight,
            caps: Caps::read(fields.text("textCaps").as_deref()),
            highlight: fields.text("highlight").and_then(|text| color(&text)),
            decorates: (style.underline && denies("underline")) || (style.strike && denies("strike")),
        }
    }
}

pub fn look_at(element: &Element, text: &str, at: usize, base: (&TextStyle, f32)) -> Run {
    let marks = Marks::of(&element.fields, text);
    let letter = at..at + text[..].char_indices().find(|(start, _)| *start >= at).map_or(0, |(_, letter)| letter.len_utf8());
    let (link, mark) = marks.at(&letter);
    marks.look(&element.fields, base).run(letter, link, mark)
}

pub fn runs_of(element: &Element, text: &str, base: (&TextStyle, f32), lines: &[Option<Fields>]) -> Runs {
    let marks = Marks::of(&element.fields, text);
    let own = marks.look(&element.fields, base);
    let are_highlighted = own.highlight.is_none() || marks.marks.iter().any(|mark| highlight_of(&mark.fields).is_some());
    let mut result = Runs { shown: text.to_owned(), runs: Vec::new(), highlights: Vec::new(), are_highlighted };
    for range in pieces(text, &marks.links, &marks.marks) {
        let found = marks.at(&range);
        result.add(text, &own, range, found);
    }
    write_bullets(&mut result.shown, lines);
    result
}

impl Runs {
    fn add(&mut self, text: &str, own: &Look, range: Range<usize>, (link, mark): (Option<&Fields>, Option<&Fields>)) {
        let highlight = mark.and_then(highlight_of).unwrap_or(own.highlight).filter(|_| self.are_highlighted);
        self.highlights.extend(highlight.map(|color| (range.clone(), color)));
        let run = own.run(range.clone(), link, mark);
        let caps = Caps::read(mark.and_then(|mark| mark.text("caps")).as_deref()).within(own.caps);
        if caps != Caps::None {
            write_capitals(&mut self.shown, range);
        }
        if caps == Caps::Small {
            self.runs.extend(small_capitals(text, run));
        } else if !own.is_plain(&run) {
            self.runs.push(run);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runs(json: &str) -> Runs {
        let element = Element::new(Fields::parse(json).unwrap()).unwrap();
        let text = element.text();
        let lines = crate::ranges::lines_of(&element.fields, &text);
        runs_of(&element, &text, (&crate::text::style_of(&element), NORMAL), &lines)
    }

    #[test]
    fn a_run_takes_its_own_look_and_the_rest_of_the_box() {
        let found = runs(r##"{"id":"a","type":"text","text":"Doanh thu quý","color":"#111111","textDecoration":"underline","textMarks":[{"start":6,"text":"thu","bold":true,"fontSize":30,"underline":false,"baseline":30}]}"##);
        let run = found.runs.iter().find(|run| run.range == (6..9)).unwrap();
        assert_eq!((run.weight, run.style.underline, run.style.color), (BOLD, false, Color::rgb(17, 17, 17)));
        assert!((run.style.size - 19.8).abs() < 0.01 && (run.raise - 9.0).abs() < 0.01);
    }

    #[test]
    fn capitals_and_bullets_keep_the_places_of_letters() {
        let found = runs(r##"{"id":"a","type":"text","text":"• đường\nẤm","textCaps":"small","textParagraphs":[{"start":0,"text":"• đường","bullet":"-"}]}"##);
        assert_eq!(found.shown, "-\u{34f} ĐƯỜNG\nẤM");
        assert_eq!(found.runs.iter().filter(|run| run.style.size < 13.0).count(), 2);
    }

    #[test]
    fn a_run_without_highlight_leaves_a_gap() {
        let found = runs(r##"{"id":"a","type":"text","text":"ab cd","highlight":"#ffff00","textMarks":[{"start":3,"text":"cd","highlight":"none"}]}"##);
        assert_eq!(found.highlights, [(0..3, Color::rgb(255, 255, 0))]);
    }
}
