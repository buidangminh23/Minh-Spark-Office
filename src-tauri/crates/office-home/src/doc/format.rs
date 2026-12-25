use super::menus::{SIZES, STYLES};
use crate::app::App;
use crate::Act;
use office_doc::{BlockStyle, Document, Format, ListKind, MarkKind, TextAlign};

const SPACE: f64 = 12.0;
const BODY_SIZE: f64 = 12.0;

pub(super) const QUOTE: &str = "quote";

pub(super) const MARKS: [(Act, MarkKind); 6] =
    [(Act::Bold, MarkKind::Bold), (Act::Italic, MarkKind::Italic), (Act::Underline, MarkKind::Underline), (Act::Strike, MarkKind::Strike), (Act::Subscript, MarkKind::Subscript), (Act::Superscript, MarkKind::Superscript)];
pub(super) const ALIGNS: [(Act, TextAlign); 4] = [(Act::Left, TextAlign::Left), (Act::Center, TextAlign::Center), (Act::Right, TextAlign::Right), (Act::Justify, TextAlign::Justify)];
pub(super) const LISTS: [(Act, ListKind); 3] = [(Act::Bullets, ListKind::Bullet), (Act::Numbers, ListKind::Numbered), (Act::Checklist, ListKind::Task)];

fn known<T: Copy>(rows: &[(Act, T)], act: Act) -> Option<T> {
    rows.iter().find(|(own, _)| *own == act).map(|(_, value)| *value)
}

fn next_size(size: f64, up: bool) -> f64 {
    let mut sizes = SIZES.iter().filter_map(|size| size.parse::<f64>().ok());
    if up { sizes.find(|known| *known > size) } else { sizes.rfind(|known| *known < size) }.unwrap_or(size)
}

fn style_named(id: &str) -> BlockStyle {
    match id {
        "normal" => BlockStyle::Paragraph,
        "code" => BlockStyle::Code,
        _ => id.strip_prefix('h').and_then(|level| level.parse().ok()).map_or_else(|| BlockStyle::Named(id.to_owned()), BlockStyle::Heading),
    }
}

pub(super) fn style_id(format: &Format) -> String {
    match &format.style {
        _ if format.quoted => QUOTE.to_owned(),
        BlockStyle::Paragraph => "normal".to_owned(),
        BlockStyle::Heading(level) => format!("h{level}"),
        BlockStyle::Named(id) => id.clone(),
        BlockStyle::Code => "code".to_owned(),
    }
}

pub(super) fn style_name(id: &str) -> &str {
    STYLES.iter().find(|(known, _)| *known == id).map_or(id, |(_, name)| name)
}

fn put_style(document: &mut Document, id: &str) {
    document.as_one(|document| {
        let quoted = document.format().is_some_and(|format| format.quoted);
        if quoted || id == QUOTE {
            document.toggle_quote();
        }
        if id != QUOTE {
            document.set_block_style(&style_named(id));
        }
    });
}

fn put_spacing(document: &mut Document, value: &str) {
    let Some(format) = document.format() else { return };
    let (before, after) = (format.space_before, format.space_after);
    match value {
        "before" => document.set_spacing(Some(SPACE), after),
        "no-before" => document.set_spacing(Some(0.0), after),
        "after" => document.set_spacing(before, Some(SPACE)),
        "no-after" => document.set_spacing(before, Some(0.0)),
        _ => document.set_spacing(None, None),
    }
}

impl App {
    pub(super) fn doc_format_act(&self, act: Act, value: &str) -> bool {
        if let Some(kind) = known(&MARKS, act) {
            self.change_doc(|document| document.toggle(kind));
        } else if let Some(align) = known(&ALIGNS, act) {
            self.change_doc(|document| document.set_align(align));
        } else if let Some(list) = known(&LISTS, act) {
            self.change_doc(|document| document.toggle_list(list));
        } else {
            return self.doc_look_act(act, value);
        }
        true
    }

    fn doc_look_act(&self, act: Act, value: &str) -> bool {
        let given = (!value.is_empty()).then_some(value);
        match act {
            Act::Font => self.change_doc(|document| document.set_font(given)),
            Act::Size => self.change_doc(|document| document.set_font_size(value.parse().ok())),
            Act::Bigger | Act::Smaller => self.step_size(act == Act::Bigger),
            Act::Ink => self.change_doc(|document| document.set_color(given)),
            Act::Highlight => self.change_doc(|document| document.set_highlight(given)),
            Act::ClearFormat => self.change_doc(Document::clear_format),
            Act::LineHeight => self.change_doc(|document| document.set_line_height(value.parse().ok())),
            Act::Spacing => self.change_doc(|document| put_spacing(document, value)),
            Act::BlockStyle => self.change_doc(|document| put_style(document, value)),
            Act::ParagraphSetting => self.put_paragraph_setting(value),
            Act::TextEffect => self.change_doc(|document| document.set_text_effect(given)),
            Act::UnderlineStyle => self.change_doc(|document| document.set_underline(value, None)),
            Act::Quote => self.change_doc(Document::toggle_quote),
            Act::Indent => self.change_doc(|document| document.indent(true)),
            Act::Outdent => self.change_doc(|document| document.indent(false)),
            Act::Painter => self.pick_brush(),
            _ => return false,
        }
        true
    }

    fn step_size(&self, up: bool) {
        let size = self.with_writing(|writing| writing.document.format().map(|format| writing.view.font_of(&format).1)).flatten().unwrap_or(BODY_SIZE);
        self.change_doc(|document| document.set_font_size(Some(next_size(size, up))));
    }
}
