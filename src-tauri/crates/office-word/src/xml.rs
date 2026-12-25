use crate::error::WordError;
use crate::names::known_prefix;
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

const MAX_DEPTH: usize = 180;
const MAX_ELEMENTS: usize = 6_000_000;
const DECLARATION: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n";
const TEXT_HOLDERS: [&str; 6] = ["t", "delText", "instrText", "delInstrText", "text", "textpath"];

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Element {
    pub name: Box<str>,
    pub attrs: Vec<(Box<str>, Box<str>)>,
    pub children: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Node {
    Element(Element),
    Text(Box<str>),
}

pub fn local_name(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

impl Element {
    pub fn new(name: &str) -> Self {
        Self { name: name.into(), ..Self::default() }
    }

    pub fn with(mut self, name: &str, value: impl AsRef<str>) -> Self {
        self.set(name, value);
        self
    }

    pub fn set(&mut self, name: &str, value: impl AsRef<str>) {
        let value = value.as_ref().into();
        match self.attrs.iter_mut().find(|entry| &*entry.0 == name) {
            Some(entry) => entry.1 = value,
            None => self.attrs.push((name.into(), value)),
        }
    }

    pub fn holding(mut self, child: Element) -> Self {
        self.children.push(Node::Element(child));
        self
    }

    pub fn holding_all(mut self, children: impl IntoIterator<Item = Element>) -> Self {
        self.children.extend(children.into_iter().map(Node::Element));
        self
    }

    pub fn saying(mut self, text: &str) -> Self {
        self.children.push(Node::Text(text.into()));
        self
    }

    pub fn push(&mut self, child: Element) {
        self.children.push(Node::Element(child));
    }

    pub fn local(&self) -> &str {
        local_name(&self.name)
    }

    pub fn is(&self, local: &str) -> bool {
        self.local() == local
    }

    pub fn elements(&self) -> impl DoubleEndedIterator<Item = &Element> {
        self.children.iter().filter_map(|node| match node {
            Node::Element(element) => Some(element),
            Node::Text(_) => None,
        })
    }

    pub fn child(&self, local: &str) -> Option<&Element> {
        self.elements().find(|element| element.is(local))
    }

    pub fn children<'a>(&'a self, local: &'a str) -> impl Iterator<Item = &'a Element> {
        self.elements().filter(move |element| element.is(local))
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|entry| &*entry.0 == name).map(|entry| &*entry.1)
    }

    pub fn attr(&self, local: &str) -> Option<&str> {
        self.attrs.iter().find(|entry| entry.0.strip_prefix("w:") == Some(local)).map(|entry| &*entry.1)
    }

    pub fn number(&self, local: &str) -> Option<f64> {
        parse_number(self.attr(local)?)
    }

    pub fn child_attr(&self, child: &str, local: &str) -> Option<&str> {
        self.child(child)?.attr(local)
    }

    pub fn flag(&self, child: &str) -> Option<bool> {
        self.child(child).map(|element| !matches!(element.attr("val"), Some("0" | "false" | "off" | "none")))
    }

    pub fn text(&self) -> String {
        let mut out = String::new();
        self.collect_text(&mut out);
        out
    }

    fn collect_text(&self, out: &mut String) {
        for node in &self.children {
            match node {
                Node::Text(text) => out.push_str(text),
                Node::Element(element) => element.collect_text(out),
            }
        }
    }

    pub fn descendants<'a>(&'a self, local: &str) -> Vec<&'a Element> {
        self.descendants_outside(local, "")
    }

    pub fn descendants_outside<'a>(&'a self, local: &str, barrier: &str) -> Vec<&'a Element> {
        let mut found = Vec::new();
        let mut stack: Vec<&Element> = self.elements().rev().collect();
        while let Some(element) = stack.pop() {
            if element.is(local) {
                found.push(element);
            }
            if !element.is(barrier) {
                stack.extend(element.elements().rev());
            }
        }
        found
    }

    pub fn find(&self, local: &str) -> Option<&Element> {
        self.descendants(local).into_iter().next()
    }

    pub fn to_document(&self) -> Vec<u8> {
        let mut out = String::from(DECLARATION);
        self.write(&mut out);
        out.into_bytes()
    }

    pub fn write(&self, out: &mut String) {
        out.push('<');
        out.push_str(&self.name);
        for (name, value) in &self.attrs {
            out.push(' ');
            out.push_str(name);
            out.push_str("=\"");
            escape(value, true, out);
            out.push('"');
        }
        if self.children.is_empty() {
            out.push_str("/>");
            return;
        }
        out.push('>');
        for node in &self.children {
            match node {
                Node::Element(element) => element.write(out),
                Node::Text(text) => escape(text, false, out),
            }
        }
        out.push_str("</");
        out.push_str(&self.name);
        out.push('>');
    }
}

pub fn parse_number(text: &str) -> Option<f64> {
    text.trim().parse::<f64>().ok().filter(|value| value.is_finite())
}

fn is_allowed(letter: char) -> bool {
    matches!(letter, '\t' | '\n' | '\r' | '\u{20}'..='\u{d7ff}' | '\u{e000}'..='\u{fffd}' | '\u{10000}'..)
}

