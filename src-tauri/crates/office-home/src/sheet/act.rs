use super::cells::within_used;
use super::entry::Mode;
use super::keys::Press;
use super::save::Goal;
use super::Book;
use crate::app::App;
use crate::{Act, Dialog, Sheets};
use office_sheet::{Area, Axis, Document, Focus, Paste, SheetError, SheetId};
use slint::ComponentHandle;
use std::rc::Rc;

const ZOOM_STEP: f32 = 0.1;
const LAST_SHEET: &str = "Bảng tính phải còn ít nhất một trang tính đang hiện.";

impl Book {
    fn shown_sheet(&self, wanted: &SheetId) -> Option<SheetId> {
        let shown = |id: &SheetId| self.document.sheet(id).is_ok_and(|sheet| !sheet.hidden).then(|| id.clone());
        shown(wanted).or_else(|| shown(&self.view.sheet)).or_else(|| self.document.sheets().find(|sheet| !sheet.hidden).map(|sheet| sheet.id.clone()))
    }

    fn land(&mut self, focus: &Focus) -> Result<(), SheetError> {
        let Some(sheet) = self.shown_sheet(&focus.sheet) else { return Err(SheetError::NoSheet) };
        if sheet == self.view.sheet {
            self.view.refresh(&self.document)?;
        } else {
            self.view.show(&self.document, sheet.clone())?;
        }
        if sheet == focus.sheet {
            self.view.pick_area(&self.document, focus.area);
            self.view.reveal(focus.area.top, focus.area.left);
        }
        Ok(())
    }

    pub(super) fn swap(&mut self, document: Document) -> Result<(), SheetError> {
        let focus = Focus { sheet: self.view.sheet.clone(), area: self.view.picked.area };
        self.document = document;
        self.view.outlined = None;
        self.land(&focus)
    }
}

impl App {
    pub(super) fn act(&self, act: Act, value: &str) {
        if self.shell().get_dialog() == Dialog::Opening {
            return;
        }
        let points = matches!(act, Act::PickSheet) && self.can_point(self.sheets().get_entry().len());
        if !points && (act != Act::Total || !self.is_typing()) {
            self.commit_entry();
        }
        let done = self.file_act(act, value) || self.clipboard_act(act) || self.font_act(act, value) || self.layout_act(act, value) || self.cell_act(act, value) || self.sheet_act(act, value) || self.view_act(act, value);
        debug_assert!(done || act == Act::None, "no handler for {act:?}");
    }

