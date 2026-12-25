use crate::app::App;
use office_sheet::Area;

const BYTE_ORDER_MARK: &str = "\u{feff}";

fn csv_field(text: &str) -> String {
    if text.contains([',', '"', '\n', '\r']) { format!("\"{}\"", text.replace('"', "\"\"")) } else { text.to_owned() }
}

impl App {
    fn csv(&self) -> Option<String> {
        self.with_book(|book| {
            let sheet = book.document.sheet(&book.view.sheet).ok()?;
            let used = sheet.used().unwrap_or(Area::cell(0, 0));
            let line = |row: u32| (0..=used.right).map(|column| csv_field(&book.document.shown_at(&sheet.id, row, column).text)).collect::<Vec<_>>().join(",");
            let text = (0..=used.bottom).map(line).collect::<Vec<_>>().join("\r\n");
            Some(format!("{BYTE_ORDER_MARK}{text}\r\n"))
        })?
    }

    pub(super) fn export_csv(&self) {
        self.commit_entry();
        let Some(text) = self.csv() else { return };
        self.save_as(&format!("{}.csv", self.stem()), text.into_bytes(), "Đã xuất tệp {0}");
    }
}
