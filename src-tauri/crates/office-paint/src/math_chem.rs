const ARROWS: [(&str, &str); 4] = [("<=>", "\\rightleftharpoons"), ("<->", "\\leftrightarrow"), ("->", "\\longrightarrow"), ("<-", "\\longleftarrow")];

fn bracket(rest: &str) -> Option<(&str, &str)> {
    rest.strip_prefix('[')?.split_once(']')
}

fn condition(words: &str) -> Option<String> {
    if words.contains('\\') { Some(words.to_owned()) } else { formula(words) }
}

fn arrow(text: &str) -> Option<(String, &str)> {
    let (sign, latex) = ARROWS.iter().find(|(sign, _)| text.starts_with(sign))?;
    let mut rest = &text[sign.len()..];
    let mut drawn = (*latex).to_owned();
    for place in ["overset", "underset"] {
        let Some((words, after)) = bracket(rest) else { break };
        rest = after;
        drawn = format!("\\{place}{{{}}}{{{drawn}}}", condition(words)?);
    }
    Some((format!(" {drawn} "), rest))
}

fn charge(rest: &str) -> Option<(String, &str)> {
    let (inside, after) = match rest.strip_prefix('{') {
        Some(inside) => inside.split_once('}')?,
        None => rest.split_at(rest.bytes().take_while(|byte| matches!(byte, b'0'..=b'9' | b'+' | b'-')).count()),
    };
    let signs: String = inside.chars().map(|letter| format!("{{{letter}}}")).collect();
    (!signs.is_empty()).then_some((signs, after))
}

fn formula(text: &str) -> Option<String> {
    let mut drawn = String::new();
    let mut rest = text;
    let mut counts = false;
    while let Some(letter) = rest.chars().next() {
        let after = &rest[letter.len_utf8()..];
        let end = rest.find(|letter: char| !letter.is_ascii_digit()).unwrap_or(rest.len());
        (drawn, rest) = match letter {
            '0'..='9' if counts => (format!("{drawn}_{{{}}}", &rest[..end]), &rest[end..]),
            '0'..='9' => (format!("{drawn}{}\\,", &rest[..end]), &rest[end..]),
            '^' | '_' => {
                let (signs, after) = charge(after)?;
                (format!("{drawn}{letter}{{{signs}}}"), after)
            }
            '+' | '-' if after.is_empty() && counts => (format!("{drawn}^{{{{{letter}}}}}"), after),
            '-' | '=' | '/' => (format!("{drawn}{{{letter}}}"), after),
            '.' | '*' => (format!("{drawn}{{\\cdot}}"), after),
            '(' | ')' | '[' | ']' => (format!("{drawn}{letter}"), after),
            _ if letter.is_alphabetic() => (format!("{drawn}{letter}"), after),
            _ => return None,
        };
        counts = letter.is_alphabetic() || matches!(letter, ')' | ']') || (counts && letter.is_ascii_digit()) || matches!(letter, '^' | '_');
    }
    Some(drawn)
}

pub(crate) fn latex_of(chemistry: &str) -> Option<String> {
    let mut drawn = String::new();
    let mut rest = chemistry.trim();
    while !rest.is_empty() {
        if let Some((sign, after)) = arrow(rest) {
            drawn += &sign;
            rest = after.trim_start();
            continue;
        }
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        let word = &rest[..end];
        drawn += &match word {
            "+" => " + ".to_owned(),
            "v" => "\\downarrow".to_owned(),
            "^" => "\\uparrow".to_owned(),
            _ => formula(word)?,
        };
        rest = rest[end..].trim_start();
    }
    Some(drawn)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reactions_become_formulas() {
        assert_eq!(latex_of("2H2 + O2 -> 2H2O").unwrap(), "2\\,H_{2} + O_{2} \\longrightarrow 2\\,H_{2}O");
        assert_eq!(latex_of("SO4^2-").unwrap(), "SO_{4}^{{2}{-}}");
        assert_eq!(latex_of("H+").unwrap(), "H^{{+}}");
        assert!(latex_of("N2 + 3H2 <=>[t][p] 2NH3").unwrap().contains("\\underset{p}{\\overset{t}{\\rightleftharpoons}}"));
        assert!(latex_of("A \\foo").is_none() && latex_of("A^").is_none());
    }
}
