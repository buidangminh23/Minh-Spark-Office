use crate::xml::{escape, escape_attribute, local_name, Node};

pub const MATH: &str = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const FALLBACK: &str = "Phương trình";
const ROOTS: [&str; 2] = ["m:oMath", "m:oMathPara"];
const BLOCKED: [&str; 4] = ["a:hlink", "a:blip", "a:snd", "a:extLst"];
const BODY: &str = "p:txBody";

fn allowed(name: &str) -> bool {
    let plain = name.strip_prefix("m:").or(name.strip_prefix("a:")).is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte)));
    (plain && !BLOCKED.iter().any(|blocked| name.starts_with(blocked))) || name == "a14:m" || name == BODY
}

fn allowed_attribute(name: &str) -> bool {
    let word = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"_-".contains(&byte));
    let own = word(name) && name.starts_with(|character: char| character.is_ascii_alphabetic()) && name != "xmlns";
    own || name == "xml:space" || name.strip_prefix("m:").is_some_and(word)
}

pub fn serialize(node: &Node) -> String {
    if !allowed(&node.name) {
        return String::new();
    }
    let attrs: String = node.attrs.iter().filter(|(name, _)| allowed_attribute(name)).map(|(name, value)| format!(" {name}=\"{}\"", escape_attribute(value))).collect();
    let body = if node.children.is_empty() { escape(&node.text).replace("&quot;", "\"") } else { node.children.iter().map(serialize).collect() };
    if body.is_empty() {
        return format!("<{}{attrs}/>", node.name);
    }
    format!("<{0}{attrs}>{body}</{0}>", node.name)
}

fn roots(node: &Node) -> impl Iterator<Item = &Node> {
    node.children.iter().filter(|item| ROOTS.contains(&item.name.as_str()))
}

pub fn equation_xml(node: &Node) -> String {
    roots(node).map(serialize).collect()
}

pub fn equation_text(node: &Node) -> String {
    let texts: Vec<String> = roots(node).map(text).collect();
    let joined = texts.join(" ");
    let lines: Vec<&str> = joined.split('\n').map(str::trim).collect();
    let shown = if lines.len() > 1 { lines.join(" ") } else { joined };
    let shown = shown.trim();
    if shown.is_empty() { FALLBACK.to_owned() } else { shown.to_owned() }
}

fn is_mark(character: char) -> bool {
    matches!(character, '\u{300}'..='\u{36f}' | '\u{1ab0}'..='\u{1aff}' | '\u{1dc0}'..='\u{1dff}' | '\u{20d0}'..='\u{20ff}')
}

fn is_atom(text: &str) -> bool {
    let mut characters = text.chars();
    let letter = characters.next().is_some_and(char::is_alphabetic) && characters.all(is_mark);
    let digits = !text.is_empty() && text.split(['.', ',']).all(|part| !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit()));
    letter || digits
}

fn is_word(text: &str) -> bool {
    !text.is_empty() && text.chars().all(|character| character.is_alphanumeric() || is_mark(character) || matches!(character, '.' | ','))
}

fn is_enclosed(text: &str) -> bool {
    if !(text.starts_with('(') && text.ends_with(')')) {
        return false;
    }
    let mut depth = 0;
    text[..text.len() - 1].chars().all(|character| {
        depth += i32::from(character == '(') - i32::from(character == ')');
        depth != 0
    })
}

fn grouped(text: &str, simple: fn(&str) -> bool) -> String {
    if text.is_empty() || simple(text) || is_enclosed(text) { text.to_owned() } else { format!("({text})") }
}

fn scripts(sub: &str, sup: &str) -> String {
    let part = |sign: &str, text: String| if text.is_empty() { text } else { format!("{sign}{text}") };
    part("_", grouped(sub, is_word)) + &part("^", grouped(sup, is_atom))
}

fn find<'a>(node: &'a Node, name: &str) -> Option<&'a Node> {
    node.children.iter().find(|item| item.local() == name)
}