    fn file_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::Full => self.offer_web(value),
            Act::Blank => self.request(vec![super::NEW_REQUEST.to_owned()]),
            Act::Home => self.show_home(),
            Act::PickTab => self.pick_document(value),
            Act::Close => {
                let id = if value.is_empty() { self.desk.current.borrow().clone() } else { value.to_owned() };
                self.reach(Goal::Drop(id));
            }
            Act::Save => self.save_now(),
            Act::Undo => self.step_back(Document::undo),
            Act::Redo => self.step_back(Document::redo),
            Act::AutoSave => self.toggle_auto_save(),
            Act::ExportCsv => self.export_csv(),
            _ => return false,
        }
        true
    }

    fn step_back(&self, step: impl FnOnce(&mut Document) -> Result<Option<Focus>, SheetError>) {
        let outcome = self.with_book(|book| step(&mut book.document)?.map_or(Ok(()), |focus| book.land(&focus)));
        if let Some(outcome) = outcome {
            self.settle(outcome);
        }
    }

    fn clipboard_act(&self, act: Act) -> bool {
        match act {
            Act::Copy => self.copy(false),
            Act::Cut => self.copy(true),
            Act::Paste => self.paste(Paste::All),
            Act::PasteValues => self.paste(Paste::Values),
            Act::PasteFormats => self.paste(Paste::Formats),
            Act::Painter => {
                let brush = if self.desk.brush.take().is_some() { None } else { self.with_book(|book| book.document.copy(&book.view.sheet, book.view.picked.area, false).ok()).flatten() };
                self.desk.brush.replace(brush);
                self.show_place();
            }
            _ => return false,
        }
        true
    }

    fn copy(&self, cut: bool) {
        let clip = self.with_book(|book| {
            let clip = book.document.copy(&book.view.sheet, book.view.picked.area, cut)?;
            book.view.outlined = Some((clip.sheet.clone(), clip.area));
            Ok::<_, SheetError>((book.meta.id.clone(), clip))
        });
        let Some(Ok((id, clip))) = clip else { return self.fail(super::EDIT_FAILED) };
        if !self.desk.board.borrow_mut().put(&clip.text, self.threaded) {
            self.fail("Chưa chép được vào bộ nhớ tạm của máy. Hãy thử lại.");
        }
        self.desk.clip.replace(Some((id, clip)));
        self.show_place();
    }

    fn paste(&self, mode: Paste) {
        let text = self.desk.board.borrow_mut().take(self.threaded);
        let own = self.desk.clip.borrow_mut().take_if(|(id, clip)| *id == *self.desk.current.borrow() && text.as_ref().is_none_or(|text| *text == clip.text.replace("\r\n", "\n")));
        let pasted = match (own, text) {
            (Some((id, clip)), _) => {
                let pasted = self.edit(|document, sheet, picked| document.paste(&clip, sheet, picked.area, mode));
                if clip.cut {
                    self.with_book(|book| book.view.outlined = None);
                } else {
                    self.desk.clip.replace(Some((id, clip)));
                }
                pasted
            }
            (None, Some(_)) if mode == Paste::Formats => return self.fail("Hãy sao chép một vùng ô trong bảng tính này trước khi dán định dạng."),
            (None, Some(text)) => self.edit(|document, sheet, picked| document.paste_text(sheet, picked.area.top, picked.area.left, &text)),
            (None, None) => return self.fail("Bộ nhớ tạm chưa có nội dung để dán."),
        };
        if let Some(area) = pasted {
            self.with_book(|book| book.view.pick_area(&book.document, area));
            self.show_place();
        }
    }

    fn cell_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::RowsAbove => self.insert_lines(Axis::Rows, false),
            Act::RowsBelow => self.insert_lines(Axis::Rows, true),
            Act::ColumnsLeft => self.insert_lines(Axis::Columns, false),
            Act::ColumnsRight => self.insert_lines(Axis::Columns, true),
            Act::DeleteRows => self.delete_lines(Axis::Rows),
            Act::DeleteColumns => self.delete_lines(Axis::Columns),
            Act::RowHeight => self.ask_size(Axis::Rows),
            Act::ColumnWidth => self.ask_size(Axis::Columns),
            Act::AutoFit => {
                let area = self.with_book(|book| book.view.picked.area).unwrap_or(Area::cell(0, 0));
                self.fit(Axis::Columns, area.left..=area.right);
            }
            Act::HideRows => self.hide_lines(Axis::Rows, true),
            Act::ShowRows => self.hide_lines(Axis::Rows, false),
            Act::HideColumns => self.hide_lines(Axis::Columns, true),
            Act::ShowColumns => self.hide_lines(Axis::Columns, false),
            Act::Total => self.total_or_name(value),
            Act::FillDown => self.fill_toward(Axis::Rows, false),
            Act::FillRight => self.fill_toward(Axis::Columns, false),
            Act::Series => self.fill_toward(Axis::Rows, true),
            Act::SortUp => self.sort(false),
            Act::SortDown => self.sort(true),
            Act::ClearAll => self.wipe(true, true),
            Act::ClearContent => self.wipe(true, false),
            Act::ClearFormats => self.wipe(false, true),
            _ => return false,
        }
        true
    }

    fn total_or_name(&self, function: &str) {
        if !self.is_typing() {
            return self.total(function);
        }
        let entry = self.sheets().get_entry();
        self.insert_in_entry(&if entry.is_empty() { format!("={function}(") } else { format!("{function}(") }, entry.len());
    }

    fn wipe(&self, content: bool, formats: bool) {
        self.edit(|document, sheet, picked| {
            let area = within_used(document, sheet, picked.area)?;
            document.as_one(|document| {
                if content {
                    document.clear(sheet, area)?;
                }
                if formats {
                    document.restyle(sheet, area, |_, _, style| style.clear())?;
                }
                Ok(())
            })
        });
    }

    fn sheet_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::PickSheet => self.pick_sheet(value),
            Act::AddSheet => self.change_sheets(|document, sheet| document.add_sheet(sheet).map(Some)),
            Act::DuplicateSheet => self.change_sheets(|document, sheet| document.duplicate_sheet(sheet).map(Some)),
            Act::DeleteSheet => self.change_sheets(Document::delete_sheet),
            Act::HideSheet => self.change_sheets(|document, sheet| Ok(document.set_hidden(sheet, true)?.then(|| sheet.clone()))),
            Act::ShowSheet => self.show_hidden_sheets(),
            Act::RenameSheet => self.ask_sheet_name(value),
            Act::SheetLeft => self.shift_sheet(false),
            Act::SheetRight => self.shift_sheet(true),
            Act::TabColor => {
                self.edit(|document, sheet, _| document.set_tab_color(sheet, Some(value).filter(|color| !color.is_empty())));
            }
            _ => return false,
        }
        true
    }

    fn pick_sheet(&self, id: &str) {
        let found = self.with_book(|book| book.document.sheet(id).ok().map(|sheet| (sheet.id.clone(), sheet.hidden))).flatten();
        let Some((sheet, hidden)) = found else { return };
        if hidden {
            let shown = self.with_book(|book| book.document.set_hidden(&sheet, false).map(drop));
            if let Some(outcome) = shown {
                self.settle(outcome);
            }
        }
        self.show_sheet(&sheet);
    }

    fn change_sheets(&self, work: impl FnOnce(&mut Document, &SheetId) -> Result<Option<SheetId>, SheetError>) {
        let outcome = self.with_book(|book| {
            let Some(next) = work(&mut book.document, &book.view.sheet)? else { return Ok(false) };
            let Some(next) = book.shown_sheet(&next) else { return Err(SheetError::NoSheet) };
            book.view.show(&book.document, next)?;
            Ok(true)
        });
        if outcome.and_then(|outcome| self.settle(outcome)) == Some(false) {
            self.fail(LAST_SHEET);
        }
    }

    fn show_hidden_sheets(&self) {
        self.edit(|document, _, _| {
            let hidden: Vec<SheetId> = document.sheets().filter(|sheet| sheet.hidden).map(|sheet| sheet.id.clone()).collect();
            document.as_one(|document| hidden.iter().try_for_each(|sheet| document.set_hidden(sheet, false).map(drop)))
        });
    }

    fn shift_sheet(&self, right: bool) {
        self.edit(|document, sheet, _| {
            let order: Vec<SheetId> = document.sheets().map(|sheet| sheet.id.clone()).collect();
            let at = order.iter().position(|id| id == sheet).unwrap_or_default();
            let to = if right { (at + 1).min(order.len() - 1) } else { at.saturating_sub(1) };
            if to == at { Ok(()) } else { document.move_sheet(sheet, to) }
        });
    }

    pub(super) fn turn_sheet(&self, forward: bool) {
        let next = self.with_book(|book| {
            let shown: Vec<SheetId> = book.document.sheets().filter(|sheet| !sheet.hidden).map(|sheet| sheet.id.clone()).collect();
            let at = shown.iter().position(|id| *id == book.view.sheet)?;
            shown.get(if forward { at + 1 } else { at.checked_sub(1)? }).cloned()
        });
        if let Some(sheet) = next.flatten() {
            self.show_sheet(&sheet);
        }
    }

    fn view_act(&self, act: Act, value: &str) -> bool {
        let sheets = self.sheets();
        match act {
            Act::Freeze | Act::Unfreeze => self.freeze(value),
            Act::Gridlines => {
                self.edit(|document, sheet, _| document.show_gridlines(sheet, !document.sheet(sheet)?.gridlines));
            }
            Act::FormulaBar => sheets.set_formula_bar(!sheets.get_formula_bar()),
            Act::StatusBar => sheets.set_status_bar(!sheets.get_status_bar()),
            Act::FullScreen => self.home.window().set_fullscreen(!self.home.window().is_fullscreen()),
            Act::ZoomIn => self.zoom_by(ZOOM_STEP),
            Act::ZoomOut => self.zoom_by(-ZOOM_STEP),
            Act::ZoomReset => self.set_zoom(1.0),
            Act::Find => sheets.set_finding(true),
            _ => return false,
        }
        true
    }

    fn zoom_by(&self, step: f32) {
        let zoom = self.with_book(|book| book.view.zoom()).unwrap_or(1.0);
        self.set_zoom(zoom + step);
    }

    fn freeze(&self, value: &str) {
        self.edit(|document, sheet, picked| {
            let fixed = value.split_once(',').and_then(|(rows, columns)| Some((rows.parse().ok()?, columns.parse().ok()?)));
            let (rows, columns) = fixed.unwrap_or(picked.active);
            document.freeze(sheet, rows, columns)
        });
    }

    fn go_to(&self, address: &str) {
        self.commit_entry();
        let Some(area) = Area::parse(address.trim()) else {
            self.fail("Địa chỉ ô không hợp lệ. Ví dụ: B12 hoặc A1:D20.");
            return self.show_place();
        };
        let size = self.with_book(|book| book.document.sheet(&book.view.sheet).map_or((0, 0), |sheet| (sheet.row_count, sheet.column_count))).unwrap_or_default();
        if area.bottom >= size.0 || area.right >= size.1 {
            self.fail(&self.text.fill("Trang tính này chỉ có {0} dòng và {1} cột.", &[&size.0.to_string(), &size.1.to_string()]));
            return self.show_place();
        }
        self.with_book(|book| {
            book.view.pick_area(&book.document, area);
            book.view.reveal(area.top, area.left);
        });
        self.show_place();
    }
}

