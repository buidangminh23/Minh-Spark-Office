use super::paint::is_drawable;
use office_paint::mathml;

const SPECIAL: [(char, &str); 12] = [
    ('\\', "\\textbackslash{}"),
    ('{', "\\{"),
    ('}', "\\}"),
    ('$', "\\$"),
    ('&', "\\&"),
    ('#', "\\#"),
    ('_', "\\_"),
    ('%', "\\%"),
    ('~', "\\textasciitilde{}"),
    ('^', "\\textasciicircum{}"),
    ('[', "{[}"),
    (']', "{]}"),
];
const LIGATURES: &str = "-<>'`,";
const DENIED: [&str; 23] = ["write", "input", "include", "openout", "openin", "read", "catcode", "def", "edef", "gdef", "let", "csname", "immediate", "special", "usepackage", "newcommand", "renewcommand", "loop", "directlua", "makeatletter", "href", "url", "end{document}"];
const DENIED_SIGNS: [char; 3] = ['$', '#', '%'];

pub(super) fn escaped(text: &str) -> String {
    let mut made = String::with_capacity(text.len());
    let mut letters = text.chars().filter(|letter| is_drawable(*letter)).peekable();
    while let Some(letter) = letters.next() {
        match SPECIAL.iter().find(|entry| entry.0 == letter) {
            Some((_, words)) => made += words,
            None if letter == '\t' => made += "\\quad ",
            None => made.push(letter),
        }
        let joins = (LIGATURES.contains(letter) && letters.peek() == Some(&letter)) || (matches!(letter, '?' | '!') && letters.peek() == Some(&'`'));
        if joins {
            made += "{}";
        }
    }
    made
}

pub(super) fn address(url: &str) -> String {
    let mut made = String::with_capacity(url.len());
    for letter in url.chars() {
        match letter {
            '\\' | '{' | '}' | '^' | ' ' => made += &format!("\\%{:02X}", letter as u32),
            '%' | '#' | '&' | '_' => made.extend(['\\', letter]),
            _ => made.push(letter),
        }
    }
    made
}

fn is_balanced(latex: &str) -> bool {
    let mut depth = 0;
    for letter in latex.chars() {
        match letter {
            '{' => depth += 1,
            '}' if depth == 0 => return false,
            '}' => depth -= 1,
            _ => {}
        }
    }
    depth == 0
}

pub(super) fn is_safe_math(latex: &str) -> bool {
    let bare = ["\\\\", "\\$", "\\#", "\\%", "\\{", "\\}"].iter().fold(latex.to_owned(), |text, sign| text.replace(sign, " "));
    let is_denied = DENIED.iter().any(|name| latex.contains(&format!("\\{name}"))) || latex.contains("^^") || bare.contains(DENIED_SIGNS);
    !is_denied && is_balanced(&bare) && mathml(latex, false).is_some()
}

pub(super) fn add(text: &mut String, part: &str) {
    let last = text.trim_end_matches('\n').chars().last();
    let first = part.chars().next();
    let touches = last == first && last.is_some_and(|letter| LIGATURES.contains(letter));
    let starred = text.ends_with("\\\\\n") && first == Some('*');
    if touches || starred || (matches!(last, Some('?' | '!')) && first == Some('`')) {
        text.push_str("{}");
    }
    text.push_str(part);
}
