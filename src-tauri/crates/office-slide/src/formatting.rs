use crate::document::{Document, Grouping};
use crate::element::{Element, ElementId};
use crate::error::SlideError;
use crate::fields::{number, raw, Fields, Raw};
use crate::ranges::{line_ranges, lines_of, marks_of, retext, write_lines, write_marks, Format, EQUATION, MARKS, PARAGRAPHS};
use crate::runs::look_at;
use crate::text::{style_of, text_align, weight};
use crate::typing::{TextAlign, TextChange};
use crate::view::View;
use crate::words::changed_case;
use office_paint::TextStyle;
use std::ops::Range;

const BOLD_FROM: f32 = 700.0;

#[derive(Clone, Debug, PartialEq)]
pub struct TextLook {
    pub style: TextStyle,
    pub align: TextAlign,
    pub line_height: Option<f64>,
    pub indent: u32,
    pub raise: f32,
}

impl TextLook {
    pub fn of(element: &Element, at: Option<usize>) -> Self {
        let mut style = style_of(element);
        let base = weight(&element.fields, if element.kind == crate::element::Kind::Shape { 600.0 } else { 400.0 });
        style.bold = base >= BOLD_FROM;
        let mut look = Self { style, align: text_align(element), line_height: element.line_height(), indent: element.indent(), raise: 0.0 };
        let Some(at) = at else { return look };
        let text = element.text();
        let run = look_at(element, &text, at, (&look.style, base));
        look.raise = run.raise;
        look.style = TextStyle { bold: run.weight >= BOLD_FROM, ..run.style };
        let row = line_ranges(&text).take_while(|range| range.start <= at).count().saturating_sub(1);
        if let Some(line) = lines_of(&element.fields, &text).into_iter().nth(row).flatten() {
            look.align = TextAlign::read(line.text("textAlign").as_deref()).unwrap_or(look.align);
            look.line_height = crate::ranges::amount(&line, "lineHeight").or(look.line_height);
            look.indent = crate::ranges::amount(&line, "indentLevel").map_or(look.indent, |level| level as u32);
        }
        look
    }
}

type Entry = (&'static str, Option<Raw>);

fn run_entry(change: &TextChange) -> Result<Option<Entry>, SlideError> {
    Ok(Some(match change {
        TextChange::Bold(on) => ("bold", Some(raw(on)?)),
        TextChange::Italic(on) => ("italic", Some(raw(on)?)),
        TextChange::Underline(on) => ("underline", Some(raw(on)?)),
        TextChange::Strike(on) => ("strike", Some(raw(on)?)),
        TextChange::Color(color) => ("color", Some(raw(&crate::color::css(*color))?)),
        TextChange::Highlight(color) => ("highlight", Some(raw(&color.map_or_else(|| "none".to_owned(), crate::color::css))?)),
        TextChange::Font(font) => ("fontFamily", Some(raw(font)?)),
        TextChange::Size(size) => ("fontSize", Some(number(*size)?)),
        TextChange::Raise(0.0) => ("baseline", None),
        TextChange::Raise(raise) => ("baseline", Some(number(*raise)?)),
        TextChange::Caps(caps) => ("caps", caps.name().map(raw).transpose()?),
        _ => return Ok(None),
    }))
}

fn line_entry(change: &TextChange) -> Result<Option<Entry>, SlideError> {
    Ok(Some(match change {
        TextChange::Align(align) => ("textAlign", Some(raw(align.name())?)),
        TextChange::LineHeight(height) => ("lineHeight", Some(number(*height)?)),
        TextChange::Indent(0) => ("indentLevel", None),
        TextChange::Indent(level) => ("indentLevel", Some(raw(level)?)),
        _ => return Ok(None),
    }))
}

fn put(fields: &mut Fields, (key, value): &Entry) {
    match value {
        Some(value) => fields.put(key, value.clone()),
        None => fields.remove(key),
    }
}

fn marked(marks: Vec<Format>, range: &Range<usize>, entry: &Entry) -> Vec<Format> {
    let mut kept = Vec::new();
    let mut free = range.start;
    let fresh = |range: Range<usize>| {
        let mut fields = Fields::default();
        put(&mut fields, entry);
        Format { range, fields }
    };
    for mark in marks {
        let inner = mark.range.start.max(range.start)..mark.range.end.min(range.end);
        if inner.is_empty() || mark.fields.raw(EQUATION).is_some() {
            free = if inner.is_empty() { free } else { free.max(inner.end) };
            kept.push(mark);
            continue;
        }
        kept.push(fresh(free..inner.start.max(free)));
        kept.push(Format { range: mark.range.start..inner.start, fields: mark.fields.clone() });
        let mut fields = mark.fields.clone();
        put(&mut fields, entry);
        kept.push(Format { range: inner.clone(), fields });
        kept.push(Format { range: inner.end..mark.range.end, fields: mark.fields });
        free = inner.end;
    }
    kept.push(fresh(free..range.end.max(free)));
    kept.sort_by_key(|mark| (mark.range.start, mark.range.end));
    kept
}

fn overridden(change: &TextChange) -> (&'static [&'static str], &'static [&'static str]) {
    match change {
        TextChange::Bold(_) => (&["bold"], &[]),
        TextChange::Italic(_) => (&["italic"], &[]),
        TextChange::Underline(_) => (&["underline"], &[]),
        TextChange::Strike(_) => (&["strike"], &[]),
        TextChange::Color(_) => (&["color"], &[]),
        TextChange::Highlight(_) => (&["highlight"], &[]),
        TextChange::Font(_) => (&["fontFamily"], &[]),
        TextChange::Size(_) => (&["fontSize"], &[]),
        TextChange::Caps(_) => (&["caps"], &[]),
        TextChange::WordArt(_) => (&["color", "bold"], &[]),
        TextChange::Clear => (&["bold", "italic", "underline", "strike", "color", "highlight", "fontFamily", "fontSize", "caps", "baseline"], &[]),
        TextChange::Align(_) => (&[], &["textAlign"]),
        TextChange::LineHeight(_) => (&[], &["lineHeight"]),
        TextChange::Indent(_) => (&[], &["indentLevel"]),
        TextChange::Bullets(_) | TextChange::Numbering(_) => (&[], &["bullet", "number"]),
        _ => (&[], &[]),
    }
}

