use crate::fields::Fields;
use crate::inline::Picture;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde_json::{json, Map, Value as Json};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtomKind {
    DocField,
    File,
    Sign,
    Equation,
    Chip,
    Citation,
    Bookmark,
    CrossRef,
    IndexEntry,
    AuthorityEntry,
    Note,
    MergeField,
    MergeBlock,
}

const NAMES: [(AtomKind, &str); 13] = [
    (AtomKind::DocField, "docField"),
    (AtomKind::File, "fileObject"),
    (AtomKind::Sign, "esignField"),
    (AtomKind::Equation, "equation"),
    (AtomKind::Chip, "smartChip"),
    (AtomKind::Citation, "citation"),
    (AtomKind::Bookmark, "bookmark"),
    (AtomKind::CrossRef, "crossRef"),
    (AtomKind::IndexEntry, "indexEntry"),
    (AtomKind::AuthorityEntry, "authorityEntry"),
    (AtomKind::Note, "footnote"),
    (AtomKind::MergeField, "mergeField"),
    (AtomKind::MergeBlock, "mergeBlock"),
];

const SIGN_LABELS: [(&str, &str); 5] = [("signature", "Chữ ký"), ("initials", "Chữ ký tắt"), ("name", "Họ và tên"), ("date", "Ngày ký"), ("text", "Nội dung khác")];
const MERGE_LABELS: [(&str, &str); 9] = [
    ("address", "Khối địa chỉ"),
    ("greeting", "Dòng chào"),
    ("if", "Nếu…Thì…Không thì"),
    ("recnum", "Số bản ghi"),
    ("seqnum", "Số thứ tự trộn"),
    ("skipif", "Bỏ qua bản ghi nếu"),
    ("nextif", "Bản ghi tiếp nếu"),
    ("next", "Bản ghi tiếp"),
    ("fillin", "Điền khi trộn"),
];
const COMPARISONS: [(&str, &str); 9] = [
    ("eq", "bằng"),
    ("ne", "khác"),
    ("lt", "nhỏ hơn"),
    ("gt", "lớn hơn"),
    ("le", "nhỏ hơn hoặc bằng"),
    ("ge", "lớn hơn hoặc bằng"),
    ("contains", "có chứa"),
    ("empty", "để trống"),
    ("filled", "có dữ liệu"),
];

impl AtomKind {
    pub fn parse(name: &str) -> Option<Self> {
        NAMES.iter().find(|entry| entry.1 == name).map(|entry| entry.0)
    }

    pub fn name(self) -> &'static str {
        NAMES.iter().find(|entry| entry.0 == self).map_or("", |entry| entry.1)
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Atom {
    pub kind: AtomKind,
    pub attrs: Fields,
    pub picture: Option<Arc<Picture>>,
}

fn named<'a>(names: &[(&str, &'a str)], id: &str) -> Option<&'a str> {
    names.iter().find(|entry| entry.0 == id).map(|entry| entry.1)
}

impl Atom {
    pub fn new(kind: AtomKind, attrs: Fields) -> Self {
        let source = attrs.text("image").filter(|source| kind == AtomKind::Sign && !source.is_empty());
        let picture = source.map(|source| Arc::new(Picture { attrs: Fields::from([("src", Json::from(source))]) }));
        Self { kind, attrs, picture }
    }

    pub fn fields(attrs: &Json) -> Fields {
        let mut fields = Fields::default();
        for (key, value) in attrs.as_object().unwrap_or(&Map::new()) {
            fields.set(key, value);
        }
        fields
    }

    pub fn of(kind: AtomKind, attrs: &Json) -> Self {
        Self::new(kind, Self::fields(attrs))
    }

    pub fn with(&self, attrs: &Json) -> Self {
        let mut fields = self.attrs.clone();
        for (key, value) in attrs.as_object().unwrap_or(&Map::new()) {
            fields.set(key, value);
        }
        Self::new(self.kind, fields)
    }

    pub fn word(&self, key: &str) -> String {
        self.attrs.json(key).map_or_else(String::new, |value| value.as_str().map_or_else(|| if value.is_null() { String::new() } else { value.to_string() }, str::to_owned))
    }

    pub fn is_end_note(&self) -> bool {
        self.kind == AtomKind::Note && self.word("kind") == "end"
    }

    fn sign_label(&self) -> String {
        let kind = named(&SIGN_LABELS, self.attrs.text("kind").as_deref().unwrap_or("signature")).unwrap_or("Trường ký");
        let signer = self.word("signer");
        if signer.is_empty() { kind.to_owned() } else { format!("{kind}: {signer}") }
    }

    pub(crate) fn merge_name(&self) -> &'static str {
        named(&MERGE_LABELS, &self.word("kind")).unwrap_or_default()
    }

    fn merge_label(&self) -> String {
        let kind = self.attrs.text("kind").unwrap_or_else(|| "next".to_owned());
        let options: Json = serde_json::from_str(&self.word("options")).unwrap_or_else(|_| json!({}));
        let option = |key: &str| options[key].as_str().unwrap_or_default().to_owned();
        let label = named(&MERGE_LABELS, &kind).unwrap_or_default();
        match kind.as_str() {
            "if" | "skipif" | "nextif" => {
                let id = options["op"].as_str().unwrap_or("eq");
                let tail = if matches!(id, "empty" | "filled") { String::new() } else { format!(" “{}”", option("value")) };
                format!("{label}: {} {}{tail}", option("field"), named(&COMPARISONS, id).unwrap_or_default())
            }
            "fillin" => format!("{label}: {}", option("prompt")),
            _ => label.to_owned(),
        }
    }

    pub fn label(&self) -> String {
        match self.kind {
            AtomKind::Chip => self.word("value"),
            AtomKind::File => self.word("name"),
            AtomKind::Sign => Some(self.word("value")).filter(|value| !value.is_empty()).unwrap_or_else(|| self.sign_label()),
            AtomKind::MergeField => format!("«{}»", self.word("name")),
            AtomKind::MergeBlock => format!("«{}»", self.merge_label()),
            AtomKind::Equation => self.word("latex"),
            _ => String::new(),
        }
    }

    pub fn file(&self) -> Option<Vec<u8>> {
        let source = self.word("data");
        let (head, data) = source.strip_prefix("data:")?.split_once(',')?;
        STANDARD.decode(data).ok().filter(|_| head.ends_with(";base64"))
    }

    pub fn is_signed(&self) -> bool {
        self.picture.is_some() || !self.word("value").is_empty()
    }
}
