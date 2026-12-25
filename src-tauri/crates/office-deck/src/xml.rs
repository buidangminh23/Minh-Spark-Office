use crate::error::DeckError;

const MAX_DEPTH: usize = 200;
const MAX_NODES: usize = 3_000_000;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Node {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<Node>,
    pub text: String,
}

impl Node {
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().rev().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }

    pub fn is_on(&self, name: &str) -> bool {
        matches!(self.attr(name), Some("1" | "true"))
    }

    pub fn is_off(&self, name: &str) -> bool {
        matches!(self.attr(name), Some("0" | "false"))
    }

    pub fn local(&self) -> &str {
        local_name(&self.name)
    }

    pub fn child(&self, name: &str) -> Option<&Node> {
        self.children.iter().find(|item| item.name == name)
    }

    pub fn named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Node> {
        self.children.iter().filter(move |item| item.name == name)
    }

    pub fn path(&self, names: &[&str]) -> Option<&Node> {
        names.iter().try_fold(self, |node, name| node.child(name))
    }

    pub fn descendants<'a>(&'a self, name: &str) -> Vec<&'a Node> {
        let mut found = Vec::new();
        self.collect(name, &mut found);
        found
    }

    fn collect<'a>(&'a self, name: &str, found: &mut Vec<&'a Node>) {
        for item in &self.children {
            if item.name == name {
                found.push(item);
            }
            item.collect(name, found);
        }
    }

    pub fn first(&self, name: &str) -> Option<&Node> {
        self.children.iter().find_map(|item| if item.name == name { Some(item) } else { item.first(name) })
    }

    pub fn joined(&self, name: &str) -> String {
        self.descendants(name).iter().map(|node| node.text.as_str()).collect()
    }
}

pub fn local_name(name: &str) -> &str {
    name.split_once(':').map_or(name, |(_, local)| local)
}

pub fn escape(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for character in text.chars().filter(|character| is_xml_char(*character)) {
        match character {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            _ => output.push(character),
        }
    }
    output
}

pub fn escape_attribute(text: &str) -> String {
    escape(text).replace('\t', "&#9;").replace('\n', "&#10;").replace('\r', "&#13;")
}

fn is_xml_char(character: char) -> bool {
    matches!(character, '\t' | '\n' | '\r') || (character >= ' ' && !matches!(character, '\u{fffe}' | '\u{ffff}'))
}

pub fn decode(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find('&') {
        output.push_str(&rest[..start]);
        rest = &rest[start..];
        match entity(rest) {
            Some((character, length)) => {
                output.push(character);
                rest = &rest[length..];
            }
            None => {
                output.push('&');
                rest = &rest[1..];
            }
        }
    }
    output.push_str(rest);
    output
}

fn entity(text: &str) -> Option<(char, usize)> {
    const LONGEST: usize = 12;
    let end = text.bytes().take(LONGEST).position(|byte| byte == b';')?;
    let body = &text[1..end];
    let character = match body.to_ascii_lowercase().as_str() {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        code => numeric_entity(code)?,
    };
    Some((character, end + 1))
}

fn numeric_entity(code: &str) -> Option<char> {
    let code = code.strip_prefix('#')?;
    let value = match code.strip_prefix('x') {
        Some(hex) => u32::from_str_radix(hex, 16),
        None => code.parse(),
    };
    char::from_u32(value.ok()?)
}

struct Parser<'a> {
    source: &'a str,
    stack: Vec<Node>,
    nodes: usize,
}

pub fn parse(source: &str) -> Result<Node, DeckError> {
    let mut parser = Parser { source, stack: vec![Node::default()], nodes: 0 };
    while !parser.source.is_empty() {
        parser.step()?;
    }
    while parser.stack.len() > 1 {
        parser.close();
    }
    Ok(parser.stack.pop().unwrap_or_default())
}

pub fn parse_bytes(bytes: &[u8]) -> Result<Node, DeckError> {
    parse(&decode_bytes(bytes))
}

pub fn decode_bytes(bytes: &[u8]) -> String {
    let wide = |pair: fn([u8; 2]) -> u16| {
        let units: Vec<u16> = bytes[2..].as_chunks::<2>().0.iter().map(|chunk| pair([chunk[0], chunk[1]])).collect();
        String::from_utf16_lossy(&units)
    };
    match bytes {
        [0xff, 0xfe, ..] => wide(u16::from_le_bytes),
        [0xfe, 0xff, ..] => wide(u16::from_be_bytes),
        [0xef, 0xbb, 0xbf, rest @ ..] => String::from_utf8_lossy(rest).into_owned(),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    }
}

