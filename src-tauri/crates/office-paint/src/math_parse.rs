use crate::math_names::{ACCENTS, FACES, FUNCTIONS, LARGE, LIMITS, SPACES, SYMBOLS};

const DEEPEST: usize = 24;
const LONGEST: usize = 4_000;
const MOST_CELLS: usize = 400;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Class {
    Letter,
    Plain,
    Operator,
    Relation,
    Open,
    Close,
    Comma,
    Word,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Face {
    Upright,
    Italic,
    Bold,
    Double,
    Script,
}

#[derive(Clone, Debug)]
pub(crate) enum Node {
    Row(Vec<Node>),
    Symbol { text: String, class: Class, face: Face },
    Large { text: String, has_limits: bool, is_word: bool },
    Fraction { top: Box<Node>, bottom: Box<Node>, has_rule: bool },
    Root { body: Box<Node>, index: Option<Box<Node>> },
    Script { base: Box<Node>, below: Option<Box<Node>>, above: Option<Box<Node>> },
    Accent { body: Box<Node>, sign: &'static str },
    Line { body: Box<Node>, is_above: bool },
    Fence { left: String, right: String, body: Box<Node> },
    Grid { rows: Vec<Vec<Node>>, is_left: bool },
    Space(f32),
}

struct Parser<'a> {
    rest: &'a str,
    face: Face,
    depth: usize,
    cells: usize,
}

type Parsed = Option<Node>;

fn letters(text: String, face: Face) -> Node {
    Node::Symbol { text, class: Class::Word, face }
}

fn styled(letter: char, face: Face) -> char {
    let known = match (face, letter) {
        (Face::Double, 'R') => 0x211D,
        (Face::Double, 'N') => 0x2115,
        (Face::Double, 'Z') => 0x2124,
        (Face::Double, 'Q') => 0x211A,
        (Face::Double, 'C') => 0x2102,
        (Face::Double, 'P') => 0x2119,
        (Face::Double, 'H') => 0x210D,
        (Face::Double, 'A'..='Z') => 0x1D538 + letter as u32 - 'A' as u32,
        (Face::Script, 'B') => 0x212C,
        (Face::Script, 'E') => 0x2130,
        (Face::Script, 'F') => 0x2131,
        (Face::Script, 'H') => 0x210B,
        (Face::Script, 'I') => 0x2110,
        (Face::Script, 'L') => 0x2112,
        (Face::Script, 'M') => 0x2133,
        (Face::Script, 'R') => 0x211B,
        (Face::Script, 'A'..='Z') => 0x1D49C + letter as u32 - 'A' as u32,
        _ => letter as u32,
    };
    char::from_u32(known).unwrap_or(letter)
}

fn class_of(letter: char) -> (Class, char) {
    match letter {
        '-' => (Class::Operator, '−'),
        '*' => (Class::Operator, '∗'),
        '+' => (Class::Operator, letter),
        '=' | '<' | '>' | ':' => (Class::Relation, letter),
        '(' | '[' => (Class::Open, letter),
        ')' | ']' => (Class::Close, letter),
        ',' | ';' => (Class::Comma, letter),
        '\'' => (Class::Plain, '′'),
        _ if letter.is_alphabetic() => (Class::Letter, letter),
        _ => (Class::Plain, letter),
    }
}

impl<'a> Parser<'a> {
    fn skip(&mut self) {
        self.rest = self.rest.trim_start();
    }

    fn take(&mut self, start: &str) -> bool {
        self.rest.strip_prefix(start).map(|rest| self.rest = rest).is_some()
    }

    fn letter(&mut self) -> Option<char> {
        let letter = self.rest.chars().next()?;
        self.rest = &self.rest[letter.len_utf8()..];
        Some(letter)
    }

    fn command(&mut self) -> Option<&'a str> {
        let named = self.rest.bytes().take_while(u8::is_ascii_alphabetic).count();
        let size = if named > 0 { named } else { self.rest.chars().next()?.len_utf8() };
        let (name, rest) = self.rest.split_at(size);
        self.rest = rest;
        Some(name)
    }

    fn row(&mut self, ends: &[&str]) -> Parsed {
        self.depth += 1;
        if self.depth > DEEPEST {
            return None;
        }
        let mut nodes = Vec::new();
        loop {
            self.skip();
            if self.rest.is_empty() || ends.iter().any(|end| self.rest.starts_with(end)) {
                self.depth -= 1;
                return Some(Node::Row(nodes));
            }
            let base = if self.rest.starts_with(['^', '_']) { Node::Row(Vec::new()) } else { self.atom()? };
            nodes.push(self.scripts(base)?);
        }
    }

    fn scripts(&mut self, base: Node) -> Parsed {
        let (mut below, mut above, mut primes) = (None, None, String::new());
        loop {
            self.skip();
            if self.take("'") {
                primes.push('′');
            } else if below.is_none() && self.take("_") {
                below = Some(Box::new(self.argument()?));
            } else if above.is_none() && self.take("^") {
                above = Some(Box::new(self.argument()?));
            } else if self.take("\\limits") || self.take("\\nolimits") {
                continue;
            } else {
                break;
            }
        }
        if !primes.is_empty() {
            let marks = Node::Symbol { text: primes, class: Class::Plain, face: Face::Upright };
            above = Some(Box::new(Node::Row(std::iter::once(marks).chain(above.map(|above| *above)).collect())));
        }
        if self.rest.starts_with(['^', '_']) {
            return None;
        }
        Some(if below.is_none() && above.is_none() { base } else { Node::Script { base: base.into(), below, above } })
    }

    fn argument(&mut self) -> Parsed {
        self.skip();
        if !self.take("{") {
            return self.atom();
        }
        let body = self.row(&["}"])?;
        self.take("}").then_some(body)
    }

    fn raw(&mut self) -> Option<&'a str> {
        self.skip();
        self.rest = self.rest.strip_prefix('{')?;
        let (text, rest) = self.rest.split_once('}')?;
        self.rest = rest;
        Some(text)
    }

    fn atom(&mut self) -> Parsed {
        self.skip();
        if self.rest.starts_with('{') {
            return self.argument();
        }
        let letter = self.letter()?;
        if letter == '\\' {
            return self.named();
        }
        if matches!(letter, '}' | '&' | '^' | '_' | '$' | '#' | '%') {
            return None;
        }
        let digits = self.rest.bytes().take_while(|byte| byte.is_ascii_digit() || *byte == b'.').count();
        if letter.is_ascii_digit() && digits > 0 {
            let (rest, after) = self.rest.split_at(digits);
            self.rest = after;
            return Some(Node::Symbol { text: format!("{letter}{rest}"), class: Class::Plain, face: self.face });
        }
        let (class, letter) = class_of(letter);
        Some(Node::Symbol { text: styled(letter, self.face).to_string(), class, face: self.face })
    }

    fn named(&mut self) -> Parsed {
        let name = self.command()?;
        if let Some(node) = self.simple(name) {
            return Some(node);
        }
        if let Some((_, sign)) = ACCENTS.iter().find(|(known, _)| *known == name) {
            return Some(Node::Accent { body: self.argument()?.into(), sign });
        }
        if let Some((_, face)) = FACES.iter().find(|(known, _)| *known == name) {
            return self.faced(name, *face);
        }
        match name {
            "frac" | "dfrac" | "tfrac" | "cfrac" => Some(Node::Fraction { top: self.argument()?.into(), bottom: self.argument()?.into(), has_rule: true }),
            "binom" => {
                let body = Node::Fraction { top: self.argument()?.into(), bottom: self.argument()?.into(), has_rule: false };
                Some(Node::Fence { left: "(".to_owned(), right: ")".to_owned(), body: body.into() })
            }
            "sqrt" => self.root(),
            "overline" | "bar" => Some(Node::Line { body: self.argument()?.into(), is_above: true }),
            "underline" => Some(Node::Line { body: self.argument()?.into(), is_above: false }),
            "left" => self.fence(),
            "begin" => self.grid(),
            "displaystyle" | "textstyle" => Some(Node::Space(0.0)),
            _ => None,
        }
    }

    fn simple(&self, name: &str) -> Parsed {
        let upright = |text: &str, class: Class| Node::Symbol { text: text.to_owned(), class, face: Face::Upright };
        for (class, names) in SYMBOLS {
            if let Some((_, text)) = names.iter().find(|(known, _)| *known == name) {
                let face = if *class == Class::Letter { self.face } else { Face::Upright };
                return Some(Node::Symbol { text: (*text).to_owned(), class: *class, face });
            }
        }
        if let Some((_, text, has_limits)) = LARGE.iter().find(|(known, ..)| *known == name) {
            return Some(Node::Large { text: (*text).to_owned(), has_limits: *has_limits, is_word: false });
        }
        if LIMITS.contains(&name) {
            return Some(Node::Large { text: name.to_owned(), has_limits: true, is_word: true });
        }
        if FUNCTIONS.contains(&name) {
            return Some(upright(name, Class::Word));
        }
        SPACES.iter().find(|(known, _)| *known == name).map(|(_, width)| Node::Space(*width))
    }

    fn faced(&mut self, name: &str, face: Face) -> Parsed {
        if name.starts_with("text") || name == "operatorname" {
            return self.raw().map(|text| letters(text.to_owned(), face));
        }
        let kept = std::mem::replace(&mut self.face, face);
        let body = self.argument();
        self.face = kept;
        body
    }

    fn root(&mut self) -> Parsed {
        self.skip();
        let index = if self.take("[") {
            let index = self.row(&["]"])?;
            self.take("]").then_some(())?;
            Some(index.into())
        } else {
            None
        };
        Some(Node::Root { body: self.argument()?.into(), index })
    }

    fn delimiter(&mut self) -> Option<String> {
        self.skip();
        let letter = self.letter()?;
        if letter != '\\' {
            return Some(if letter == '.' { String::new() } else { letter.to_string() });
        }
        match self.command().and_then(|name| self.simple(name))? {
            Node::Symbol { text, .. } => Some(text),
            _ => None,
        }
    }

    fn fence(&mut self) -> Parsed {
        let left = self.delimiter()?;
        let body = self.row(&["\\right"])?;
        self.take("\\right").then_some(())?;
        Some(Node::Fence { left, right: self.delimiter()?, body: body.into() })
    }

    fn grid(&mut self) -> Parsed {
        let name = self.raw()?;
        let (left, right, is_left) = match name.trim_end_matches('*') {
            "matrix" | "smallmatrix" | "gathered" => ("", "", false),
            "aligned" | "align" | "split" => ("", "", true),
            "pmatrix" => ("(", ")", false),
            "bmatrix" => ("[", "]", false),
            "Bmatrix" => ("{", "}", false),
            "vmatrix" => ("|", "|", false),
            "Vmatrix" => ("‖", "‖", false),
            "cases" => ("{", "", true),
            _ => return None,
        };
        let mut rows = vec![Vec::new()];
        loop {
            let cell = self.row(&["&", "\\\\", "\\end"])?;
            rows.last_mut()?.push(cell);
            self.cells += 1;
            if self.cells > MOST_CELLS {
                return None;
            }
            if self.take("&") {
                continue;
            }
            if self.take("\\\\") {
                rows.push(Vec::new());
                continue;
            }
            self.take("\\end").then_some(())?;
            break;
        }
        (self.raw()? == name).then_some(())?;
        if rows.last().is_some_and(|row| row.iter().all(|cell| matches!(cell, Node::Row(nodes) if nodes.is_empty()))) && rows.len() > 1 {
            rows.pop();
        }
        Some(Node::Fence { left: left.to_owned(), right: right.to_owned(), body: Node::Grid { rows, is_left }.into() })
    }
}

pub(crate) fn parse(latex: &str) -> Option<Node> {
    if latex.len() > LONGEST {
        return None;
    }
    let mut parser = Parser { rest: latex.trim().trim_matches('$'), face: Face::Italic, depth: 0, cells: 0 };
    let row = parser.row(&["\\end", "\\right", "}", "&"])?;
    parser.rest.is_empty().then_some(row)
}
