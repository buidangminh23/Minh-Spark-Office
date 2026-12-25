const LETTERS: [&str; 12] = ["aàảãáạ", "ăằẳẵắặ", "âầẩẫấậ", "eèẻẽéẹ", "êềểễếệ", "iìỉĩíị", "oòỏõóọ", "ôồổỗốộ", "ơờởỡớợ", "uùủũúụ", "ưừửữứự", "yỳỷỹýỵ"];
const PLAIN: [(char, u32); 12] = [('a', 0), ('a', 1), ('a', 2), ('e', 0), ('e', 1), ('i', 0), ('o', 0), ('o', 1), ('o', 2), ('u', 0), ('u', 1), ('y', 0)];
const STEP: u32 = 4;

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct SortKey {
    letters: Vec<u32>,
    tones: Vec<usize>,
    capitals: Vec<bool>,
}

fn weight(letter: char) -> (u32, usize) {
    if letter == 'đ' {
        return (u32::from('d') * STEP + 1, 0);
    }
    for (group, (base, extra)) in LETTERS.iter().zip(PLAIN) {
        if let Some(tone) = group.chars().position(|own| own == letter) {
            return (u32::from(base) * STEP + extra, tone);
        }
    }
    (u32::from(letter) * STEP, 0)
}

impl SortKey {
    pub fn of(text: &str) -> Self {
        let (letters, tones) = text.to_lowercase().chars().map(weight).unzip();
        Self { letters, tones, capitals: text.chars().map(char::is_uppercase).collect() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_sort_in_vietnamese_order() {
        let mut words = vec!["đất", "dầm", "ơn", "ông", "oan", "an", "ân", "ăn", "ạ", "à", "a", "Bê tông", "bê tông", "zinc"];
        words.sort_by_key(|word| SortKey::of(word));
        assert_eq!(words, ["a", "à", "ạ", "an", "ăn", "ân", "bê tông", "Bê tông", "dầm", "đất", "oan", "ông", "ơn", "zinc"]);
    }
}
