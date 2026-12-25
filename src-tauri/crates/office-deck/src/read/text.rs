use super::env::Env;
use super::placeholder::{Placeholder, Slot};
use super::text_style::{number_label, Marker, TextStyle};
use crate::dates;
use crate::js::{self, Fields, Object};
use crate::links::safe_url;
use crate::omml;
use crate::xml::Node;
use std::rc::Rc;

const MAX_LEVEL: usize = 8;
const MAX_COLUMNS: f64 = 4.0;
const MAX_NUMBER: f64 = 32_767.0;

#[derive(Clone, Copy, PartialEq)]
pub enum Role {
    Plain,
    Link,
    Bullet,
}

#[derive(Clone)]
pub struct Run {
    pub start: usize,
    pub text: String,
    pub equation: Option<String>,
    pub style: Option<Rc<TextStyle>>,
    pub role: Role,
}

pub struct Paragraph {
    pub start: usize,
    pub text: String,
    pub style: Rc<TextStyle>,
    pub level: usize,
    pub size: Option<f64>,
    pub listed: bool,
    pub first: bool,
    pub last: bool,
}

pub struct Body {
    pub text: String,
    pub links: Vec<Object>,
    pub runs: Vec<Run>,
    pub paragraphs: Vec<Paragraph>,
    pub fallback_color: String,
    pub fallback_font: String,
    pub caps: Option<String>,
    pub style: TextStyle,
    pub anchor: &'static str,
    pub font_scale: f64,
    pub direction: Option<&'static str>,
    pub columns: f64,
    pub slide_number: bool,
    pub date_format: Option<&'static str>,
}

#[derive(Default)]
struct Line {
    text: String,
    length: usize,
    links: Vec<(usize, Object)>,
    runs: Vec<Run>,
    style: Rc<TextStyle>,
    level: usize,
    lead: Option<Rc<TextStyle>>,
    listed: bool,
}

struct Counter {
    start: f64,
    kind: String,
    value: usize,
}

pub struct Context<'a> {
    pub env: &'a Env<'a>,
    pub slot: Option<&'a Slot>,
    pub shape_color: Option<String>,
}

struct Source<'a> {
    context: &'a Context<'a>,
    body: &'a Node,
    layout: Option<&'a Placeholder>,
    master: Option<&'a Placeholder>,
    master_style: Option<&'a Node>,
    counters: Vec<Option<Counter>>,
}

pub fn is_slide_number(node: &Node) -> bool {
    node.attr("type").is_some_and(|kind| kind.to_ascii_lowercase().contains("slidenum"))
}

pub fn sole_date(body: &Node) -> Option<&'static str> {
    let fields = body.descendants("a:fld");
    let texts = body.descendants("a:t");
    let mut shown = texts.iter().filter(|node| !node.text.is_empty());
    let ([field], Some(text), None) = (&fields[..], shown.next(), shown.next()) else { return None };
    dates::field_format(field.attr("type")?, &text.text)
}

fn equation_of(part: &Node) -> Option<&Node> {
    match part.name.as_str() {
        "a14:m" => Some(part),
        "mc:AlternateContent" => part.child("mc:Choice")?.first("a14:m"),
        _ => None,
    }
}

pub fn read(body: Option<&Node>, context: &Context) -> Option<Body> {
    let body = body?;
    let env = context.env;
    let kind = context.slot.map_or("other", Slot::style_name);
    let style_name = match kind {
        "title" => "p:titleStyle",
        "body" => "p:bodyStyle",
        _ => "p:otherStyle",
    };
    let mut source = Source {
        context,
        body,
        layout: context.slot.and_then(|slot| env.layout_slot(slot)),
        master: context.slot.and_then(|slot| env.master_slot(slot)),
        master_style: env.master.and_then(|layer| layer.root.path(&["p:txStyles", style_name])),
        counters: Vec::new(),
    };
    let mut lines: Vec<Line> = body.named("a:p").map(|paragraph| source.line(paragraph)).collect();
    let lead = lines.iter().find_map(|line| line.lead.clone());
    let caps = shared_caps(&lines);
    let shown = |line: &Line| !line.text.trim().is_empty();
    let end = lines.iter().rposition(shown)?;
    lines.truncate(end + 1);
    lines.drain(..lines.iter().position(shown)?);
    Some(source.finish(lines, lead, caps))
}

fn shared_caps(lines: &[Line]) -> Option<String> {
    let mut all = lines.iter().flat_map(|line| &line.runs).filter(|run| run.role != Role::Bullet && !run.text.trim().is_empty()).filter_map(|run| run.style.as_ref()).map(|style| style.caps.as_deref().unwrap_or("none"));
    let first = all.next()?;
    (first != "none" && all.all(|caps| caps == first)).then(|| first.to_owned())
}

