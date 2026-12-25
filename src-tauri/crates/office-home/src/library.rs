use crate::text::Translator;
use chrono::{Datelike, Local, TimeZone};
use office_core::{FileKind, FileMeta};
use std::collections::HashMap;

pub const VIEW_HOME: i32 = 0;
const VIEW_ALL: i32 = 1;
const VIEW_STARRED: i32 = 2;
pub const VIEW_TRASH: i32 = 3;
const VIEW_FIRST_KIND: i32 = 10;
const VIEW_LAST_KIND: i32 = 13;
const KIND_HEADINGS: [&str; 4] = ["23 Docs", "23 Sheets", "23 Slides", "23 PDF"];

const MINUTE_MS: f64 = 60_000.0;
const HOUR_MS: f64 = 60.0 * MINUTE_MS;
const DAY_MS: f64 = 24.0 * HOUR_MS;
const WEEK_MS: f64 = 7.0 * DAY_MS;

pub fn kind_index(kind: FileKind) -> i32 {
    match kind {
        FileKind::Doc => 0,
        FileKind::Sheet => 1,
        FileKind::Slide => 2,
        FileKind::Pdf => 3,
        FileKind::Image => 4,
    }
}

pub fn updated_label(text: &Translator, updated_at: f64, now: f64) -> String {
    let age = now - updated_at;
    let count = |unit: f64| ((age / unit).floor() as i64).to_string();
    if age < MINUTE_MS {
        return text.t("Vừa xong");
    }
    if age < HOUR_MS {
        return text.fill("{0} phút trước", &[&count(MINUTE_MS)]);
    }
    if age < DAY_MS {
        return text.fill("{0} giờ trước", &[&count(HOUR_MS)]);
    }
    if age < WEEK_MS {
        return text.fill("{0} ngày trước", &[&count(DAY_MS)]);
    }
    Local.timestamp_millis_opt(updated_at as i64).single().map_or_else(String::new, |date| format!("{}/{}/{}", date.day(), date.month(), date.year()))
}

pub struct Listing<'a> {
    pub view: i32,
    pub kind_tab: i32,
    pub sort: i32,
    pub starred_only: bool,
    pub query: &'a str,
}

impl Listing<'_> {
    fn searching(&self) -> bool {
        !self.query.is_empty()
    }

    fn fixed_kind(&self) -> Option<i32> {
        (!self.searching() && (VIEW_FIRST_KIND..=VIEW_LAST_KIND).contains(&self.view)).then(|| self.view - VIEW_FIRST_KIND)
    }

    fn accepts(&self, file: &FileMeta) -> bool {
        if file.deleted_at.is_some() != (self.view == VIEW_TRASH && !self.searching()) {
            return false;
        }
        if self.view == VIEW_STARRED && !self.searching() && !file.starred {
            return false;
        }
        let kind = self.fixed_kind().or((self.kind_tab > 0).then(|| self.kind_tab - 1));
        kind.is_none_or(|kind| kind_index(file.kind) == kind) && (!self.starred_only || file.starred)
    }

    pub fn heading(&self, text: &Translator) -> String {
        if self.searching() {
            return text.t("Kết quả tìm kiếm");
        }
        if let Some(kind) = self.fixed_kind() {
            return KIND_HEADINGS[kind as usize].to_owned();
        }
        text.t(match self.view {
            VIEW_ALL => "Tất cả tệp",
            VIEW_STARRED => "Được gắn sao",
            VIEW_TRASH => "Thùng rác",
            _ => "Không gian làm việc",
        })
    }

    pub fn summary(&self, text: &Translator, count: usize) -> String {
        let count = count.to_string();
        if self.searching() {
            return text.fill("{0} tài liệu khớp với “{1}”", &[&count, self.query]);
        }
        match self.view {
            VIEW_HOME => text.t("Mọi tài liệu, trong một nơi."),
            VIEW_TRASH => text.t("Tài liệu trong thùng rác có thể khôi phục hoặc xoá vĩnh viễn."),
            _ => text.fill("{0} tài liệu", &[&count]),
        }
    }

    pub fn empty_hint(&self, text: &Translator) -> String {
        if self.searching() {
            return text.fill("Không có kết quả khớp với “{0}”.", &[self.query]);
        }
        text.t(if self.view == VIEW_TRASH { "Thùng rác đang trống." } else { "Bấm Tạo mới hoặc mở tệp từ máy để bắt đầu." })
    }
}

