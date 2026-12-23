use serde::Deserialize;

#[derive(Clone, Copy, Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Doc,
    Sheet,
    Slide,
    Pdf,
    Image,
}

impl Kind {
    pub fn index(self) -> i32 {
        self as i32
    }
}

#[derive(Deserialize)]
struct SampleFile {
    name: String,
    kind: Kind,
    hours: f64,
    starred: bool,
    trashed: bool,
}

pub struct StoredFile {
    pub id: i32,
    pub name: String,
    pub kind: Kind,
    pub starred: bool,
    pub trashed: bool,
    age_minutes: u32,
}

impl StoredFile {
    pub fn updated_label(&self) -> String {
        match self.age_minutes {
            0 => "Vừa xong".into(),
            minutes @ 1..60 => format!("{minutes} phút trước"),
            minutes @ 60..1440 => format!("{} giờ trước", minutes / 60),
            minutes @ 1440..10080 => format!("{} ngày trước", minutes / 1440),
            minutes => {
                let local_minutes = unix_minutes() + VIETNAM_OFFSET_MINUTES - i64::from(minutes);
                let (year, month, day) = civil_date(local_minutes.div_euclid(1440));
                format!("{day}/{month}/{year}")
            }
        }
    }
}

const VIETNAM_OFFSET_MINUTES: i64 = 7 * 60;

fn unix_minutes() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| (elapsed.as_secs() / 60) as i64)
}

fn civil_date(days_since_epoch: i64) -> (i64, i64, i64) {
    let shifted = days_since_epoch + 719_468;
    let era = shifted.div_euclid(146_097);
    let day_of_era = shifted.rem_euclid(146_097);
    let year_of_era = (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted_month = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * shifted_month + 2) / 5 + 1;
    let month = if shifted_month < 10 { shifted_month + 3 } else { shifted_month - 9 };
    (era * 400 + year_of_era + i64::from(month <= 2), month, day)
}

const VIEW_HOME: i32 = 0;
const VIEW_STARRED: i32 = 2;
const VIEW_TRASH: i32 = 3;
const VIEW_FIRST_KIND: i32 = 10;
const VIEW_LAST_KIND: i32 = 13;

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

    fn accepts(&self, file: &StoredFile) -> bool {
        if file.trashed != (self.view == VIEW_TRASH && !self.searching()) {
            return false;
        }
        if self.view == VIEW_STARRED && !self.searching() && !file.starred {
            return false;
        }
        let kind = self.fixed_kind().or((self.kind_tab > 0).then(|| self.kind_tab - 1));
        kind.is_none_or(|kind| file.kind.index() == kind) && (!self.starred_only || file.starred)
    }

    pub fn heading(&self) -> &'static str {
        if self.searching() {
            return "Kết quả tìm kiếm";
        }
        match self.view {
            VIEW_HOME => "Không gian làm việc",
            1 => "Tất cả tệp",
            VIEW_STARRED => "Được gắn sao",
            VIEW_TRASH => "Thùng rác",
            10 => "23 Docs",
            11 => "23 Sheets",
            12 => "23 Slides",
            13 => "23 PDF",
            20 => "Chuyển định dạng",
            21 => "Gộp và tách tệp",
            22 => "Ôn thi MOS",
            23 => "Nhóm",
            _ => "Cài đặt",
        }
    }

    pub fn summary(&self, count: usize) -> String {
        if self.searching() {
            return format!("{count} tài liệu khớp với “{}”", self.query);
        }
        match self.view {
            VIEW_HOME => "Mọi tài liệu, trong một nơi.".into(),
            VIEW_TRASH => "Tài liệu trong thùng rác có thể khôi phục hoặc xoá vĩnh viễn.".into(),
            20.. => "Màn này chưa có trong bản mẫu.".into(),
            _ => format!("{count} tài liệu"),
        }
    }
}