fn value(node: &Node) -> &str {
    node.attrs.iter().find(|(name, _)| local_name(name) == "val").map_or("", |(_, value)| value)
}

fn property<'a>(node: &'a Node, group: &str, name: &str) -> Option<&'a str> {
    find(find(node, group)?, name).map(value)
}

fn part(node: &Node, name: &str) -> String {
    find(node, name).map(text).unwrap_or_default()
}

fn joined(node: &Node, name: &str, separator: &str) -> String {
    node.children.iter().filter(|item| item.local() == name).map(text).collect::<Vec<_>>().join(separator)
}

fn text(node: &Node) -> String {
    let scripted = || scripts(&part(node, "sub"), &part(node, "sup"));
    match node.local() {
        "r" => run(node),
        "f" if property(node, "fPr", "type") == Some("noBar") => format!("{}¦{}", part(node, "num"), part(node, "den")),
        "f" => format!("{}/{}", grouped(&part(node, "num"), is_word), grouped(&part(node, "den"), is_atom)),
        "rad" => radical(node),
        "sSub" => grouped(&part(node, "e"), is_word) + &scripted(),
        "sSup" | "sSubSup" => grouped(&part(node, "e"), is_atom) + &scripted(),
        "sPre" => format!("{} {}", scripted(), part(node, "e")),
        "nary" => format!("{}{} {}", property(node, "naryPr", "chr").unwrap_or("∫"), scripted(), part(node, "e")),
        "limLow" => format!("{}_{}", part(node, "e"), grouped(&part(node, "lim"), is_word)),
        "limUpp" => format!("{}^{}", part(node, "e"), grouped(&part(node, "lim"), is_atom)),
        "func" => format!("{} {}", part(node, "fName"), part(node, "e")),
        "d" => delimited(node),
        "acc" => accented(node, property(node, "accPr", "chr").unwrap_or("\u{302}")),
        "bar" => accented(node, if property(node, "barPr", "pos") == Some("top") { "\u{304}" } else { "\u{332}" }),
        "m" => joined(node, "mr", "; "),
        "mr" => joined(node, "e", ", "),
        "eqArr" => joined(node, "e", "; ").replace('&', ""),
        "del" | "moveFrom" => String::new(),
        name if name.ends_with("Pr") => String::new(),
        _ => node.children.iter().map(text).collect(),
    }
}

fn run(node: &Node) -> String {
    let hidden = |item: &Node| item.local() == "rPr" && find(item, "vanish").is_some_and(|vanish| !matches!(value(vanish), "0" | "false" | "off"));
    if node.children.iter().any(hidden) {
        return String::new();
    }
    node.children.iter().filter(|item| item.local() == "t").map(|item| item.text.as_str()).collect()
}

fn radical(node: &Node) -> String {
    let degree = part(node, "deg");
    let sign = match degree.trim() {
        "" | "2" => "√".to_owned(),
        "3" => "∛".to_owned(),
        "4" => "∜".to_owned(),
        other => format!("{}√", grouped(other, is_atom)),
    };
    sign + &grouped(&part(node, "e"), is_atom)
}

fn delimited(node: &Node) -> String {
    let side = |name: &str, fallback: &'static str| property(node, "dPr", name).unwrap_or(fallback).to_owned();
    side("begChr", "(") + &joined(node, "e", &side("sepChr", "|")) + &side("endChr", ")")
}

fn accented(node: &Node, mark: &str) -> String {
    let body = part(node, "e");
    if is_atom(&body) { body + mark } else { body }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::xml::parse;

    #[test]
    fn equations_read_as_text_and_drop_links() {
        let root = parse("<a14:m><m:oMath><m:f><m:num><m:r><m:t>a+b</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f><a:hlinkClick/></m:oMath></a14:m>").expect("xml");
        let node = root.child("a14:m").expect("node");
        assert_eq!(equation_text(node), "(a+b)/2");
        assert!(!equation_xml(node).contains("hlink"));
    }
}
