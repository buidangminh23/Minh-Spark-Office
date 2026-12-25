use super::to_latex::{ACCENTS, DELIMITERS, FUNCTIONS, GROUPS, LIMITS, NARY, SYMBOLS};
use crate::xml::Element;

const MAX_DEPTH: usize = 40;
const EXTRA_SYMBOLS: &[(&str, char)] = &[
    ("varepsilon", 'ε'), ("vartheta", 'ϑ'), ("varphi", 'φ'), ("dots", '…'), ("prime", '′'), ("mid", '∣'), ("ast", '∗'), ("star", '⋆'), ("oplus", '⊕'), ("otimes", '⊗'), ("ell", 'ℓ'), ("hbar", 'ℏ'), ("Re", 'ℜ'),
    ("Im", 'ℑ'), ("mapsto", '↦'), ("uparrow", '↑'), ("downarrow", '↓'), ("leftrightarrow", '↔'), ("Leftarrow", '⇐'), ("setminus", '∖'), ("ll", '≪'), ("gg", '≫'), ("because", '∵'), ("therefore", '∴'), ("nmid", '∤'),
    ("triangle", '△'), ("backslash", '\\'), ("langle", '⟨'), ("rangle", '⟩'), ("lceil", '⌈'), ("rceil", '⌉'), ("lfloor", '⌊'), ("rfloor", '⌋'), ("quad", '\u{2003}'), ("textbackslash", '\\'), ("textasciicircum", '^'),
    ("textasciitilde", '~'),
];
const EXTRA_NARY: &[(&str, char)] = &[("iint", '∬'), ("iiint", '∭'), ("bigcup", '⋃'), ("bigcap", '⋂'), ("coprod", '∐')];
const TEXTS: [&str; 5] = ["text", "mathrm", "textbf", "textit", "operatorname"];
const STYLES: [(&str, &str); 6] = [("mathbb", "double-struck"), ("mathcal", "script"), ("mathfrak", "fraktur"), ("mathbf", "bold"), ("mathsf", "sans-serif"), ("mathit", "italic")];
const FENCES: [(&str, &str, &str); 6] = [("pmatrix", "(", ")"), ("bmatrix", "[", "]"), ("Bmatrix", "{", "}"), ("vmatrix", "|", "|"), ("Vmatrix", "‖", "‖"), ("cases", "{", "")];
const ALIGNED: [&str; 7] = ["aligned", "align", "align*", "split", "gathered", "gather", "eqnarray"];
const EVEN_SPACES: [(char, char); 4] = [(',', '\u{2009}'), (':', '\u{205f}'), (';', '\u{2004}'), (' ', ' ')];
const DOUBLE_STRUCK: [(char, char); 7] = [('C', 'ℂ'), ('H', 'ℍ'), ('N', 'ℕ'), ('P', 'ℙ'), ('Q', 'ℚ'), ('R', 'ℝ'), ('Z', 'ℤ')];

#[derive(Clone, Debug, PartialEq)]
enum Token {
    Command(String),
    Letter(char),
    Open,
    Close,
    Up,
    Down,
    Cell,
    Row,
}

struct Parser {
    tokens: Vec<Token>,
    at: usize,
    depth: usize,
}

fn command(letters: &[char], at: usize) -> (Token, usize) {
    let name: String = letters[at..].iter().take_while(|letter| letter.is_ascii_alphabetic()).collect();
    if !name.is_empty() {
        let mut end = at + name.len();
        while !TEXTS.contains(&name.as_str()) && letters.get(end).is_some_and(|letter| *letter == ' ') {
            end += 1;
        }
        return (Token::Command(name), end);
    }
    match letters.get(at) {
        Some('\\') => (Token::Row, at + 1),
        Some(letter) => (EVEN_SPACES.iter().find(|entry| entry.0 == *letter).map_or_else(|| Token::Command(letter.to_string()), |entry| Token::Letter(entry.1)), at + 1),
        None => (Token::Letter('\\'), at),
    }
}

fn tokens(source: &str) -> Vec<Token> {
    let letters: Vec<char> = source.chars().collect();
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(letter) = letters.get(at) {
        at += 1;
        out.push(match letter {
            '\\' => {
                let (token, end) = command(&letters, at);
                at = end;
                token
            }
            '{' => Token::Open,
            '}' => Token::Close,
            '^' => Token::Up,
            '_' => Token::Down,
            '&' => Token::Cell,
            letter => Token::Letter(*letter),
        });
    }
    out
}