pub(crate) fn strip_keys(fields: &mut Fields, text: &str, (run_keys, line_keys): (&[&str], &[&str])) -> Result<(), SlideError> {
    if fields.raw(MARKS).is_some() && !run_keys.is_empty() {
        let mut marks = marks_of(fields, text);
        marks.iter_mut().for_each(|mark| run_keys.iter().for_each(|key| mark.fields.remove(key)));
        write_marks(fields, text, marks)?;
    }
    if fields.raw(PARAGRAPHS).is_some() && !line_keys.is_empty() {
        let mut lines = lines_of(fields, text);
        lines.iter_mut().flatten().for_each(|line| line_keys.iter().for_each(|key| line.remove(key)));
        write_lines(fields, text, lines)?;
    }
    Ok(())
}

fn format_lines(fields: &mut Fields, text: &str, range: &Range<usize>, entry: &Entry) -> Result<(), SlideError> {
    let mut lines = lines_of(fields, text);
    let touched = |line: &Range<usize>| line.start <= range.end && line.end >= range.start;
    for (line, _) in lines.iter_mut().zip(line_ranges(text)).filter(|(_, range)| touched(range)) {
        put(line.get_or_insert_with(Fields::default), entry);
    }
    write_lines(fields, text, lines)
}

fn put_case(fields: &mut Fields, text: &str, range: &Range<usize>, change: &TextChange) -> Result<bool, SlideError> {
    let TextChange::Case(case) = change else { return Ok(false) };
    let after = format!("{}{}{}", &text[..range.start], changed_case(&text[range.clone()], *case), &text[range.end..]);
    retext(fields, text, &after)?;
    fields.set("text", &after)?;
    Ok(true)
}

pub(crate) fn format_whole(fields: &mut Fields, text: &str, change: &TextChange) -> Result<(), SlideError> {
    if put_case(fields, text, &(0..text.len()), change)? {
        return Ok(());
    }
    if let (TextChange::Raise(_), Some(entry)) = (change, run_entry(change)?) {
        let marks = marked(marks_of(fields, text), &(0..text.len()), &entry);
        return write_marks(fields, text, marks);
    }
    strip_keys(fields, text, overridden(change))?;
    change.write(fields)
}

impl Document {
    pub fn format_text(&mut self, slide: usize, ids: &[ElementId], change: &TextChange) -> Result<(), SlideError> {
        self.format_all(slide, ids, std::slice::from_ref(change))
    }

    pub fn format_all(&mut self, slide: usize, ids: &[ElementId], changes: &[TextChange]) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, ids, |element, fields| {
            if !element.holds_text() {
                return Ok(());
            }
            let text = element.text();
            changes.iter().try_for_each(|change| format_whole(fields, &text, change))
        })
    }

    pub fn format_range(&mut self, slide: usize, id: &ElementId, range: Range<usize>, change: &TextChange) -> Result<(), SlideError> {
        let (run, line) = (run_entry(change)?, line_entry(change)?);
        if range.is_empty() || (run.is_none() && line.is_none() && !matches!(change, TextChange::Case(_) | TextChange::Clear)) {
            return self.format_text(slide, std::slice::from_ref(id), change);
        }
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |element, fields| {
            let text = element.text();
            let has_place = range.end <= text.len() && text.is_char_boundary(range.start) && text.is_char_boundary(range.end);
            if !has_place || put_case(fields, &text, &range, change)? {
                return Ok(());
            }
            if let Some(entry) = &line {
                return format_lines(fields, &text, &range, entry);
            }
            let marks = marks_of(fields, &text);
            let marks = match &run {
                Some(entry) => marked(marks, &range, entry),
                None => overridden(change).0.iter().fold(marks, |marks, key| marked(marks, &range, &(key, None))),
            };
            write_marks(fields, &text, marks)
        })
    }
}

impl View {
    pub fn format_text(&self, document: &mut Document, change: &TextChange) -> Result<(), SlideError> {
        if self.format_cells(document, change)? {
            return Ok(());
        }
        match (&self.editing, self.text_selection()) {
            (Some(editing), Some(range)) => document.format_range(self.slide, &editing.id, range, change),
            _ => document.format_text(self.slide, &self.selection, change),
        }
    }

    pub fn text_look(&self, element: &Element) -> TextLook {
        let is_edited = self.editing.as_ref().is_some_and(|editing| editing.id == element.id);
        TextLook::of(element, self.text_selection().filter(|_| is_edited).map(|range| if range.is_empty() { range.start.saturating_sub(1) } else { range.start }))
    }
}