fn wire<A: 'static>(app: &Rc<App>, action: impl Fn(&App, A) + 'static) -> impl Fn(A) + 'static {
    let weak = Rc::downgrade(app);
    move |given| {
        if let Some(app) = weak.upgrade() {
            action(&app, given);
        }
    }
}

fn connect_entry(app: &Rc<App>, sheets: &Sheets) {
    let run = wire(app, |app, ()| app.commit_entry());
    sheets.on_commit_entry(move || run(()));
    let run = wire(app, |app, ()| app.cancel_entry());
    sheets.on_cancel_entry(move || run(()));
    let run = wire(app, |app, ()| app.start_entry(Mode::Edit));
    sheets.on_begin_entry(move || run(()));
    let run = wire(app, |app, ()| app.entry_edited());
    sheets.on_edited(move || run(()));
    sheets.on_go_to(wire(app, |app, address: slint::SharedString| app.go_to(&address)));
    sheets.on_rename(wire(app, |app, name: slint::SharedString| app.rename_document(&name)));
    let weak = Rc::downgrade(app);
    sheets.on_key(move |text, control, shift, alt, caret| weak.upgrade().is_some_and(|app| app.shell().get_dialog() == Dialog::Opening || app.key(&text, Press { control, shift, alt, caret: usize::try_from(caret).unwrap_or_default() })));
}