fn math_run(text: &str, style: Option<&str>, plain: bool) -> Element {
    let look = match (plain, style) {
        (true, _) => Some(Element::new("m:nor")),
        (_, Some("bold")) => Some(Element::new("m:sty").with("m:val", "b")),
        (_, Some("italic")) => Some(Element::new("m:sty").with("m:val", "i")),
        (_, Some(script)) => Some(Element::new("m:scr").with("m:val", script)),
        _ => None,
    };
    let look = look.map(|look| Element::new("m:rPr").holding(look));
    let fonts = Element::new("w:rPr").holding(Element::new("w:rFonts").with("w:ascii", "Cambria Math").with("w:hAnsi", "Cambria Math"));
    Element::new("m:r").holding_all(look).holding(fonts).holding(Element::new("m:t").with("xml:space", "preserve").saying(text))
}

fn part(name: &str, items: Vec<Element>) -> Element {
    Element::new(name).holding_all(items)
}

fn setting(holder: &str, name: &str, value: &str) -> Element {
    Element::new(holder).holding(Element::new(name).with("m:val", value))
}

fn bracketed(open: &str, close: &str, entries: Vec<Vec<Element>>) -> Element {
    let look = Element::new("m:dPr").holding(Element::new("m:begChr").with("m:val", open)).holding(Element::new("m:endChr").with("m:val", close));
    Element::new("m:d").holding(look).holding_all(entries.into_iter().map(|entry| part("m:e", entry)))
}

fn matrix(rows: Vec<Vec<Vec<Element>>>) -> Element {
    let width = rows.iter().map(Vec::len).max().unwrap_or(1);
    let row = |mut cells: Vec<Vec<Element>>| {
        cells.resize(width, Vec::new());
        Element::new("m:mr").holding_all(cells.into_iter().map(|cell| part("m:e", cell)))
    };
    let column = Element::new("m:mc").holding(Element::new("m:mcPr").holding(Element::new("m:count").with("m:val", width.to_string())).holding(Element::new("m:mcJc").with("m:val", "center")));
    Element::new("m:m").holding(Element::new("m:mPr").holding(Element::new("m:mcs").holding(column))).holding_all(rows.into_iter().map(row))
}

fn stacked(top: Vec<Element>, bottom: Vec<Element>, bar: bool) -> Element {
    let look = (!bar).then(|| setting("m:fPr", "m:type", "noBar"));
    Element::new("m:f").holding_all(look).holding(part("m:num", top)).holding(part("m:den", bottom))
}

fn double_struck(text: &str) -> Option<String> {
    text.chars().map(|letter| DOUBLE_STRUCK.iter().find(|entry| entry.0 == letter).map(|entry| entry.1)).collect()
}

