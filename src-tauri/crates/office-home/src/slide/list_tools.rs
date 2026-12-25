use super::sheet_data::{book_of, range_label, split_range, Grid};
use crate::app::App;
use crate::desk::{choice_field, text_field, Form};
use crate::desk::lists;
use crate::FormField;
use chrono::Local;
use office_core::{FileKind, FileMeta};
use office_sheet::Document;
use office_slide::{ElementId, MergeList, SheetLink};
use std::rc::Rc;

const FIRST_RANGE: &str = "A1:D5";
const LIST_LINES: i32 = 8;
const CLOCK: &str = "%H:%M";

#[derive(Clone)]
struct Target {
    slide: usize,
    id: ElementId,
    is_chart: bool,
    link: Option<SheetLink>,
}

impl App {
    pub(super) fn list_tool(&self, name: &str) -> bool {
        match name {
            "merge" => self.ask_merge(),
            "sheet-link" => self.ask_sheet_file(),
            _ => return false,
        }
        true
    }

    fn ask_merge(&self) {
        self.end_text();
        let Some(Ok((slide, tags))) = self.with_deck(|deck| deck.document.merge_tags(deck.view.slide()).map(|tags| (deck.view.slide(), tags))) else { return };
        if tags.is_empty() {
            return self.tell("Trang này chưa có thẻ nào. Gõ thẻ dạng {{ho_ten}} vào hộp chữ rồi thử lại.");
        }
        let shown: Vec<String> = tags.iter().map(|tag| format!("{{{{{tag}}}}}")).collect();
        self.ask_form(Form {
            title: "Trộn thư".into(),
            text: self.text.fill("Thẻ trên trang này: {0}", &[&shown.join(", ")]),
            agree: "Tạo trang chiếu",
            fields: vec![FormField { lines: LIST_LINES, ..text_field("Danh sách (dán từ Excel hoặc CSV, dòng đầu là tên thẻ)", &format!("{}\n", tags.join("\t"))) }],
            submit: Box::new(move |app, fields| {
                let rows = lists::bounded(lists::rows_of(&fields[0].value)).map_err(|error| app.text.t(error.text()))?;
                let list = MergeList::of(rows);
                if list.is_empty() {
                    return Err(app.text.t("Danh sách cần dòng tên thẻ và ít nhất một dòng dữ liệu."));
                }
                Ok(Box::new(move |app| app.merge_deck(slide, &list)))
            }),
        });
    }

    fn merge_deck(&self, slide: usize, list: &MergeList) {
        self.change_deck(|deck, _| deck.document.merge_slides(slide, list));
        self.tell(&self.text.fill("Đã thêm {0} trang chiếu vào cuối bài", &[&list.len().to_string()]));
    }

    fn sheet_target(&self) -> Option<Target> {
        self.with_deck(|deck| {
            let picked = deck.picked();
            let [element] = &picked[..] else { return None };
            let kind = element.fields.text("type")?;
            matches!(kind.as_str(), "chart" | "table").then(|| Target { slide: deck.view.slide(), id: element.id.clone(), is_chart: kind == "chart", link: SheetLink::of(element) })
        })?
    }

    fn ask_sheet_file(&self) {
        self.end_text();
        let Some(target) = self.sheet_target() else { return self.tell("Chọn một biểu đồ hoặc bảng trên trang chiếu trước.") };
        let Ok(files) = self.core.list_files(&self.core.active_scope()) else { return self.fail(crate::messages::ACTION_FAILED) };
        let mut files: Vec<FileMeta> = files.into_iter().filter(|file| file.kind == FileKind::Sheet && file.deleted_at.is_none()).collect();
        if files.is_empty() {
            return self.tell("Chưa có sổ tính nào được lưu.");
        }
        let is_linked = |file: &FileMeta| target.link.as_ref().is_some_and(|link| link.file == file.id);
        files.sort_by(|one, two| is_linked(two).cmp(&is_linked(one)).then(two.updated_at.total_cmp(&one.updated_at)));
        let names = files.iter().map(|file| file.name.as_str().into()).collect();
        self.ask_form(Form {
            title: "Dữ liệu từ 23 Sheets".into(),
            text: self.text.t(if target.is_chart { "Hàng đầu của vùng là tên chuỗi, cột đầu là nhãn, các ô còn lại là số." } else { "Bảng sẽ nhận đúng số hàng và số cột của vùng ô." }),
            agree: "Tiếp tục",
            fields: vec![choice_field("Sổ tính", names)],
            submit: Box::new(move |app, fields| {
                let file = usize::try_from(fields[0].picked).ok().and_then(|at| files.get(at)).cloned().ok_or_else(|| app.text.t("Hãy chọn một sổ tính 23 Sheets."))?;
                let target = target.clone();
                Ok(Box::new(move |app| app.read_sheet_file(target, file)))
            }),
        });
    }

    fn read_sheet_file(&self, target: Target, file: FileMeta) {
        let (scope, id, asked) = (self.core.active_scope(), file.id.clone(), self.desk.current.borrow().clone());
        self.in_background(
            move |core| core.load_content(&scope, &id).ok().flatten(),
            move |app, bytes| {
                if *app.desk.current.borrow() != asked {
                    return;
                }
                match book_of(bytes) {
                    Ok(book) => app.ask_sheet_range(target, file, book),
                    Err(reason) => app.fail(reason),
                }
            },
        );
    }

    fn ask_sheet_range(&self, target: Target, file: FileMeta, book: Document) {
        let range = target.link.as_ref().filter(|link| link.file == file.id).map_or(FIRST_RANGE, |link| &link.range);
        let (wanted, cells) = split_range(range);
        let names: Vec<String> = book.sheets().map(|sheet| sheet.name.to_string()).collect();
        let picked = names.iter().position(|name| Some(name) == wanted.as_ref()).unwrap_or_default();
        let sheets = FormField { picked: picked as i32, ..choice_field("Trang tính", names.iter().map(|name| name.as_str().into()).collect()) };
        let (fields, book) = (vec![sheets, text_field("Vùng ô", cells)], Rc::new(book));
        self.ask_form(Form {
            title: "Dữ liệu từ 23 Sheets".into(),
            text: file.name.clone(),
            agree: "Cập nhật số liệu",
            fields,
            submit: Box::new(move |app, fields| {
                let sheet = usize::try_from(fields[0].picked).ok().and_then(|at| book.sheets().nth(at)).ok_or_else(|| app.text.t("Hãy chọn một trang tính."))?;
                let area = Grid::area_of(&app.text, &fields[1].value, &sheet.name)?;
                let grid = Grid { text: &app.text, book: &book, sheet, area };
                let data = if target.is_chart { grid.chart()? } else { grid.table() };
                let link = SheetLink { file: file.id.clone(), name: file.name.clone(), range: range_label(&sheet.name, area), synced: Local::now().format(CLOCK).to_string() };
                let target = target.clone();
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.link_to_sheet(target.slide, &target.id, (&link, &data)))))
            }),
        });
    }
}