fn connect_grid(app: &Rc<App>, sheets: &Sheets) {
    let run = wire(app, |app, (step, at, shift, control, caret): (_, _, _, _, i32)| app.pointer(step, at, shift, control, usize::try_from(caret).unwrap_or_default()));
    sheets.on_pointer(move |step, x, y, shift, control, caret| run((step, (x, y), shift, control, caret)));
    let run = wire(app, |app, (x, y)| app.hover(x, y));
    sheets.on_hover(move |x, y| run((x, y)));
    let run = wire(app, |app, (x, y, zooming)| app.wheel(x, y, zooming));
    sheets.on_wheel(move |x, y, zooming| run((x, y, zooming)));
    let run = wire(app, |app, (x, y)| app.scroll_to(x, y));
    sheets.on_scroll_to(move |x, y| run((x, y)));
    let run = wire(app, |app, (width, height)| app.resize_grid(width, height));
    sheets.on_resized(move |width, height| run((width, height)));
}

pub(crate) fn connect(app: &Rc<App>) {
    let sheets = app.sheets();
    app.attach_models();
    let run = wire(app, |app, (act, value): (Act, slint::SharedString)| app.act(act, &value));
    sheets.on_act(move |act, value| run((act, value)));
    let run = wire(app, |app, (popup, x, y)| app.show_popup(popup, x, y));
    sheets.on_show_popup(move |popup, x, y| run((popup, x, y)));
    sheets.on_show_ribbon(wire(app, App::show_ribbon));
    sheets.on_find_next(wire(app, App::find_next));
    sheets.on_replace(wire(app, App::replace));
    sheets.on_answer(wire(app, App::answer));
    let run = wire(app, |app, ()| app.cancel_ask());
    sheets.on_cancel_ask(move || run(()));
    connect_entry(app, &sheets);
    connect_grid(app, &sheets);
}