fn base_letter(letter: char) -> char {
    match letter {
        'à' | 'á' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ằ' | 'ắ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ầ' | 'ấ' | 'ẩ' | 'ẫ' | 'ậ' => 'a',
        'è' | 'é' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ề' | 'ế' | 'ể' | 'ễ' | 'ệ' => 'e',
        'ì' | 'í' | 'ỉ' | 'ĩ' | 'ị' => 'i',
        'ò' | 'ó' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ồ' | 'ố' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ờ' | 'ớ' | 'ở' | 'ỡ' | 'ợ' => 'o',
        'ù' | 'ú' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ừ' | 'ứ' | 'ử' | 'ữ' | 'ự' => 'u',
        'ỳ' | 'ý' | 'ỷ' | 'ỹ' | 'ỵ' => 'y',
        'đ' => 'd',
        other => other,
    }
}

fn is_combining_mark(letter: char) -> bool {
    ('\u{300}'..='\u{36f}').contains(&letter)
}

fn fold(text: &str) -> String {
    text.to_lowercase().chars().filter(|letter| !is_combining_mark(*letter)).map(base_letter).collect()
}

#[derive(Default)]
pub struct Library {
    files: Vec<FileMeta>,
    rows: HashMap<String, i32>,
}

impl Library {
    pub fn replace(&mut self, files: Vec<FileMeta>) {
        for file in &files {
            let next = self.rows.len() as i32;
            self.rows.entry(file.id.clone()).or_insert(next);
        }
        self.files = files;
    }

    pub fn row_of(&self, file: &FileMeta) -> i32 {
        self.rows.get(&file.id).copied().unwrap_or(-1)
    }

    pub fn at(&self, row: i32) -> Option<&FileMeta> {
        self.files.iter().find(|file| self.row_of(file) == row)
    }

    pub fn by_id(&self, id: &str) -> Option<&FileMeta> {
        self.files.iter().find(|file| file.id == id)
    }

    pub fn list(&self, listing: &Listing) -> Vec<&FileMeta> {
        let words: Vec<String> = fold(listing.query).split_whitespace().map(str::to_owned).collect();
        let matches = |file: &&FileMeta| {
            let text = fold(&format!("{}\n{}", file.name, file.preview));
            words.iter().all(|word| text.contains(word.as_str()))
        };
        let mut files: Vec<&FileMeta> = self.files.iter().filter(|file| listing.accepts(file)).filter(matches).collect();
        match listing.sort {
            1 => files.sort_by(|a, b| a.updated_at.total_cmp(&b.updated_at)),
            2 => files.sort_by_cached_key(|file| (fold(&file.name), file.name.to_lowercase())),
            _ => files.sort_by(|a, b| b.updated_at.total_cmp(&a.updated_at)),
        }
        files
    }

    pub fn trash_count(&self) -> i32 {
        self.files.iter().filter(|file| file.deleted_at.is_some()).count() as i32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sample::files;

    const NOW: f64 = 1_800_000_000_000.0;

    fn listing(view: i32, query: &str) -> Listing<'_> {
        Listing { view, kind_tab: 0, sort: 0, starred_only: false, query }
    }

    fn sample() -> Library {
        let mut library = Library::default();
        library.replace(files(NOW));
        library
    }

    #[test]
    fn search_ignores_vietnamese_marks_in_either_unicode_form() {
        let library = sample();
        for query in ["bang luong", "Bảng lương", "ba\u{309}ng lu\u{31b}o\u{31b}ng"] {
            let found = library.list(&listing(0, query));
            assert_eq!(found.iter().map(|file| file.name.as_str()).collect::<Vec<_>>(), ["Bảng lương tháng 12"], "{query}");
        }
    }

    #[test]
    fn rows_keep_their_number_when_the_list_changes() {
        let mut library = sample();
        let kept = library.files[5].clone();
        let row = library.row_of(&kept);
        library.replace(vec![kept.clone()]);
        assert_eq!(library.row_of(&kept), row);
        assert_eq!(library.at(row), Some(&kept));
        assert_eq!(library.at(row + 1), None);
    }

    #[test]
    fn kind_view_lists_one_kind() {
        assert!(sample().list(&listing(11, "")).iter().all(|file| file.kind == FileKind::Sheet));
    }

    #[test]
    fn ages_read_like_the_web_version() {
        let text = Translator::default();
        let label = |age: f64| updated_label(&text, NOW - age, NOW);
        assert_eq!(label(-HOUR_MS), "Vừa xong");
        assert_eq!(label(59.0 * MINUTE_MS), "59 phút trước");
        assert_eq!(label(HOUR_MS * 23.9), "23 giờ trước");
        assert_eq!(label(DAY_MS * 6.5), "6 ngày trước");
        assert!(label(WEEK_MS).ends_with("/2027"));
    }
}