impl Parser {
    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.at)
    }

    fn take(&mut self) -> Option<Token> {
        let token = self.tokens.get(self.at).cloned();
        self.at += 1;
        token
    }

    fn skip_spaces(&mut self) {
        while self.peek() == Some(&Token::Letter(' ')) {
            self.at += 1;
        }
    }

    fn argument(&mut self) -> Vec<Element> {
        self.skip_spaces();
        if self.peek() == Some(&Token::Open) {
            self.at += 1;
            let inner = self.sequence(&|token| *token == Token::Close);
            self.at += 1;
            return inner;
        }
        self.atom()
    }

    fn raw_argument(&mut self) -> String {
        self.skip_spaces();
        if self.peek() != Some(&Token::Open) {
            return self.take().map(|token| if let Token::Letter(letter) = token { letter.to_string() } else { String::new() }).unwrap_or_default();
        }
        self.at += 1;
        let (mut out, mut open) = (String::new(), 1);
        while let Some(token) = self.take() {
            match token {
                Token::Open => open += 1,
                Token::Close if open == 1 => break,
                Token::Close => open -= 1,
                Token::Letter(letter) => out.push(letter),
                Token::Command(name) => out.push_str(&symbol(&name).map_or(name, |letter| letter.to_string())),
                Token::Up => out.push('^'),
                Token::Down => out.push('_'),
                Token::Cell => out.push('&'),
                Token::Row => out.push(' '),
            }
        }
        out
    }

    fn sequence(&mut self, ends: &dyn Fn(&Token) -> bool) -> Vec<Element> {
        let mut out: Vec<Element> = Vec::new();
        while self.peek().is_some_and(|token| !ends(token)) {
            for item in self.scripted() {
                join(&mut out, item);
            }
        }
        out
    }

    fn scripts(&mut self) -> (Option<Vec<Element>>, Option<Vec<Element>>) {
        let (mut low, mut high) = (None, None);
        loop {
            match self.peek() {
                Some(Token::Down) if low.is_none() => {
                    self.at += 1;
                    low = Some(self.argument());
                }
                Some(Token::Up) if high.is_none() => {
                    self.at += 1;
                    high = Some(self.argument());
                }
                _ => return (low, high),
            }
        }
    }

    fn scripted(&mut self) -> Vec<Element> {
        let empty = self.tokens.get(self.at..self.at + 2) == Some(&[Token::Open, Token::Close]);
        let base = self.atom();
        let (low, high) = self.scripts();
        if empty && (low.is_some() || high.is_some()) {
            let next = self.atom();
            return vec![Element::new("m:sPre").holding(part("m:sub", low.unwrap_or_default())).holding(part("m:sup", high.unwrap_or_default())).holding(part("m:e", next))];
        }
        let name = match (&low, &high) {
            (None, None) => return base,
            (Some(_), None) => "m:sSub",
            (None, Some(_)) => "m:sSup",
            (Some(_), Some(_)) => "m:sSubSup",
        };
        let scripts = low.map(|low| part("m:sub", low)).into_iter().chain(high.map(|high| part("m:sup", high)));
        vec![Element::new(name).holding(part("m:e", base)).holding_all(scripts)]
    }

    fn atom(&mut self) -> Vec<Element> {
        self.depth += 1;
        let token = self.take().filter(|_| self.depth <= MAX_DEPTH);
        let out = self.shown(token);
        self.depth -= 1;
        out
    }

    fn shown(&mut self, token: Option<Token>) -> Vec<Element> {
        match token {
            Some(Token::Letter(letter)) => vec![math_run(&letter.to_string(), None, false)],
            Some(Token::Open) => {
                let inner = self.sequence(&|token| *token == Token::Close);
                self.at += 1;
                inner
            }
            Some(Token::Command(name)) => self.command(&name),
            Some(Token::Up | Token::Down) => {
                self.at -= 1;
                Vec::new()
            }
            Some(Token::Cell) => vec![math_run("&", None, false)],
            _ => Vec::new(),
        }
    }

    fn command(&mut self, name: &str) -> Vec<Element> {
        match name {
            "frac" | "dfrac" | "tfrac" => {
                let top = self.argument();
                vec![stacked(top, self.argument(), true)]
            }
            "binom" => {
                let top = self.argument();
                vec![bracketed("(", ")", vec![vec![stacked(top, self.argument(), false)]])]
            }
            "sqrt" => vec![self.root()],
            "left" => vec![self.fenced()],
            "begin" => self.environment(),
            "underset" | "overset" | "stackrel" => {
                let limit = self.argument();
                let base = self.argument();
                vec![limited(name != "underset", base, limit)]
            }
            "overline" | "underline" => vec![Element::new("m:bar").holding(setting("m:barPr", "m:pos", if name == "overline" { "top" } else { "bot" })).holding(part("m:e", self.argument()))],
            "boxed" => vec![Element::new("m:borderBox").holding(part("m:e", self.argument()))],
            "limits" | "nolimits" | "displaystyle" | "textstyle" | "middle" | "right" | "!" => Vec::new(),
            "qquad" => vec![math_run("\u{2003}\u{2003}", None, false)],
            "widehat" => vec![accent('\u{302}', self.argument())],
            "widetilde" => vec![accent('\u{303}', self.argument())],
            _ if TEXTS.contains(&name) => vec![math_run(&self.raw_argument(), None, true)],
            _ => self.named(name),
        }
    }

    fn named(&mut self, name: &str) -> Vec<Element> {
        if let Some(style) = STYLES.iter().find(|entry| entry.0 == name) {
            let text = self.raw_argument();
            let letters = double_struck(&text).filter(|_| name == "mathbb");
            return vec![letters.map_or_else(|| math_run(&text, Some(style.1), false), |letters| math_run(&letters, None, false))];
        }
        if let Some(entry) = ACCENTS.iter().find(|entry| entry.1 == name) {
            return vec![accent(entry.0, self.argument())];
        }
        if let Some(entry) = GROUPS.iter().find(|entry| entry.1 == name) {
            return vec![grouped(entry.0, self.argument())];
        }
        let large = NARY.iter().find(|entry| &entry.1[1..] == name).map(|entry| entry.0).or_else(|| EXTRA_NARY.iter().find(|entry| entry.0 == name).map(|entry| entry.1));
        if let Some(sign) = large {
            return vec![self.nary(sign)];
        }
        if FUNCTIONS.contains(&name) {
            return vec![self.function(name)];
        }
        let shown = symbol(name).map_or_else(|| name.to_owned(), |letter| letter.to_string());
        vec![math_run(&shown, None, false)]
    }

    fn root(&mut self) -> Element {
        let mut degree = Vec::new();
        if self.peek() == Some(&Token::Letter('[')) {
            self.at += 1;
            degree = self.sequence(&|token| *token == Token::Letter(']'));
            self.at += 1;
        }
        let look = degree.is_empty().then(|| setting("m:radPr", "m:degHide", "1"));
        Element::new("m:rad").holding_all(look).holding(part("m:deg", degree)).holding(part("m:e", self.argument()))
    }

    fn fence(&mut self) -> String {
        self.skip_spaces();
        match self.take() {
            Some(Token::Letter('.')) | None => String::new(),
            Some(Token::Letter(letter)) => letter.to_string(),
            Some(Token::Command(name)) => {
                let known = DELIMITERS.iter().find(|entry| entry.1.trim() == format!("\\{name}")).map(|entry| entry.0);
                known.or_else(|| symbol(&name)).map_or(name, |letter| letter.to_string())
            }
            Some(_) => String::new(),
        }
    }

    fn fenced(&mut self) -> Element {
        let open = self.fence();
        let is = |token: &Token, name: &str| matches!(token, Token::Command(own) if own == name);
        let mut entries = Vec::new();
        loop {
            entries.push(self.sequence(&|token| is(token, "middle") || is(token, "right")));
            let Some(token) = self.take() else { return bracketed(&open, "", entries) };
            let close = self.fence();
            if is(&token, "right") {
                return bracketed(&open, &close, entries);
            }
        }
    }

    fn rows(&mut self) -> Vec<Vec<Vec<Element>>> {
        let mut rows = vec![Vec::new()];
        loop {
            let cell = self.sequence(&|token| matches!(token, Token::Cell | Token::Row) || matches!(token, Token::Command(name) if name == "end"));
            if let Some(row) = rows.last_mut() {
                row.push(trimmed(cell));
            }
            match self.take() {
                Some(Token::Cell) => {}
                Some(Token::Row) => rows.push(Vec::new()),
                _ => break,
            }
        }
        self.raw_argument();
        rows.retain(|row| row.iter().any(|cell| !cell.is_empty()));
        rows
    }

    fn environment(&mut self) -> Vec<Element> {
        let name = self.raw_argument();
        let rows = self.rows();
        if ALIGNED.contains(&name.as_str()) {
            let line = |row: Vec<Vec<Element>>| {
                let mut out = Vec::new();
                for (at, cell) in row.into_iter().enumerate() {
                    out.extend((at > 0).then(|| math_run("&", None, false)));
                    out.extend(cell);
                }
                part("m:e", out)
            };
            return vec![Element::new("m:eqArr").holding_all(rows.into_iter().map(line))];
        }
        let grid = matrix(rows);
        vec![match FENCES.iter().find(|entry| entry.0 == name) {
            Some((_, open, close)) => bracketed(open, close, vec![vec![grid]]),
            None => grid,
        }]
    }

    fn operand(&mut self) -> Vec<Element> {
        self.skip_spaces();
        let ends = |token: &Token| matches!(token, Token::Close | Token::Cell | Token::Row) || matches!(token, Token::Command(name) if ["right", "middle", "end"].contains(&name.as_str()));
        if self.peek().is_none_or(ends) { Vec::new() } else { self.scripted() }
    }

    fn nary(&mut self, sign: char) -> Element {
        while matches!(self.peek(), Some(Token::Command(name)) if name.ends_with("limits")) {
            self.at += 1;
        }
        let (low, high) = self.scripts();
        let mut look = Element::new("m:naryPr").holding(Element::new("m:chr").with("m:val", sign.to_string()));
        look.push(Element::new("m:limLoc").with("m:val", if "∫∬∭∮".contains(sign) { "subSup" } else { "undOvr" }));
        for (name, part) in [("m:subHide", &low), ("m:supHide", &high)] {
            if part.is_none() {
                look.push(Element::new(name).with("m:val", "1"));
            }
        }
        let body = self.operand();
        Element::new("m:nary").holding(look).holding(part("m:sub", low.unwrap_or_default())).holding(part("m:sup", high.unwrap_or_default())).holding(part("m:e", body))
    }

    fn function(&mut self, name: &str) -> Element {
        let mut shown = vec![math_run(name, None, true)];
        let (low, high) = self.scripts();
        if LIMITS.contains(&name) {
            for (upper, limit) in [(false, low), (true, high)] {
                if let Some(limit) = limit {
                    shown = vec![limited(upper, shown, limit)];
                }
            }
        } else if let Some(high) = high {
            shown = vec![Element::new("m:sSup").holding(part("m:e", shown)).holding(part("m:sup", high))];
        } else if let Some(low) = low {
            shown = vec![Element::new("m:sSub").holding(part("m:e", shown)).holding(part("m:sub", low))];
        }
        let body = self.operand();
        Element::new("m:func").holding(part("m:fName", shown)).holding(part("m:e", body))
    }
}

