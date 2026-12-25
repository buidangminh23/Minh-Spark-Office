mod address;
mod check;
mod condition;
mod finish;
mod mail;
mod names;
mod recipients;
mod render;
#[cfg(test)]
mod tests;

pub use address::{address_lines, greeting_line, Address, Greeting, NAME_STYLES};
pub use check::Trouble;
pub use condition::{Comparison, Condition};
pub use finish::MergedCopy;
pub use mail::{filled, mail_link};
pub use names::{fold, FieldMap, StdField, STD_FIELDS};
pub use recipients::Recipients;
pub(crate) use render::is_merge;
pub use render::Answers;

use serde_json::Value as Json;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum MergeKind {
    #[default]
    Letters,
    Emails,
    Envelopes,
    Labels,
    Directory,
}

pub const MERGE_KINDS: [(MergeKind, &str, &str); 5] = [
    (MergeKind::Letters, "letters", "Thư"),
    (MergeKind::Emails, "emails", "Thư điện tử"),
    (MergeKind::Envelopes, "envelopes", "Phong bì"),
    (MergeKind::Labels, "labels", "Nhãn"),
    (MergeKind::Directory, "directory", "Danh bạ"),
];

impl MergeKind {
    pub fn parse(id: &str) -> Self {
        MERGE_KINDS.iter().find(|kind| kind.1 == id).map_or(Self::Letters, |kind| kind.0)
    }

    pub fn label(self) -> &'static str {
        MERGE_KINDS.iter().find(|kind| kind.0 == self).map_or("", |kind| kind.2)
    }
}

fn word(options: &Json, key: &str, usual: &str) -> String {
    options[key].as_str().unwrap_or(usual).to_owned()
}
