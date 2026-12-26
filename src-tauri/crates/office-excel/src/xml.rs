use crate::error::ExcelError;
use quick_xml::events::{BytesRef, BytesStart, Event};
use quick_xml::{Reader, XmlVersion};

const MAX_DEPTH: usize = 180;
const MAX_ELEMENTS: usize = 3_000_000;

#[derive(Clone, Debug, Default)]
pub struct Element {
    pub name: Box<str>,
    pub attrs: Vec<(Box<str>, Box<str>)>,
    pub children: Vec<Element>,
    pub text: String,
}

pub fn local_name(name: &str) -> &str {
    name.rsplit_once(':').map_or(name, |(_, local)| local)
}

pub fn is_on(value: &str) -> bool {
    matches!(value, "1" | "true")
}

impl Element {
    pub fn local(&self) -> &str {
        local_name(&self.name)
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|entry| &*entry.0 == name).map(|entry| &*entry.1)
    }

    pub fn relation(&self) -> Option<&str> {
        self.attrs.iter().find(|entry| entry.0.ends_with(":id")).map(|entry| &*entry.1)
    }

    pub fn number(&self, name: &str) -> Option<f64> {
        self.get(name)?.trim().parse().ok().filter(|number: &f64| number.is_finite())
    }

    pub fn index(&self, name: &str) -> Option<usize> {
        self.get(name)?.trim().parse().ok()
    }

    pub fn is_on(&self, name: &str) -> bool {
        self.get(name).is_some_and(is_on)
    }

    pub fn children<'a>(&'a self, local: &'a str) -> impl Iterator<Item = &'a Element> {
        self.children.iter().filter(move |child| child.local() == local)
    }

    pub fn child(&self, local: &str) -> Option<&Element> {
        self.children.iter().find(|child| child.local() == local)
    }

    pub fn find(&self, local: &str) -> Option<&Element> {
        self.children.iter().find_map(|child| if child.local() == local { Some(child) } else { child.find(local) })
    }
}

pub fn broken(error: impl std::fmt::Display) -> ExcelError {
    ExcelError::Xml(error.to_string())
}

pub fn utf8(bytes: Vec<u8>) -> Result<String, ExcelError> {
    let wide = |pair: fn([u8; 2]) -> u16| String::from_utf16(&bytes[2..].chunks_exact(2).map(|two| pair([two[0], two[1]])).collect::<Vec<_>>()).map_err(broken);
    match bytes.as_slice() {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        [0xef, 0xbb, 0xbf, rest @ ..] => String::from_utf8(rest.to_vec()).map_err(broken),
        _ => String::from_utf8(bytes).map_err(broken),
    }
}

pub fn attributes(tag: &BytesStart<'_>, mut each: impl FnMut(&str, &str)) -> Result<(), ExcelError> {
    for attribute in tag.attributes() {
        let attribute = attribute.map_err(broken)?;
        let value = attribute.normalized_value(XmlVersion::Implicit1_0).map_err(broken)?;
        each(attribute.key.as_ref(), value.as_ref());
    }
    Ok(())
}

pub fn say_entity(entity: &BytesRef<'_>, out: &mut String) -> Result<(), ExcelError> {
    match entity.resolve_char_ref().map_err(broken)? {
        Some(letter) => out.push(letter),
        None => out.push_str(quick_xml::escape::resolve_predefined_entity(entity).unwrap_or_default()),
    }
    Ok(())
}

fn opened(tag: &BytesStart<'_>) -> Result<Element, ExcelError> {
    let mut element = Element { name: tag.name().as_ref().into(), ..Element::default() };
    attributes(tag, |name, value| element.attrs.push((name.into(), value.into())))?;
    Ok(element)
}

pub fn parse(source: &str) -> Result<Element, ExcelError> {
    let mut reader = Reader::from_str(source);
    let mut stack = vec![Element::default()];
    let mut count = 0;
    loop {
        match reader.read_event().map_err(broken)? {
            Event::Start(tag) => stack.push(opened(&tag)?),
            Event::Empty(tag) => stack.last_mut().ok_or_else(|| broken("unbalanced elements"))?.children.push(opened(&tag)?),
            Event::End(_) => {
                let done = stack.pop().ok_or_else(|| broken("unbalanced elements"))?;
                stack.last_mut().ok_or_else(|| broken("unbalanced elements"))?.children.push(done);
            }
            Event::Text(text) => stack.last_mut().ok_or_else(|| broken("unbalanced elements"))?.text.push_str(&text),
            Event::CData(text) => stack.last_mut().ok_or_else(|| broken("unbalanced elements"))?.text.push_str(&text),
            Event::GeneralRef(entity) => say_entity(&entity, &mut stack.last_mut().ok_or_else(|| broken("unbalanced elements"))?.text)?,
            Event::Eof => break,
            _ => continue,
        }
        count += 1;
        if stack.len() > MAX_DEPTH || count > MAX_ELEMENTS {
            return Err(ExcelError::TooLarge);
        }
    }
    let root = stack.pop().filter(|_| stack.is_empty()).and_then(|mut document| document.children.pop());
    root.ok_or_else(|| broken("no root element"))
}
