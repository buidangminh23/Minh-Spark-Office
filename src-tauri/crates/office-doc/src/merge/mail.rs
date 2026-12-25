use super::recipients::Recipients;

const LONGEST_LINK: usize = 1800;
const KEPT_SHARE: (usize, usize) = (9, 10);
const UNESCAPED: &[u8] = b"-_.!~*'()";

pub fn filled(text: &str, list: &Recipients, row: Option<usize>) -> String {
    let mut output = String::new();
    let mut rest = text;
    while let Some((before, after)) = rest.split_once('«') {
        output.push_str(before);
        match after.split_once('»').filter(|(name, _)| !name.is_empty()) {
            Some((name, tail)) => {
                output.push_str(list.value(row, name));
                rest = tail;
            }
            None => {
                output.push('«');
                rest = after;
            }
        }
    }
    output + rest
}

pub fn is_mail_address(text: &str) -> bool {
    let is_plain = |part: &str| !part.is_empty() && !part.chars().any(|letter| letter.is_whitespace() || "@,;<>".contains(letter));
    let Some((name, place)) = text.split_once('@') else { return false };
    let has_ending = place.char_indices().any(|(at, letter)| letter == '.' && at > 0 && at + 1 < place.len());
    is_plain(name) && is_plain(place) && has_ending
}

fn escaped(text: &str) -> String {
    let mut output = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || UNESCAPED.contains(&byte) {
            output.push(char::from(byte));
        } else {
            output.push_str(&format!("%{byte:02X}"));
        }
    }
    output
}

pub fn mail_link((to, copy): (&str, &str), subject: &str, body: &str) -> String {
    let copy = if copy.is_empty() { String::new() } else { format!("&cc={}", escaped(copy)) };
    let head = format!("mailto:{}?subject={}{copy}&body=", escaped(to), escaped(subject));
    let mut link = format!("{head}{}", escaped(body));
    let mut kept: Vec<char> = body.chars().collect();
    while link.len() > LONGEST_LINK && !kept.is_empty() {
        kept.truncate(kept.len() * KEPT_SHARE.0 / KEPT_SHARE.1);
        let text: String = kept.iter().collect();
        link = format!("{head}{}", escaped(&format!("{text}…")));
    }
    link
}