impl Source<'_> {
    fn base_style(&self, properties: Option<&Node>, level: usize) -> TextStyle {
        let palette = &self.context.env.palette;
        let list = |node: Option<&Node>| TextStyle::level(node, level, palette);
        TextStyle::paragraph(properties, palette)
            .over(&list(self.body.child("a:lstStyle")))
            .over(&list(self.layout.and_then(|item| item.list_style.as_ref())))
            .over(&list(self.master.and_then(|item| item.list_style.as_ref())))
            .over(&TextStyle { color: self.context.shape_color.clone(), ..TextStyle::default() })
            .over(&list(self.master_style))
    }

    fn line(&mut self, paragraph: &Node) -> Line {
        let properties = paragraph.child("a:pPr");
        let level = properties.and_then(|node| node.attr("lvl")).and_then(js::parse_int).unwrap_or(0.0).clamp(0.0, MAX_LEVEL as f64) as usize;
        let mut line = Line { style: Rc::new(self.base_style(properties, level)), level, ..Line::default() };
        for part in &paragraph.children {
            self.part(part, &mut line);
        }
        self.number(&mut line);
        line
    }

    fn part(&self, part: &Node, line: &mut Line) {
        if let Some(equation) = equation_of(part) {
            let text = omml::equation_text(equation);
            line.runs.push(Run { start: line.length, text: text.clone(), equation: Some(omml::equation_xml(equation)), style: None, role: Role::Plain });
            line.push(&text);
            return;
        }
        match part.name.as_str() {
            "a:br" => line.push("\n"),
            "a:r" | "a:fld" => self.run(part, line),
            _ => {}
        }
    }

    fn run(&self, part: &Node, line: &mut Line) {
        let env = self.context.env;
        let mut text = part.child("a:t").map(|node| node.text.clone()).unwrap_or_default();
        if part.name == "a:fld" && is_slide_number(part) {
            text = env.slide_number.to_string();
        }
        if text.is_empty() {
            return;
        }
        let properties = part.child("a:rPr");
        let own = TextStyle::run(properties, &env.palette);
        let link = properties.and_then(|node| node.child("a:hlinkClick")).and_then(|click| self.link(click, &text, &own));
        let style = Rc::new(own.over(&line.style));
        line.lead.get_or_insert_with(|| style.clone());
        let role = if link.is_some() { Role::Link } else { Role::Plain };
        line.links.extend(link.map(|link| (line.length, link)));
        line.runs.push(Run { start: line.length, text: text.clone(), equation: None, style: Some(style), role });
        line.push(&text);
    }

    fn link(&self, click: &Node, text: &str, own: &TextStyle) -> Option<Object> {
        let env = self.context.env;
        let relation = env.rels.get(click.attr("r:id")?)?;
        let mut link = Object::new();
        link.put("text", text);
        if relation.kind.ends_with("/hyperlink") {
            link.put("url", safe_url(&relation.target)?);
        } else if relation.kind.ends_with("/slide") {
            link.put("slideId", env.shared.slide_ids.get(&relation.target)?.as_str());
        } else {
            return None;
        }
        link.put_some("tooltip", click.attr("tooltip"));
        let theme_color = env.palette.theme.colors.get("hlink").map_or("0563C1", String::as_str);
        link.put("color", own.color.clone().unwrap_or_else(|| format!("#{theme_color}")));
        link.put_some("underline", own.underline);
        Some(link)
    }

    fn number(&mut self, line: &mut Line) {
        if line.text.trim().is_empty() {
            return;
        }
        let label = match &line.style.marker {
            None | Some(Marker::None) => {
                self.counters.truncate(line.level);
                return;
            }
            Some(Marker::Character(_)) => {
                self.counters.truncate(line.level);
                "•".to_owned()
            }
            Some(Marker::Number { start, kind }) => self.count(line.level, start.min(MAX_NUMBER), kind),
        };
        line.prefix(&format!("{}{label} ", "  ".repeat(line.level)));
    }

    fn count(&mut self, level: usize, start: f64, kind: &str) -> String {
        self.counters.truncate(level + 1);
        self.counters.resize_with(level + 1, || None);
        let running = self.counters[level].as_ref().filter(|running| running.start == start && running.kind == kind);
        let value = running.map_or(start as usize, |running| running.value + 1);
        self.counters[level] = Some(Counter { start, kind: kind.to_owned(), value });
        number_label(value, kind)
    }

    fn body_attr(&self, name: &str) -> Option<&str> {
        let own = self.body.child("a:bodyPr");
        let layout = self.layout.and_then(|item| item.body.as_ref());
        let master = self.master.and_then(|item| item.body.as_ref());
        [own, layout, master].into_iter().flatten().find_map(|node| node.attr(name))
    }

    fn is_sole_number(&self, lines: &[Line]) -> bool {
        let mut digits = lines.iter().flat_map(|line| line.text.bytes()).peekable();
        digits.peek().is_some()
            && digits.all(|byte| byte.is_ascii_digit())
            && self.body.descendants("a:t").iter().filter(|node| !node.text.is_empty()).count() == 1
            && self.body.descendants("a:fld").into_iter().any(is_slide_number)
    }

    fn fallbacks(&self) -> [String; 2] {
        let palette = self.context.env.palette;
        let title = self.context.slot.is_some_and(Slot::is_title);
        let font = if title { &palette.theme.major_font } else { &palette.theme.minor_font }.clone();
        let color = palette.map.get("tx1").and_then(|name| palette.theme.colors.get(name)).map_or("000000", String::as_str);
        [font, format!("#{color}")]
    }

    fn finish(&self, lines: Vec<Line>, lead: Option<Rc<TextStyle>>, caps: Option<String>) -> Body {
        let [fallback_font, fallback_color] = self.fallbacks();
        let mut style = lead.as_deref().cloned().unwrap_or_default();
        style.color.get_or_insert_with(|| fallback_color.clone());
        style.font.get_or_insert_with(|| fallback_font.clone());
        let scale = self.body.path(&["a:bodyPr", "a:normAutofit"]).and_then(|node| node.attr("fontScale"));
        let slide_number = self.is_sole_number(&lines);
        let mut body = Body {
            text: lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n"),
            links: Vec::new(),
            runs: Vec::new(),
            paragraphs: Vec::new(),
            fallback_color,
            fallback_font,
            caps,
            style,
            anchor: anchor(self.body_attr("anchor")),
            font_scale: scale.and_then(js::parse_int).map_or(1.0, |value| value / 100_000.0),
            direction: self.body_attr("vert").and_then(direction),
            columns: self.body_attr("numCol").and_then(js::parse_int).filter(|count| *count != 0.0).unwrap_or(1.0).min(MAX_COLUMNS),
            slide_number,
            date_format: sole_date(self.body),
        };
        let mut offset = 0;
        for line in lines {
            offset = body.add(line, offset);
        }
        body
    }
}

