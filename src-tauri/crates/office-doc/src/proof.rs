use crate::document::{Document, Selection};
use crate::inline::Inline;
use crate::node::Node;
use crate::tree::{self, Path, Position};
use std::collections::HashMap;
use std::ops::Range;
use std::sync::Arc;

const NO_PROOF: &str = "noProof";
const LONGEST_SENTENCE: usize = 60;
const EASIEST: f64 = 120.0;
const HARDER_PER_WORD: f64 = 2.2;
const LONGEST_SAMPLE: usize = 30;
const PAUSES: &str = ",;:";
const STOPS: &str = ".!?";
const VIETNAMESE: &str = "ăâêôơưđàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ";
const SMALL_WORDS: &str = " của và là các những một có không được cho với trong này đó để đã sẽ đang rất khi thì mà bởi vì nên nhưng hoặc cũng như theo về tại ở đến ra vào lên xuống mỗi mọi tôi bạn chúng ta họ nó ";
const MISSPELT: [(&str, &str); 27] = [
    ("sử lý", "xử lý"),
    ("chuẩn đoán", "chẩn đoán"),
    ("sát nhập", "sáp nhập"),
    ("dành giật", "giành giật"),
    ("giành dụm", "dành dụm"),
    ("suất sắc", "xuất sắc"),
    ("nghành", "ngành"),
    ("thăm quan", "tham quan"),
    ("bổ xung", "bổ sung"),
    ("suất xứ", "xuất xứ"),
    ("dấu diếm", "giấu giếm"),
    ("sơ xuất", "sơ suất"),
    ("chính sát", "chính xác"),
    ("ngoằn nghèo", "ngoằn ngoèo"),
    ("dục dã", "giục giã"),
    ("lãng mạng", "lãng mạn"),
    ("bàn hoàn", "bàng hoàng"),
    ("xắp xếp", "sắp xếp"),
    ("sáng xuất", "sáng suốt"),
    ("kỉ niệm", "kỷ niệm"),
    ("trân thành", "chân thành"),
    ("giảm thiểu tối đa", "giảm tối đa"),
    ("teh", "the"),
    ("recieve", "receive"),
    ("seperate", "separate"),
    ("occured", "occurred"),
    ("definately", "definitely"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FaultKind {
    Spelling,
    Grammar,
    Style,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Fault {
    pub kind: FaultKind,
    pub message: &'static str,
    pub detail: String,
    pub text: String,
    pub fix: Option<String>,
    pub place: Selection,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Ease {
    pub words: usize,
    pub words_in_sentence: f64,
    pub score: u32,
}

struct Mistake {
    kind: FaultKind,
    message: &'static str,
    detail: String,
    range: Range<usize>,
    fix: Option<String>,
}

fn mistake(kind: FaultKind, message: &'static str, range: Range<usize>, fix: String) -> Mistake {
    Mistake { kind, message, detail: String::new(), range, fix: Some(fix) }
}

fn capitalised(word: &str) -> String {
    let mut letters = word.chars();
    letters.next().map(|first| first.to_uppercase().chain(letters).collect()).unwrap_or_default()
}

fn one_lower(letter: char) -> char {
    let mut lower = letter.to_lowercase();
    match (lower.next(), lower.next()) {
        (Some(only), None) if only.len_utf8() == letter.len_utf8() => only,
        _ => letter,
    }
}

fn runs(text: &str, belongs: impl Fn(char) -> bool) -> Vec<Range<usize>> {
    let mut found: Vec<Range<usize>> = Vec::new();
    for (at, letter) in text.char_indices().filter(|(_, letter)| belongs(*letter)) {
        let end = at + letter.len_utf8();
        match found.last_mut().filter(|run| run.end == at) {
            Some(run) => run.end = end,
            None => found.push(at..end),
        }
    }
    found
}

fn misspelt(text: &str) -> Vec<Mistake> {
    let lower: String = text.chars().map(one_lower).collect();
    let mut found = Vec::new();
    for word in runs(&lower, char::is_alphabetic) {
        let rest = &lower[word.start..];
        let ends = |wrong: &str| !rest[wrong.len()..].starts_with(char::is_alphabetic);
        for (wrong, right) in MISSPELT.into_iter().filter(|(wrong, _)| rest.starts_with(wrong) && ends(wrong)) {
            let fix = if text[word.start..].starts_with(char::is_uppercase) { capitalised(right) } else { right.to_owned() };
            let range = word.start..word.start + wrong.len();
            found.push(Mistake { detail: right.to_owned(), ..mistake(FaultKind::Spelling, "Có thể sai chính tả: nên dùng “{0}”", range, fix) });
        }
    }
    found
}

fn spaces(text: &str) -> Vec<Mistake> {
    let mut found = Vec::new();
    for run in runs(text, char::is_whitespace).into_iter().filter(|run| !text[run.clone()].contains('\n')) {
        let (before, after) = (text[..run.start].chars().next_back(), text[run.end..].chars().next());
        if run.len() > 1 && text[run.clone()].bytes().all(|byte| byte == b' ') {
            found.push(mistake(FaultKind::Style, "Thừa khoảng trắng", run.clone(), " ".to_owned()));
        }
        match (before, after) {
            (_, Some(mark)) if PAUSES.contains(mark) || STOPS.contains(mark) => found.push(mistake(FaultKind::Style, "Không đặt khoảng trắng trước dấu câu", run.start..run.end + 1, mark.to_string())),
            (Some('('), _) => found.push(mistake(FaultKind::Style, "Khoảng trắng thừa trong ngoặc", run.start - 1..run.end, "(".to_owned())),
            (_, Some(')')) => found.push(mistake(FaultKind::Style, "Khoảng trắng thừa trong ngoặc", run.start..run.end + 1, ")".to_owned())),
            (Some(stop), Some(next)) if STOPS.contains(stop) && next.is_lowercase() => {
                let range = run.start - 1..run.end + next.len_utf8();
                found.push(mistake(FaultKind::Grammar, "Đầu câu nên viết hoa", range, format!("{stop} {}", next.to_uppercase())));
            }
            _ => {}
        }
    }
    found
}

fn tight_marks(text: &str) -> Vec<Mistake> {
    let pauses = text.char_indices().filter(|(at, letter)| PAUSES.contains(*letter) && text[at + 1..].starts_with(char::is_alphabetic));
    pauses.map(|(at, mark)| mistake(FaultKind::Style, "Thiếu khoảng trắng sau dấu câu", at..at + 1, format!("{mark} "))).collect()
}

fn doubled(text: &str) -> Vec<Mistake> {
    let vietnamese = text.chars().any(|letter| !letter.is_ascii() && VIETNAMESE.contains(one_lower(letter)));
    let words = runs(text, char::is_alphanumeric);
    let mut found: Vec<Mistake> = Vec::new();
    for pair in words.windows(2) {
        let (first, second) = (&text[pair[0].clone()], &text[pair[1].clone()]);
        let apart = &text[pair[0].end..pair[1].start];
        let used = found.last().is_some_and(|last| last.range.end > pair[0].start);
        let same = first.chars().map(one_lower).eq(second.chars().map(one_lower)) && first.chars().all(char::is_alphabetic) && apart.chars().all(char::is_whitespace);
        if same && !used && (!vietnamese || SMALL_WORDS.contains(&format!(" {} ", first.to_lowercase()))) {
            found.push(mistake(FaultKind::Grammar, "Từ bị lặp liên tiếp", pair[0].start..pair[1].end, first.to_owned()));
        }
    }
    found
}

fn sentences(text: &str) -> Vec<Range<usize>> {
    let breaks = runs(text, char::is_whitespace).into_iter().filter(|run| text[..run.start].ends_with(|letter| STOPS.contains(letter)));
    let mut start = 0;
    let mut found: Vec<Range<usize>> = breaks.map(|run| std::mem::replace(&mut start, run.end)..run.start).collect();
    found.push(start..text.len());
    found
}

fn whole(text: &str) -> Vec<Mistake> {
    let mut found = Vec::new();
    let start = text.len() - text.trim_start().len();
    if let Some(first) = text[start..].chars().next().filter(|letter| letter.is_lowercase()) {
        found.push(mistake(FaultKind::Grammar, "Đoạn văn nên bắt đầu bằng chữ hoa", start..start + first.len_utf8(), first.to_uppercase().collect()));
    }
    if text.matches('(').count() != text.matches(')').count() {
        let end = text.char_indices().nth(LONGEST_SAMPLE).map_or(text.len(), |letter| letter.0);
        found.push(Mistake { fix: None, ..mistake(FaultKind::Grammar, "Dấu ngoặc đơn chưa đóng/mở đủ", 0..end, String::new()) });
    }
    for range in sentences(text) {
        let words = text[range.clone()].split_whitespace().count();
        if words > LONGEST_SENTENCE {
            found.push(Mistake { fix: None, detail: words.to_string(), ..mistake(FaultKind::Style, "Câu quá dài ({0} từ), nên tách nhỏ cho dễ đọc", range, String::new()) });
        }
    }
    found
}

fn mistakes(text: &str) -> Vec<Mistake> {
    if text.trim().is_empty() {
        return Vec::new();
    }
    let mut found: Vec<Mistake> = [misspelt(text), spaces(text), tight_marks(text), doubled(text), whole(text)].into_iter().flatten().collect();
    found.sort_by_key(|mistake| mistake.range.start);
    found
}

struct Read {
    node: Arc<Node>,
    words: usize,
    sentences: usize,
    mistakes: Vec<Mistake>,
}

impl Read {
    fn new(node: &Arc<Node>, inline: &Inline) -> Self {
        let words = inline.words();
        let words = words.trim();
        let sentences = if words.is_empty() { 0 } else { sentences(words).len() };
        Self { node: node.clone(), words: words.split_whitespace().count(), sentences, mistakes: mistakes(&inline.text) }
    }

    fn faults<'a>(&'a self, inline: &'a Inline, path: &'a Path) -> impl Iterator<Item = Fault> + 'a {
        let place = |offset| Position::new(path.clone(), offset);
        self.mistakes.iter().map(move |mistake| Fault {
            kind: mistake.kind,
            message: mistake.message,
            detail: mistake.detail.clone(),
            text: inline.text[mistake.range.clone()].to_owned(),
            fix: mistake.fix.clone(),
            place: Selection { anchor: place(mistake.range.start), head: place(mistake.range.end) },
        })
    }
}

#[derive(Default)]
pub struct Proofreader {
    known: HashMap<*const Node, Read>,
}

impl Proofreader {
    pub fn check(&mut self, document: &Document) -> (Vec<Fault>, Ease) {
        let start = tree::edge_of(document.blocks(), true).unwrap_or_default();
        let mut known = std::mem::take(&mut self.known);
        let (mut found, mut words, mut count) = (Vec::new(), 0, 0);
        for (path, node) in tree::leaves(document.blocks(), &start, &[usize::MAX]) {
            let Some(inline) = node.inline().filter(|_| !node.flag(NO_PROOF)) else { continue };
            let read = known.remove(&Arc::as_ptr(node)).unwrap_or_else(|| Read::new(node, inline));
            words += read.words;
            count += read.sentences;
            found.extend(read.faults(inline, &path));
            self.known.insert(Arc::as_ptr(&read.node), read);
        }
        let words_in_sentence = words as f64 / count.max(1) as f64;
        let score = (EASIEST - words_in_sentence * HARDER_PER_WORD).round().clamp(0.0, 100.0) as u32;
        (found, Ease { words, words_in_sentence, score })
    }
}

impl Document {
    pub fn fix_faults(&mut self, faults: &[Fault]) -> usize {
        let mut chosen: Vec<(&Selection, &str)> = Vec::new();
        for fault in faults {
            let Some(fix) = &fault.fix else { continue };
            if chosen.last().is_none_or(|(last, _)| last.head <= fault.place.anchor) {
                chosen.push((&fault.place, fix));
            }
        }
        self.as_one(|document| chosen.iter().rev().for_each(|(place, fix)| document.replace(place, fix)));
        chosen.len()
    }
}

#[cfg(test)]
mod tests {
    use super::{mistakes, FaultKind};

    fn found(text: &str) -> Vec<(String, Option<String>)> {
        mistakes(text).into_iter().map(|mistake| (text[mistake.range].to_owned(), mistake.fix)).collect()
    }

    fn one(text: &str, wrong: &str, fix: &str) {
        assert_eq!(found(text), [(wrong.to_owned(), Some(fix.to_owned()))], "{text}");
    }

    #[test]
    fn each_rule_finds_its_own_mistake() {
        one("Phòng sử lý hồ sơ.", "sử lý", "xử lý");
        one("Sử lý hồ sơ.", "Sử lý", "Xử lý");
        one("Hai  chữ.", "  ", " ");
        one("Kế hoạch của của quý.", "của của", "của");
        one("Xong , tiếp.", " ,", ",");
        one("Xong,tiếp.", ",", ", ");
        one("Xong. tiếp.", ". t", ". T");
        one("Ghi ( chú).", "( ", "(");
        one("đoạn thường.", "đ", "Đ");
        assert_eq!(found("Ghi (chú."), [("Ghi (chú.".to_owned(), None)]);
    }

    #[test]
    fn correct_text_is_left_alone() {
        assert!(found("Xanh xanh, đo đỏ: 12,5 kg (đã cân) lúc 10:30. Xong!").is_empty());
        assert!(found("Bộ xử lý ở ngành này.").is_empty() && found("  ").is_empty());
    }

    #[test]
    fn a_long_sentence_is_named_with_its_length() {
        let long = format!("Câu {}.", "dài ".repeat(61).trim_end());
        let named = mistakes(&long);
        assert_eq!((named.len(), named[0].kind, named[0].detail.as_str()), (1, FaultKind::Style, "62"));
    }
}
