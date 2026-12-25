use crate::app::App;
use crate::desk::wire;
use crate::Act;
use office_doc::Document;
use slint::{ModelRc, SharedString};
use std::rc::Rc;

pub(super) const IMAGE_ENDINGS: [&str; 4] = ["png", "jpg", "jpeg", "webp"];
const GIF: &str = "image/gif";
const LANDSCAPE: &str = "landscape";
const PORTRAIT: &str = "portrait";

impl App {
    pub(crate) fn act_on_doc(&self, act: Act, value: &str) -> bool {
        self.export_act(act, value) || self.doc_clip_act(act) || self.doc_format_act(act, value) || self.doc_insert_act(act, value) || self.doc_table_act(act, value) || self.doc_page_act(act, value) || self.doc_refs_act(act, value) || self.doc_picture_act(act, value) || self.doc_review_act(act, value) || self.doc_ink_act(act, value) || self.doc_view_act(act, value) || self.doc_zoom_act(act, value) || self.doc_words_act(act, value)
    }

    fn doc_insert_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::Link => self.ask_link(),
            Act::Unlink => self.change_doc(Document::remove_link),
            Act::InsertTable => self.put_table(value),
            Act::PageBreak => self.change_doc(Document::insert_page_break),
            Act::DocCover => self.change_cover(value),
            Act::DocFile => self.doc_file_act(value),
            Act::DocPart => self.part_act(value),
            Act::DocMail => self.mail_act(value),
            Act::Rule => self.change_doc(Document::insert_rule),
            Act::InsertImage => self.pick_then("PNG, JPG, WebP", &IMAGE_ENDINGS, true, |app, files| {
                for (name, bytes) in files {
                    app.add_doc_picture(&name, &bytes);
                }
            }),
            _ => return false,
        }
        true
    }

    pub(super) fn add_doc_picture(&self, name: &str, bytes: &[u8]) {
        if let Some(source) = self.doc_picture_source(name, bytes) {
            self.change_doc(|document| document.insert_image(&source, name, None));
        }
    }

    pub(super) fn doc_picture_source(&self, name: &str, bytes: &[u8]) -> Option<String> {
        let Some(kind) = crate::slide::image_type(bytes) else {
            self.fail(&self.text.fill("\"{0}\" không phải tệp ảnh đọc được.", &[name]));
            return None;
        };
        if kind == GIF {
            self.fail(&self.text.fill("\"{0}\" là ảnh GIF. Docs chỉ nhận PNG, JPG và WebP.", &[name]));
            return None;
        }
        Some(office_slide::data_url(kind, bytes))
    }

    fn doc_table_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::InsertRow => self.change_doc(|document| document.add_row(value != "above")),
            Act::InsertColumn => self.change_doc(|document| document.add_column(value != "left")),
            Act::DeleteRow => self.change_doc(Document::delete_row),
            Act::DeleteColumn => self.change_doc(Document::delete_column),
            Act::DeleteTable => self.change_doc(Document::delete_table),
            Act::DocTable => {
                if !self.table_size_tool(value) {
                    self.doc_table_tool(value);
                }
            },
            Act::Fill => self.change_doc(|document| document.set_cell_color((!value.is_empty()).then_some(value))),
            _ => return false,
        }
        true
    }

    fn doc_page_act(&self, act: Act, value: &str) -> bool {
        match act {
            Act::Margins => self.pick_margins(value),
            Act::PaperSize => self.change_doc(|document| document.set_page("size", &value.into())),
            Act::Orientation => self.change_doc(|document| {
                let lying = document.page().text("orientation").as_deref() == Some(LANDSCAPE);
                document.set_page("orientation", &(if lying { PORTRAIT } else { LANDSCAPE }).into());
            }),
            Act::PageSetting => self.put_page_setting(value),
            Act::PageForm => self.ask_page_form(value),
            Act::DocBreak => self.put_break(value),
            Act::Watermark => self.put_watermark(value),
            Act::PageColor => self.change_doc(|document| document.set_page("pageColor", &value.into())),
            Act::DocTheme => self.apply_doc_design(value),
            Act::WordCount => self.show_counts(),
            Act::Find => self.open_find(),
            Act::GoToPage => self.ask_doc_page(),
            _ => return false,
        }
        true
    }
}

pub(crate) fn connect(app: &Rc<App>) {
    let docs = app.docs();
    let run = wire(app, |app, (step, at, shift, control)| app.doc_pointer(step, at, shift, control));
    docs.on_pointer(move |step, x, y, shift, control| run((step, (x, y), shift, control)));
    let run = wire(app, |app, (x, y, control)| app.hover_doc(x, y, control));
    docs.on_hover(move |x, y, control| run((x, y, control)));
    let run = wire(app, |app, (across, down, zooming)| app.wheel_doc(across, down, zooming));
    docs.on_wheel(move |across, down, zooming| run((across, down, zooming)));
    let run = wire(app, |app, (across, down)| app.scroll_doc(across, down));
    docs.on_scroll_to(move |across, down| run((across, down)));
    let run = wire(app, |app, (width, height)| app.resize_doc(width, height));
    docs.on_resized(move |width, height| run((width, height)));
    docs.on_go_to(wire(app, App::go_to_section));
    let run = wire(app, |app, (block, up)| app.change_section(block, |document, block| document.move_section(block, up)));
    docs.on_move_section(move |block, up| run((block, up)));
    let run = wire(app, |app, (block, deeper)| app.change_section(block, |document, block| document.shift_section(block, deeper)));
    docs.on_shift_section(move |block, deeper| run((block, deeper)));
    let run = wire(app, |app, (edge, to)| app.pull_ruler(edge, to));
    docs.on_pull(move |edge, to| run((edge, to)));
    docs.on_typed(wire(app, |app, text: SharedString| app.type_in_doc(&text)));
    docs.set_pane_rows(ModelRc::from(app.doc_screen.pane.rows.clone()));
    docs.set_pane_tools(ModelRc::from(app.doc_screen.pane.tools.clone()));
    docs.on_pane_tool(wire(app, |app, value: SharedString| app.doc_pane_tool(&value)));
    let run = wire(app, |app, (value, x, y): (SharedString, f32, f32)| app.doc_pane_pick(&value, (x, y)));
    docs.on_pane_pick(move |value, x, y| run((value, x, y)));
    docs.on_quick_pick(wire(app, App::pick_quick));
    docs.on_find_next(wire(app, App::find_in_doc));
    docs.on_replace(wire(app, App::replace_in_doc));
    let run = wire(app, |app, ()| app.close_find());
    docs.on_close_find(move || run(()));
    let weak = Rc::downgrade(app);
    docs.on_key(move |text, control, shift, alt| weak.upgrade().is_some_and(|app| app.doc_key(&text, control, shift, alt)));
}
