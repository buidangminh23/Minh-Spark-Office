use unicode_normalization::UnicodeNormalization;

const COUNT: usize = 13;
const LEAST_LOOSE: usize = 3;
const ACCENTED: [(&str, &str); 6] = [("quan", "quận"), ("huyen", "huyện"), ("tinh", "tỉnh"), ("duong", "đường"), ("phuong", "phường"), ("nuoc", "nước")];
const NOT_A_NAME: [&str; 7] = ["company", "product", "file", "user", "cong ty", "don vi", "to chuc"];
const NOT_A_TITLE: [&str; 2] = ["job", "chuc"];

pub type FieldMap = [Option<usize>; COUNT];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StdField {
    Title,
    LastName,
    FirstName,
    FullName,
    Company,
    Address1,
    Address2,
    District,
    Province,
    Postal,
    Country,
    Email,
    Phone,
}

pub const STD_FIELDS: [(StdField, &str); COUNT] = [
    (StdField::Title, "Danh xưng"),
    (StdField::LastName, "Họ"),
    (StdField::FirstName, "Tên"),
    (StdField::FullName, "Họ và tên"),
    (StdField::Company, "Công ty"),
    (StdField::Address1, "Địa chỉ"),
    (StdField::Address2, "Địa chỉ dòng 2"),
    (StdField::District, "Quận/Huyện"),
    (StdField::Province, "Tỉnh/Thành phố"),
    (StdField::Postal, "Mã bưu chính"),
    (StdField::Country, "Quốc gia"),
    (StdField::Email, "Email"),
    (StdField::Phone, "Điện thoại"),
];
const LOOSE_ORDER: [StdField; COUNT] = [
    StdField::Email,
    StdField::Phone,
    StdField::Postal,
    StdField::Address2,
    StdField::Address1,
    StdField::Company,
    StdField::Country,
    StdField::Province,
    StdField::District,
    StdField::Title,
    StdField::LastName,
    StdField::FirstName,
    StdField::FullName,
];

impl StdField {
    fn hints(self) -> &'static [&'static str] {
        match self {
            Self::Title => &["danh xung", "xung ho", "title", "salutation", "gioi tinh"],
            Self::LastName => &["ho", "ho dem", "last name", "lastname", "surname", "family"],
            Self::FirstName => &["ten", "first name", "firstname", "given"],
            Self::FullName => &["ho va ten", "ho ten", "full name", "fullname", "name", "nguoi nhan", "khach hang"],
            Self::Company => &["cong ty", "don vi", "co quan", "company", "organization", "to chuc"],
            Self::Address1 => &["dia chi", "address", "address 1", "address line 1", "dia chi 1", "so nha", "duong"],
            Self::Address2 => &["dia chi 2", "address 2", "address line 2", "phuong", "xa", "phuong xa"],
            Self::District => &["quan", "huyen", "quan huyen", "district", "city"],
            Self::Province => &["tinh", "thanh pho", "tinh thanh", "province", "state"],
            Self::Postal => &["ma buu chinh", "zip", "postal", "postcode"],
            Self::Country => &["quoc gia", "nuoc", "country"],
            Self::Email => &["email", "e mail", "thu dien tu", "mail", "gmail", "email address", "dia chi email"],
            Self::Phone => &["dien thoai", "sdt", "so dien thoai", "phone", "mobile"],
        }
    }

    fn exceptions(self) -> &'static [&'static str] {
        match self {
            Self::FullName => &NOT_A_NAME,
            Self::Title => &NOT_A_TITLE,
            _ => &[],
        }
    }
}

fn tight(text: impl Iterator<Item = char>) -> String {
    let text: String = text.collect();
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn fold(text: &str) -> String {
    let plain = text.nfd().filter(|letter| !('\u{300}'..='\u{36f}').contains(letter)).flat_map(char::to_lowercase);
    tight(plain.map(|letter| match letter {
        'đ' => 'd',
        '_' | '-' | '.' => ' ',
        letter => letter,
    }))
}

pub fn header_words(text: &str) -> String {
    tight(text.nfc().flat_map(char::to_lowercase).map(|letter| if letter.is_alphanumeric() { letter } else { ' ' }))
}

fn holds(text: &str, words: &str) -> bool {
    format!(" {text} ").contains(&format!(" {words} "))
}

fn mentions(header: &str, hint: &str) -> bool {
    let (own, plain) = (header_words(header), fold(&header_words(header)));
    let accented = ACCENTED.iter().find(|entry| entry.0 == hint);
    holds(&plain, hint) && accented.is_none_or(|entry| own == plain || holds(&own, entry.1))
}

pub fn guess(headers: &[String]) -> FieldMap {
    let mut map = FieldMap::default();
    let first = |map: &FieldMap, fits: &dyn Fn(&str) -> bool| headers.iter().enumerate().find(|(at, header)| !map.contains(&Some(*at)) && fits(header)).map(|entry| entry.0);
    for (field, _) in STD_FIELDS {
        map[field as usize] = first(&map, &|header| field.hints().contains(&fold(&header_words(header)).as_str()));
    }
    for field in LOOSE_ORDER {
        if map[field as usize].is_some() {
            continue;
        }
        let fits = |header: &str| {
            let plain = fold(&header_words(header));
            let refused = field.exceptions().iter().any(|word| holds(&plain, word));
            !refused && field.hints().iter().any(|hint| hint.len() > LEAST_LOOSE && mentions(header, hint))
        };
        map[field as usize] = first(&map, &fits);
    }
    map
}