fn escape(text: &str, attribute: bool, out: &mut String) {
    for letter in text.chars() {
        match letter {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' if attribute => out.push_str("&quot;"),
            '\n' if attribute => out.push_str("&#10;"),
            '\t' if attribute => out.push_str("&#9;"),
            '\r' => out.push_str("&#13;"),
            letter if is_allowed(letter) => out.push(letter),
            _ => {}
        }
    }
}

type Scope = (Box<str>, Option<&'static str>);

#[derive(Default)]
struct Builder {
    stack: Vec<(Element, usize)>,
    scopes: Vec<Scope>,
    root: Option<Element>,
    count: usize,
}

fn broken(error: impl std::fmt::Display) -> WordError {
    WordError::Xml(error.to_string())
}

fn decoded(name: &[u8]) -> Result<&str, WordError> {
    std::str::from_utf8(name).map_err(broken)
}

impl Builder {
    fn canonical(&self, name: &str, attribute: bool) -> Box<str> {
        let (prefix, local) = name.split_once(':').unwrap_or(("", name));
        if attribute && prefix.is_empty() {
            return name.into();
        }
        match self.scopes.iter().rev().find(|scope| &*scope.0 == prefix) {
            Some((_, Some(known))) if *known != prefix => format!("{known}:{local}").into(),
            _ => name.into(),
        }
    }

    fn declare(&mut self, attrs: Vec<(Box<str>, Box<str>)>) -> Vec<(Box<str>, Box<str>)> {
        let mut kept = Vec::with_capacity(attrs.len());
        for (name, value) in attrs {
            let prefix = if &*name == "xmlns" { Some("") } else { name.strip_prefix("xmlns:") };
            let Some(prefix) = prefix else {
                kept.push((name, value));
                continue;
            };
            let known = known_prefix(&value);
            self.scopes.push((prefix.into(), known));
            if known.is_none() {
                kept.push((name, value));
            }
        }
        kept
    }

    fn open(&mut self, tag: &BytesStart<'_>) -> Result<Element, WordError> {
        self.count += 1;
        if self.count > MAX_ELEMENTS || self.stack.len() >= MAX_DEPTH {
            return Err(WordError::TooLarge);
        }
        let mut attrs = Vec::new();
        for attribute in tag.attributes() {
            let attribute = attribute.map_err(broken)?;
            let value = attribute.normalized_value(XmlVersion::Implicit1_0).map_err(broken)?;
            attrs.push((attribute.key.as_ref().into(), value.as_ref().into()));
        }
        let mut attrs = self.declare(attrs);
        for entry in &mut attrs {
            if !entry.0.starts_with("xmlns") {
                entry.0 = self.canonical(&entry.0, true);
            }
        }
        Ok(Element { name: self.canonical(tag.name().as_ref(), false), attrs, children: Vec::new() })
    }

    fn close(&mut self, element: Element, scopes: usize) {
        self.scopes.truncate(scopes);
        match self.stack.last_mut() {
            Some((parent, _)) => parent.children.push(Node::Element(element)),
            None if self.root.is_none() => self.root = Some(element),
            None => {}
        }
    }

    fn say(&mut self, text: &str) {
        let Some((parent, _)) = self.stack.last_mut() else { return };
        if let Some(Node::Text(last)) = parent.children.last_mut() {
            *last = format!("{last}{text}").into();
            return;
        }
        if TEXT_HOLDERS.contains(&parent.local()) || !text.trim().is_empty() {
            parent.children.push(Node::Text(text.into()));
        }
    }

    fn accept(&mut self, event: Event<'_>) -> Result<(), WordError> {
        let scopes = self.scopes.len();
        match event {
            Event::Start(tag) => {
                let element = self.open(&tag)?;
                self.stack.push((element, scopes));
            }
            Event::Empty(tag) => {
                let element = self.open(&tag)?;
                self.close(element, scopes);
            }
            Event::End(_) => {
                if let Some((element, scopes)) = self.stack.pop() {
                    self.close(element, scopes);
                }
            }
            Event::Text(text) => self.say(&text),
            Event::CData(text) => self.say(&text),
            Event::GeneralRef(entity) => {
                let letter = entity.resolve_char_ref().map_err(broken)?;
                let named = quick_xml::escape::resolve_predefined_entity(&entity);
                self.say(letter.map(String::from).as_deref().or(named).unwrap_or(""));
            }
            _ => {}
        }
        Ok(())
    }
}

fn utf8(bytes: &[u8]) -> Result<String, WordError> {
    let wide = |pair: fn([u8; 2]) -> u16| String::from_utf16(&bytes[2..].chunks_exact(2).map(|two| pair([two[0], two[1]])).collect::<Vec<_>>()).map_err(broken);
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        [0xef, 0xbb, 0xbf, rest @ ..] => Ok(decoded(rest)?.to_owned()),
        _ => Ok(decoded(bytes)?.to_owned()),
    }
}

pub fn parse(bytes: &[u8]) -> Result<Element, WordError> {
    let source = utf8(bytes)?;
    let mut reader = Reader::from_str(&source);
    let mut builder = Builder::default();
    loop {
        match reader.read_event().map_err(broken)? {
            Event::Eof => break,
            event => builder.accept(event)?,
        }
    }
    builder.root.ok_or_else(|| broken("no root element"))
}
