use super::checks::{file_content, TEXT_ENDINGS};
use super::Writing;
use crate::app::App;
use crate::desk::lists::{self, ListError, Rows, Workbook};
use crate::desk::Form;
use office_doc::{Clip, Part};

const SHEET_ENDINGS: [&str; 4] = ["xlsx", "xlsm", "csv", "tsv"];
const MOST_ROWS: usize = 300;
const MOST_COLUMNS: usize = 40;
const LONGEST_TITLE: usize = 50;
const LEVELS: [(&str, &str); 2] = [("Đề mục 1", "1"), ("Đề mục 1 và 2", "2")];
const NOT_LINES: &str = "Bôi chọn các dòng có dấu Tab hoặc dấu phẩy để chuyển thành bảng";
const UNREADABLE: &str = "Không đọc được tệp đã chọn. Hãy thử lại.";

struct Cells {
    sheet: String,
    rows: Rows,
}

fn cells_of(name: &str, bytes: &[u8]) -> Result<Cells, ListError> {
    let is_filled = |row: &Vec<String>| row.iter().any(|cell| !cell.trim().is_empty());
    let (sheet, rows) = if lists::is_workbook(bytes) {
        let book = Workbook::Excel(bytes);
        (book.sheets()?.into_iter().next().unwrap_or_default(), book.rows(0)?)
    } else {
        (name.to_owned(), lists::text_rows(name, bytes)?)
    };
    Ok(Cells { sheet, rows: rows.into_iter().filter(is_filled).collect() })
}

fn clip_of(name: &str, bytes: &[u8]) -> Result<Option<Clip>, String> {
    Ok(Writing::open(&file_content(name, bytes)?)?.map(|writing| writing.document.as_clip()))
}

impl App {
    pub(super) fn doc_file_act(&self, value: &str) {
        match value {
            "text-table" => self.put_text_table(),
            "attach" => self.pick_then("", &[], true, |app, files| files.into_iter().for_each(|(name, bytes)| app.attach_to_doc(&name, &bytes))),
            "sheet" => self.pick_then("Excel, CSV", &SHEET_ENDINGS, false, |app, files| files.into_iter().for_each(|(name, bytes)| app.put_cells(&name, &bytes))),
            "insert" | "merge" => {
                let merges = value == "merge";
                self.pick_then("Word, HTML, TXT", &TEXT_ENDINGS, false, move |app, files| files.into_iter().for_each(|(name, bytes)| app.put_doc_file(&name, &bytes, merges)));
            }
            _ => self.ask_parting(),
        }
    }

    fn put_text_table(&self) {
        let mut done = false;
        self.change_doc(|document| done = document.text_to_table());
        if !done {
            self.fail(NOT_LINES);
        }
    }

    pub(super) fn put_cells(&self, name: &str, bytes: &[u8]) {
        let Cells { sheet, mut rows } = match cells_of(name, bytes) {
            Ok(cells) if !cells.rows.is_empty() => cells,
            Ok(_) => return self.fail("Trang tính đầu tiên không có dữ liệu"),
            Err(error) => return self.fail(error.text()),
        };
        let (height, width) = (rows.len(), rows.iter().map(Vec::len).max().unwrap_or_default());
        rows.truncate(MOST_ROWS);
        rows.iter_mut().for_each(|row| row.truncate(MOST_COLUMNS));
        self.change_doc(|document| document.insert_cells(&rows, true));
        if height > MOST_ROWS || width > MOST_COLUMNS {
            let taken = [height.min(MOST_ROWS), height, width.min(MOST_COLUMNS), width].map(|count| count.to_string());
            return self.tell(&self.text.fill("Đã chèn trang tính “{0}”, lấy {1}/{2} hàng và {3}/{4} cột", &[&sheet, &taken[0], &taken[1], &taken[2], &taken[3]]));
        }
        self.tell(&self.text.fill("Đã chèn trang tính “{0}”", &[&sheet]));
    }