fn symbol(name: &str) -> Option<char> {
    let mut letters = name.chars();
    match (letters.next(), letters.next()) {
        (Some('|'), None) => Some('‖'),
        (Some(letter), None) if !letter.is_ascii_alphabetic() => Some(letter),
        _ => SYMBOLS.iter().chain(EXTRA_SYMBOLS).find(|entry| entry.0 == name).map(|entry| entry.1),
    }
}

fn accent(mark: char, base: Vec<Element>) -> Element {
    Element::new("m:acc").holding(setting("m:accPr", "m:chr", &mark.to_string())).holding(part("m:e", base))
}

fn grouped(mark: char, base: Vec<Element>) -> Element {
    let look = setting("m:groupChrPr", "m:chr", &mark.to_string());
    let look = if mark == '⏟' { look } else { look.holding(Element::new("m:pos").with("m:val", "top")).holding(Element::new("m:vertJc").with("m:val", "bot")) };
    Element::new("m:groupChr").holding(look).holding(part("m:e", base))
}

fn limited(upper: bool, base: Vec<Element>, limit: Vec<Element>) -> Element {
    Element::new(if upper { "m:limUpp" } else { "m:limLow" }).holding(part("m:e", base)).holding(part("m:lim", limit))
}

fn plain_text(element: &Element) -> Option<String> {
    (element.is("r") && element.child("rPr").is_some_and(|own| own.name.starts_with("w:"))).then(|| element.text())
}

fn join(out: &mut Vec<Element>, item: Element) {
    let merged = out.last().and_then(plain_text).zip(plain_text(&item)).map(|(before, after)| before + &after);
    match (merged, out.last_mut()) {
        (Some(text), Some(last)) => *last = math_run(&text, None, false),
        _ => out.push(item),
    }
}

fn trimmed(mut cell: Vec<Element>) -> Vec<Element> {
    if let Some(text) = cell.first().and_then(plain_text) {
        cell[0] = math_run(text.trim_start(), None, false);
    }
    if let Some((last, text)) = cell.last_mut().and_then(|last| plain_text(last).map(|text| (last, text))) {
        *last = math_run(text.trim_end(), None, false);
    }
    cell.retain(|item| plain_text(item).as_deref() != Some(""));
    cell
}

pub fn from_latex(source: &str) -> Element {
    let mut parser = Parser { tokens: tokens(source), at: 0, depth: 0 };
    let mut items = Vec::new();
    while parser.peek().is_some() {
        for item in parser.sequence(&|token| *token == Token::Close) {
            join(&mut items, item);
        }
        parser.at += 1;
    }
    part("m:oMath", items)
}