fn anchor(name: Option<&str>) -> &'static str {
    match name {
        Some("ctr") => "middle",
        Some("b") => "bottom",
        _ => "top",
    }
}

fn direction(name: &str) -> Option<&'static str> {
    match name {
        "vert" | "eaVert" => Some("rotate-90"),
        "vert270" => Some("rotate-270"),
        "wordArtVert" | "wordArtVertRtl" => Some("stacked"),
        _ => None,
    }
}

impl Line {
    fn push(&mut self, text: &str) {
        self.text.push_str(text);
        self.length += js::utf16_len(text);
    }

    fn prefix(&mut self, prefix: &str) {
        let shift = js::utf16_len(prefix);
        self.links.iter_mut().for_each(|(start, _)| *start += shift);
        self.runs.iter_mut().for_each(|run| run.start += shift);
        self.text.insert_str(0, prefix);
        self.length += shift;
        self.listed = true;
        if let Some(style) = self.lead.clone() {
            self.runs.insert(0, Run { start: 0, text: prefix.to_owned(), equation: None, style: Some(style), role: Role::Bullet });
        }
    }
}

impl Body {
    fn add(&mut self, line: Line, offset: usize) -> usize {
        self.links.extend(line.links.into_iter().map(|(start, mut link)| {
            link.put("start", start + offset);
            link
        }));
        self.runs.extend(line.runs.into_iter().map(|run| Run { start: run.start + offset, ..run }));
        let size = line.lead.as_ref().map_or(line.style.size, |lead| lead.size);
        let parts: Vec<&str> = line.text.split('\n').collect();
        let mut start = offset;
        for (index, text) in parts.iter().enumerate() {
            self.paragraphs.push(Paragraph {
                start,
                text: (*text).to_owned(),
                style: line.style.clone(),
                level: line.level,
                size: size.or(line.style.size),
                listed: line.listed && index == 0,
                first: index == 0,
                last: index + 1 == parts.len(),
            });
            start += js::utf16_len(text) + 1;
        }
        start
    }
}