impl Parser<'_> {
    fn step(&mut self) -> Result<(), DeckError> {
        if !self.source.starts_with('<') {
            let end = self.source.find('<').unwrap_or(self.source.len());
            let text = decode(&self.source[..end]);
            self.append(&text);
            self.source = &self.source[end..];
            return Ok(());
        }
        if let Some(rest) = self.source.strip_prefix("<![CDATA[") {
            let end = rest.find("]]>").unwrap_or(rest.len());
            let text = &rest[..end];
            self.append(text);
            self.source = rest.get(end + 3..).unwrap_or("");
            return Ok(());
        }
        for (open, close) in [("<!--", "-->"), ("<?", "?>"), ("<!", ">")] {
            if self.source.starts_with(open) {
                let end = self.source.find(close).map_or(self.source.len(), |index| index + close.len());
                self.source = &self.source[end..];
                return Ok(());
            }
        }
        self.tag()
    }

    fn append(&mut self, text: &str) {
        if let Some(node) = self.stack.last_mut() {
            node.text.push_str(text);
        }
    }

    fn tag(&mut self) -> Result<(), DeckError> {
        let end = tag_end(self.source);
        let body = &self.source[1..end];
        self.source = self.source.get(end + 1..).unwrap_or("");
        if body.starts_with('/') {
            if self.stack.len() > 1 {
                self.close();
            }
            return Ok(());
        }
        let (body, closed) = body.strip_suffix('/').map_or((body, false), |body| (body, true));
        self.nodes += 1;
        if self.stack.len() > MAX_DEPTH || self.nodes > MAX_NODES {
            return Err(DeckError::Damaged("XML is too complex".to_owned()));
        }
        self.stack.push(open_node(body));
        if closed {
            self.close();
        }
        Ok(())
    }

    fn close(&mut self) {
        let Some(node) = self.stack.pop() else { return };
        if let Some(parent) = self.stack.last_mut() {
            parent.children.push(node);
        }
    }
}

fn tag_end(source: &str) -> usize {
    let mut quote = None;
    for (index, byte) in source.bytes().enumerate() {
        match (quote, byte) {
            (None, b'>') => return index,
            (None, b'"' | b'\'') => quote = Some(byte),
            (Some(open), _) if open == byte => quote = None,
            _ => {}
        }
    }
    source.len()
}

fn open_node(body: &str) -> Node {
    let end = body.find(|character: char| character.is_ascii_whitespace()).unwrap_or(body.len());
    let mut node = Node { name: body[..end].to_owned(), ..Node::default() };
    let mut rest = &body[end..];
    while let Some((name, after)) = rest.split_once('=') {
        let after = after.trim_start();
        let Some(quote) = after.chars().next().filter(|character| matches!(character, '"' | '\'')) else { break };
        let Some((value, tail)) = after[1..].split_once(quote) else { break };
        node.attrs.push((name.trim().to_owned(), decode(value)));
        rest = tail;
    }
    node
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_attributes_entities_and_nesting() {
        let root = parse("<?xml version=\"1.0\"?><a:p x='1' y=\"a &gt; &#x1F600;\"><b/>hi<![CDATA[<raw>]]></a:p>").expect("xml");
        let node = root.child("a:p").expect("node");
        assert_eq!(node.attr("x"), Some("1"));
        assert_eq!(node.attr("y"), Some("a > \u{1F600}"));
        assert_eq!(node.children.len(), 1);
        assert_eq!(node.text, "hi<raw>");
        assert_eq!(node.local(), "p");
    }

    #[test]
    fn broken_markup_never_panics() {
        for source in ["<", "<a", "<a b", "<a b=", "<a b=\"", "</", "&", "<a></b></c>", "<![CDATA[x", "<!--", "&#xffffffff;", "<é=\"1\">&é;"] {
            assert!(parse(source).is_ok(), "{source}");
        }
    }

    #[test]
    fn deep_nesting_is_refused() {
        assert!(parse(&"<a>".repeat(MAX_DEPTH + 5)).is_err());
    }
}