fn fold(text: &str) -> String {
    text.to_lowercase()
        .chars()
        .map(|letter| match letter {
            'à' | 'á' | 'ả' | 'ã' | 'ạ' | 'ă' | 'ằ' | 'ắ' | 'ẳ' | 'ẵ' | 'ặ' | 'â' | 'ầ' | 'ấ' | 'ẩ' | 'ẫ' | 'ậ' => 'a',
            'è' | 'é' | 'ẻ' | 'ẽ' | 'ẹ' | 'ê' | 'ề' | 'ế' | 'ể' | 'ễ' | 'ệ' => 'e',
            'ì' | 'í' | 'ỉ' | 'ĩ' | 'ị' => 'i',
            'ò' | 'ó' | 'ỏ' | 'õ' | 'ọ' | 'ô' | 'ồ' | 'ố' | 'ổ' | 'ỗ' | 'ộ' | 'ơ' | 'ờ' | 'ớ' | 'ở' | 'ỡ' | 'ợ' => 'o',
            'ù' | 'ú' | 'ủ' | 'ũ' | 'ụ' | 'ư' | 'ừ' | 'ứ' | 'ử' | 'ữ' | 'ự' => 'u',
            'ỳ' | 'ý' | 'ỷ' | 'ỹ' | 'ỵ' => 'y',
            'đ' => 'd',
            other => other,
        })
        .collect()
}

pub struct Library {
    files: Vec<StoredFile>,
}

impl Library {
    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        let samples: Vec<SampleFile> = serde_json::from_str(json)?;
        let files = samples
            .into_iter()
            .zip(0..)
            .map(|(sample, id)| StoredFile {
                id,
                name: sample.name,
                kind: sample.kind,
                starred: sample.starred,
                trashed: sample.trashed,
                age_minutes: (sample.hours * 60.0) as u32 + 10,
            })
            .collect();
        Ok(Self { files })
    }

    pub fn list(&self, listing: &Listing) -> Vec<&StoredFile> {
        let words: Vec<String> = fold(listing.query).split_whitespace().map(str::to_owned).collect();
        let mut files: Vec<&StoredFile> = self
            .files
            .iter()
            .filter(|file| listing.accepts(file))
            .filter(|file| {
                let name = fold(&file.name);
                words.iter().all(|word| name.contains(word.as_str()))
            })
            .collect();
        match listing.sort {
            1 => files.sort_by_key(|file| std::cmp::Reverse(file.age_minutes)),
            2 => files.sort_by_cached_key(|file| fold(&file.name)),
            _ => files.sort_by_key(|file| file.age_minutes),
        }
        files
    }

    pub fn trash_count(&self) -> i32 {
        self.files.iter().filter(|file| file.trashed).count() as i32
    }

    fn change(&mut self, id: i32, apply: impl FnOnce(&mut StoredFile)) {
        if let Some(file) = self.files.iter_mut().find(|file| file.id == id) {
            apply(file);
        }
    }

    pub fn toggle_star(&mut self, id: i32) {
        self.change(id, |file| file.starred = !file.starred);
    }

    pub fn trash(&mut self, id: i32) {
        self.change(id, |file| file.trashed = true);
    }

    pub fn restore(&mut self, id: i32) {
        self.change(id, |file| file.trashed = false);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn listing(view: i32, query: &str) -> Listing<'_> {
        Listing { view, kind_tab: 0, sort: 0, starred_only: false, query }
    }

    fn sample() -> Library {
        Library::from_json(include_str!("sample.json")).unwrap()
    }

    #[test]
    fn search_ignores_vietnamese_marks() {
        let library = sample();
        let found = library.list(&listing(0, "bang luong"));
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].name, "Bảng lương tháng 12");
    }

    #[test]
    fn trashed_files_only_show_in_the_trash_until_restored() {
        let mut library = sample();
        let before = library.list(&listing(1, "")).len();
        library.trash(0);
        assert_eq!(library.list(&listing(1, "")).len(), before - 1);
        assert!(library.list(&listing(VIEW_TRASH, "")).iter().any(|file| file.id == 0));
        library.restore(0);
        assert_eq!(library.list(&listing(1, "")).len(), before);
    }

    #[test]
    fn civil_date_handles_leap_days_and_year_ends() {
        assert_eq!(civil_date(0), (1970, 1, 1));
        assert_eq!(civil_date(19_782), (2024, 2, 29));
        assert_eq!(civil_date(20_818), (2026, 12, 31));
    }

    #[test]
    fn kind_view_lists_one_kind() {
        let library = sample();
        assert!(library.list(&listing(11, "")).iter().all(|file| file.kind == Kind::Sheet));
    }
}
