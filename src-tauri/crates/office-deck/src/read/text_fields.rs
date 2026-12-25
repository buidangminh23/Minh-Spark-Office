use super::env::Env;
use super::text::{Body, Paragraph, Role, Run};
use super::text_style::{Marker, Spacing, TextStyle};
use crate::js::{self, Fields, Object};
use crate::symbols::symbol;
use serde_json::Value;

const LINE_FACTOR: f64 = 1.2;
const MAX_INDENT: usize = 8;

pub fn font_stack(face: &str) -> String {
    format!("'{face}', 'Segoe UI', sans-serif")
}

fn alignment(name: &str) -> &'static str {
    match name {
        "ctr" => "center",
        "r" => "right",
        "just" => "justify",
        _ => "left",
    }
}

fn line_height(style: &TextStyle) -> f64 {
    js::hundredth(style.line_height.unwrap_or(1.0) * LINE_FACTOR)
}

pub struct Defaults {
    pub size: f64,
    pub align: &'static str,
}

struct Writer<'a> {
    body: &'a Body,
    defaults: &'a Defaults,
    scale: f64,
    align: &'static str,
}

pub fn write(element: &mut Object, body: &Body, env: &Env, defaults: &Defaults) {
    let align = body.style.align.as_deref().map_or(defaults.align, alignment);
    let writer = Writer { body, defaults, scale: env.points_to_canvas(), align };
    element.put("text", body.text.as_str());
    put_list(element, "textLinks", body.links.clone());
    if !body.slide_number && body.date_format.is_none() {
        put_list(element, "textMarks", writer.marks());
        put_list(element, "textParagraphs", body.paragraphs.iter().filter_map(|paragraph| writer.paragraph(paragraph)).collect());
    }
    writer.style(element);
    writer.placement(element);
}

fn put_list(element: &mut Object, name: &str, items: Vec<Object>) {
    if !items.is_empty() {
        element.put(name, items);
    }
}