    pub(super) fn put_doc_file(&self, name: &str, bytes: &[u8], merges: bool) {
        let clip = match clip_of(name, bytes) {
            Ok(Some(clip)) => clip,
            Ok(None) => return self.fail("Tệp này có phần chỉ trình soạn thảo đầy đủ mới đọc được."),
            Err(error) => {
                eprintln!("doc file: {error}");
                return self.fail(UNREADABLE);
            }
        };
        self.change_doc(|document| if merges { document.append(&clip) } else { document.paste(&clip) });
        self.tell(&self.text.fill(if merges { "Đã ghép “{0}” vào cuối tài liệu" } else { "Đã chèn nội dung “{0}” tại con trỏ" }, &[name]));
    }

    fn ask_parting(&self) {
        self.ask_form(Form {
            title: "Tách tài liệu".into(),
            text: "Mỗi tiêu đề ở cấp đã chọn sẽ thành một tài liệu riêng trong Office 23.".into(),
            agree: "Tách",
            fields: vec![self.page_choice("Tách theo", &LEVELS, "1")],
            submit: Box::new(|app, fields| {
                let level = usize::from(fields[0].picked == 1) + 1;
                let parts = app.with_writing(|writing| writing.document.parts_by_heading(level)).and_then(Result::ok).unwrap_or_default();
                if parts.len() < 2 {
                    return Err(app.text.t("Không đủ tiêu đề để tách (cần ít nhất 2 phần)"));
                }
                Ok(Box::new(move |app| app.store_parts(parts)))
            }),
        });
    }

    fn part_name(&self, index: usize, title: &str) -> String {
        let title: String = match title {
            "" if index == 0 => self.text.t("Phần mở đầu"),
            "" => self.text.fill("Phần {0}", &[&(index + 1).to_string()]),
            _ => title.chars().take(LONGEST_TITLE).collect(),
        };
        format!("{} - {}. {}.docx", self.stem(), index + 1, title.trim())
    }

    fn store_parts(&self, parts: Vec<Part>) {
        let count = parts.len().to_string();
        let files = parts.into_iter().enumerate().map(|(index, part)| (self.part_name(index, &part.title), part.preview, part.bytes)).collect();
        self.store_new_docs(files, move |app| app.tell(&app.text.fill("Đã tách thành {0} tài liệu mới trong danh sách tệp", &[&count])));
    }
}

#[cfg(test)]
mod tests {
    use crate::doc::tests::{submit, words, write, writing};
    use crate::{Act, Shell};
    use office_core::Scope;
    use slint::platform::Key;
    use slint::{ComponentHandle, Model};

    #[test]
    fn typed_lines_and_a_csv_become_tables() {
        let (bench, _) = writing();
        bench.act(Act::DocFile, "text-table");
        assert!(bench.app.home.global::<Shell>().get_toasts().iter().last().unwrap().error);
        write(&bench, "Tên, Giá");
        crate::doc::tests::key(&bench, Key::Return, false, false);
        write(&bench, "Cát, 5");
        bench.act(Act::SelectAll, "");
        bench.act(Act::DocFile, "text-table");
        assert_eq!(bench.app.with_writing(|writing| writing.document.blocks()[0].children().len()), Some(2));
        bench.act(Act::Undo, "");
        assert_eq!(words(&bench), "Tên, Giá\nCát, 5");
        bench.app.put_cells("gia.csv", "A;B\n1;2\n;\n3;4".as_bytes());
        assert_eq!(bench.app.home.global::<Shell>().get_toasts().iter().last().unwrap().text, "Đã chèn trang tính “gia.csv”");
        bench.app.put_cells("trong.csv", b"");
        assert!(bench.app.home.global::<Shell>().get_toasts().iter().last().unwrap().error);
    }

    #[test]
    fn a_file_is_inserted_added_and_the_whole_is_parted() {
        let (bench, _) = writing();
        write(&bench, "đầu ");
        bench.app.put_doc_file("a.txt", "giữa".as_bytes(), false);
        bench.app.put_doc_file("b.html", "<body><h1>Một</h1><p>x</p><h1>Hai</h1><p>y</p></body>".as_bytes(), true);
        assert!(words(&bench).starts_with("đầu giữa"));
        let before = bench.core.list_files(&Scope::Drafts).unwrap().len();
        bench.act(Act::DocFile, "split");
        submit(&bench, &[]);
        let files = bench.core.list_files(&Scope::Drafts).unwrap();
        assert_eq!(files.len(), before + 3);
        assert!(files.iter().any(|file| file.name.ends_with("- 2. Một.docx")));
    }
}
