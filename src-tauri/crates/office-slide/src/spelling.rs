use crate::document::Document;
use crate::element::ElementId;
use crate::finding::{cells, folded};
use std::ops::Range;

const MISSPELLINGS: [(&str, &str); 27] = [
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
const VIETNAMESE: &str = "ăâêôơưđàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ";
const LINKING: &str = "của và là các những một có không được cho với trong này đó để đã sẽ đang rất khi thì mà bởi vì nên nhưng hoặc cũng như theo về tại ở đến ra vào lên xuống mỗi mọi tôi bạn chúng ta họ nó";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Slip {
    pub slide: usize,
    pub element: ElementId,
    pub text: String,
    pub better: String,
    pub is_repeat: bool,
}

struct Found {
    range: Range<usize>,
    better: String,
    is_repeat: bool,
}

fn like(word: &str, sample: &str) -> String {
    let mut letters = word.chars();
    match letters.next().filter(|_| sample.starts_with(char::is_uppercase)) {
        Some(first) => first.to_uppercase().chain(letters).collect(),
        None => word.to_owned(),
    }
}

fn misspelled(text: &str) -> Vec<Found> {
    let (lower, places) = folded(text, false);
    let stands_alone = |range: &Range<usize>| !lower[..range.start].ends_with(char::is_alphabetic) && !lower[range.end..].starts_with(char::is_alphabetic);
    let hits = |(wrong, right): &(&'static str, &'static str)| {
        let ranges = lower.match_indices(wrong).map(|(start, hit)| start..start + hit.len()).filter(stands_alone).collect::<Vec<_>>();
        let right = *right;
        ranges.into_iter().map(move |range| (range, right)).collect::<Vec<_>>()
    };
    let found = |(range, right): (Range<usize>, &str)| {
        let range = places[range.start]..places[range.end];
        Found { better: like(right, &text[range.clone()]), range, is_repeat: false }
    };
    MISSPELLINGS.iter().flat_map(hits).map(found).collect()
}

fn words(text: &str) -> Vec<Range<usize>> {
    let mut words: Vec<Range<usize>> = Vec::new();
    for (at, letter) in text.char_indices().filter(|(_, letter)| letter.is_alphabetic()) {
        match words.last_mut().filter(|word| word.end == at) {
            Some(word) => word.end += letter.len_utf8(),
            None => words.push(at..at + letter.len_utf8()),
        }
    }
    words
}

fn repeated(text: &str) -> Vec<Found> {
    let words = words(text);
    let is_vietnamese = text.to_lowercase().chars().any(|letter| VIETNAMESE.contains(letter));
    let (mut found, mut at) = (Vec::new(), 0);
    while at + 1 < words.len() {
        let (first, second) = (words[at].clone(), words[at + 1].clone());
        let gap = &text[first.end..second.start];
        let word = text[first.clone()].to_lowercase();
        let is_pair = !gap.is_empty() && gap.chars().all(char::is_whitespace) && word == text[second.clone()].to_lowercase();
        if !is_pair || text[..first.start].ends_with(char::is_numeric) || text[second.end..].starts_with(char::is_numeric) {
            at += 1;
            continue;
        }
        if !is_vietnamese || LINKING.split(' ').any(|linking| linking == word) {
            found.push(Found { range: first.start..second.end, better: text[first].to_owned(), is_repeat: true });
        }
        at += 2;
    }
    found
}

fn slips(text: &str) -> Vec<Found> {
    let mut found = misspelled(text);
    found.extend(repeated(text));
    found.sort_by_key(|slip| slip.range.start);
    found
}

impl Document {
    pub fn slips(&self) -> Vec<Slip> {
        let mut all = Vec::new();
        for (slide, element) in self.slides.iter().enumerate().flat_map(|(index, slide)| slide.elements.iter().map(move |element| (index, element))) {
            for text in std::iter::once(element.text()).chain(cells(element).into_iter().flatten().flatten()) {
                all.extend(slips(&text).into_iter().map(|found| Slip { slide, element: element.id.clone(), text: text[found.range].to_owned(), better: found.better, is_repeat: found.is_repeat }));
            }
        }
        all
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::samples::{open, single};

    fn found(text: &str) -> Vec<(String, String)> {
        slips(text).into_iter().map(|slip| (text[slip.range].to_owned(), slip.better)).collect()
    }

    fn pair(one: &str, two: &str) -> (String, String) {
        (one.to_owned(), two.to_owned())
    }

    #[test]
    fn known_mistakes_are_found_whole_and_keep_their_capital() {
        assert_eq!(found("Sử lý hồ sơ, bổ xung và SỬ LÝ"), [pair("Sử lý", "Xử lý"), pair("bổ xung", "bổ sung"), pair("SỬ LÝ", "Xử lý")]);
        assert_eq!(found("We recieve teh list"), [pair("recieve", "receive"), pair("teh", "the")]);
        assert_eq!(found("tehran và stehen"), []);
    }

    #[test]
    fn repeated_words_count_when_they_cannot_be_meant() {
        assert_eq!(found("Send the  The report"), [pair("the  The", "the")]);
        assert_eq!(found("Ngành này của của công ty"), [pair("của của", "của")]);
        assert_eq!(found("Nhà nhà đều vui, xanh xanh"), []);
        assert_eq!(found("phase 2a a2"), []);
        assert_eq!(found("go, go"), []);
    }

    #[test]
    fn boxes_and_cells_are_read_in_order() {
        let document = open(&single(r#"{"id":"a","type":"text","x":1,"y":1,"width":5,"height":5,"text":"İ rất trân thành"},{"id":"b","type":"table","x":1,"y":1,"width":5,"height":5,"tableData":[["Nghành",null]]}"#));
        let all: Vec<_> = document.slips().into_iter().map(|slip| (slip.element.to_string(), slip.text, slip.better)).collect();
        assert_eq!(all, [("a".to_owned(), "trân thành".to_owned(), "chân thành".to_owned()), ("b".to_owned(), "Nghành".to_owned(), "Ngành".to_owned())]);
    }
}