impl Writer<'_> {
    fn size(&self, style: &TextStyle) -> f64 {
        js::tenth(style.size.unwrap_or(self.defaults.size) * self.body.font_scale * self.scale)
    }

    fn style(&self, element: &mut Object) {
        let style = &self.body.style;
        let on = |flag: Option<bool>| flag == Some(true);
        element.put_some("textCaps", self.body.caps.clone());
        element.put("fontFamily", font_stack(style.font.as_deref().unwrap_or(&self.body.fallback_font)));
        element.put_number("fontSize", self.size(style));
        element.put("fontWeight", if on(style.bold) { "bold" } else { "normal" });
        element.put("fontStyle", if on(style.italic) { "italic" } else { "normal" });
        element.put("textDecoration", if on(style.underline) { "underline" } else if on(style.strike) { "line-through" } else { "none" });
        element.put("color", style.color.as_deref().unwrap_or("#000000"));
        element.put_flag("strikethrough", on(style.strike) && on(style.underline));
        element.put_some("textGradient", style.gradient.clone().filter(|gradient| !gradient.is_empty()));
        element.put_some("textOutline", style.outline.clone());
        element.put_some("textGlow", style.glow.clone());
        element.put_some("highlight", style.highlight.clone());
        if let Some(spacing) = style.spacing {
            element.put_number("letterSpacing", js::tenth(spacing * self.scale));
        }
    }

    fn placement(&self, element: &mut Object) {
        element.put_some("textDirection", self.body.direction);
        if self.body.columns > 1.0 {
            element.put_number("textColumns", self.body.columns);
        }
        if self.body.slide_number {
            element.put("field", "slide-number");
        }
        if let Some(format) = self.body.date_format {
            element.put("field", "date");
            element.put("fieldFormat", format);
        }
        element.put("textAlign", self.align);
        element.put("verticalAlign", self.body.anchor);
        element.put_number("lineHeight", line_height(&self.body.style));
    }

    fn marks(&self) -> Vec<Object> {
        let mut marks: Vec<Object> = Vec::new();
        for run in &self.body.runs {
            let mut format = Object::new();
            match (&run.style, &run.equation) {
                (Some(style), _) => self.mark(style, run.role, &mut format),
                (None, Some(equation)) => format.put("equation", equation.as_str()),
                (None, None) => {}
            }
            if !format.is_empty() {
                add_mark(&mut marks, run, format);
            }
        }
        marks
    }

    fn mark(&self, style: &TextStyle, role: Role, mark: &mut Object) {
        let own = &self.body.style;
        let text = role != Role::Bullet;
        let face = |style: &TextStyle| style.font.clone().unwrap_or_else(|| self.body.fallback_font.clone());
        let color = |style: &TextStyle| style.color.clone().unwrap_or_else(|| self.body.fallback_color.clone());
        let painted = |style: &TextStyle| style.gradient.as_deref().is_some_and(|gradient| !gradient.is_empty());
        if face(style) != face(own) {
            mark.put("fontFamily", font_stack(&face(style)));
        }
        if self.size(style) != self.size(own) {
            mark.put_number("fontSize", self.size(style));
        }
        if role != Role::Link && (color(style) != color(own) || (painted(own) && !painted(style))) {
            mark.put("color", color(style));
        }
        if text && style.highlight != own.highlight {
            mark.put("highlight", style.highlight.as_deref().unwrap_or("none"));
        }
        self.flags(style, role, mark);
        if text {
            mark.put_some("baseline", style.baseline.filter(|baseline| *baseline != 0.0).map(js::number));
            mark.put_some("caps", style.caps.clone().filter(|caps| self.body.caps.is_none() && caps != "none"));
        }
    }

    fn flags(&self, style: &TextStyle, role: Role, mark: &mut Object) {
        let own = &self.body.style;
        let flags = [
            ("bold", style.bold, own.bold, true),
            ("italic", style.italic, own.italic, true),
            ("underline", style.underline, own.underline, role == Role::Plain),
            ("strike", style.strike, own.strike, role != Role::Bullet),
        ];
        for (name, value, base, _) in flags.into_iter().filter(|(_, _, _, usable)| *usable) {
            if value.unwrap_or(false) != base.unwrap_or(false) {
                mark.put(name, value.unwrap_or(false));
            }
        }
    }

    fn paragraph(&self, paragraph: &Paragraph) -> Option<Object> {
        let style = &paragraph.style;
        let mut format = Object::new();
        let align = style.align.as_deref().map_or(self.defaults.align, alignment);
        if align != self.align {
            format.put("textAlign", align);
        }
        if line_height(style) != line_height(&self.body.style) {
            format.put_number("lineHeight", line_height(style));
        }
        let size = paragraph.size.unwrap_or(self.defaults.size);
        for (name, spacing, shown) in [("spaceBefore", style.space_before, paragraph.first), ("spaceAfter", style.space_after, paragraph.last)] {
            let space = spacing.filter(|_| shown).map(|spacing| self.space(spacing, size));
            format.put_some(name, space.filter(|space| *space > 0.0).map(js::number));
        }
        let marked = matches!(style.marker, Some(Marker::Character(_) | Marker::Number { .. }));
        if paragraph.level > 0 && !paragraph.listed && paragraph.first && !marked && !paragraph.text.trim().is_empty() {
            format.put("indentLevel", paragraph.level.min(MAX_INDENT));
        }
        format.put_flag("rtl", style.rtl == Some(true));
        if paragraph.listed {
            put_marker(&mut format, style);
        }
        if format.is_empty() {
            return None;
        }
        format.put("start", paragraph.start);
        format.put("text", paragraph.text.as_str());
        Some(format)
    }

    fn space(&self, spacing: Spacing, size: f64) -> f64 {
        let points = match spacing {
            Spacing::Points(points) => points,
            Spacing::Share(share) => share * size * LINE_FACTOR,
        };
        js::tenth(points * self.scale)
    }
}

fn put_marker(format: &mut Object, style: &TextStyle) {
    match &style.marker {
        Some(Marker::Character(character)) => format.put_some("bullet", bullet_sign(character, style.marker_font.as_deref())),
        Some(Marker::Number { start, kind }) if kind != "arabicPeriod" => {
            let mut number = Object::new();
            number.put("type", kind.as_str());
            number.put_number("start", *start);
            format.put("number", number);
        }
        _ => {}
    }
}

fn bullet_sign(text: &str, font: Option<&str>) -> Option<String> {
    let mut characters = text.chars();
    let (Some(own), None) = (characters.next(), characters.next()) else { return None };
    let sign = match font {
        Some(font) => symbol(font, u32::from(own))?,
        None => own,
    };
    let usable = sign.len_utf16() == 1 && !sign.is_whitespace() && sign != '•' && !('\u{e000}'..='\u{f8ff}').contains(&sign);
    usable.then(|| sign.to_string())
}

fn add_mark(marks: &mut Vec<Object>, run: &Run, mut format: Object) {
    if let Some(last) = marks.last_mut().filter(|_| run.equation.is_none()) {
        let start = last.get("start").and_then(Value::as_u64).unwrap_or(0) as usize;
        let text = last.get("text").and_then(Value::as_str).unwrap_or_default();
        let joins = start + js::utf16_len(text) == run.start && last.len() == format.len() + 2 && format.iter().all(|(key, value)| last.get(key) == Some(value));
        if joins {
            let joined = format!("{text}{}", run.text);
            last.put("text", joined);
            return;
        }
    }
    format.put("start", run.start);
    format.put("text", run.text.as_str());
    marks.push(format);
}
