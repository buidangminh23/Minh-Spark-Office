use crate::app::App;
use crate::{Act, Dialog, Editor, Home, OpenMenu, Popup, Sheets, Shell, SyncMode};
use slint::{platform::WindowEvent, ComponentHandle, LogicalPosition, Model, Timer};
use std::{error::Error, fs::File, io::BufWriter, time::Duration};

const PATH: &str = "NATIVE_HOME_SNAPSHOT";
const SETTLE: Duration = Duration::from_millis(1200);

pub fn requested() -> bool {
    std::env::var_os(PATH).is_some()
}

fn number<T: std::str::FromStr>(name: &str) -> Option<T> {
    std::env::var(name).ok()?.parse().ok()
}

fn save(home: &Home, path: &str) -> Result<(), Box<dyn Error>> {
    let pixels = home.window().take_snapshot()?;
    let mut encoder = png::Encoder::new(BufWriter::new(File::create(path)?), pixels.width(), pixels.height());
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header()?.write_image_data(pixels.as_bytes())?;
    Ok(())
}

fn show_state(home: &Home) {
    home.set_view(number("NATIVE_HOME_VIEW").unwrap_or(0));
    home.set_grid(number::<u8>("NATIVE_HOME_GRID") == Some(1));
    home.set_query(std::env::var("NATIVE_HOME_QUERY").unwrap_or_default().into());
    home.set_menu(match std::env::var("NATIVE_HOME_MENU").as_deref() {
        Ok("create") => OpenMenu::Create,
        Ok("filter") => OpenMenu::Filter,
        Ok("row") => OpenMenu::Row,
        Ok("sync") => OpenMenu::Sync,
        Ok("account") => OpenMenu::Account,
        _ => OpenMenu::None,
    });
    let shell = home.global::<Shell>();
    shell.set_dialog(match std::env::var("NATIVE_HOME_DIALOG").as_deref() {
        Ok("sign-in" | "waiting") => Dialog::SignIn,
        Ok("rename") => Dialog::Rename,
        Ok("delete") => Dialog::Delete,
        Ok("drafts") => Dialog::Drafts,
        Ok("about") => Dialog::About,
        Ok("opening") => Dialog::Opening,
        _ => Dialog::None,
    });
    if std::env::var("NATIVE_HOME_DIALOG").as_deref() == Ok("waiting") {
        shell.set_signing_in(true);
        shell.set_pairing_code("123 456".into());
    }
    if number::<u8>("NATIVE_HOME_ACCOUNT") == Some(1) {
        shell.set_signed_in(true);
        shell.set_initial("N".into());
        shell.set_account_name("Nguyễn Văn A".into());
        shell.set_account_email("nguyenvana@example.com".into());
        shell.set_sync(SyncMode::Synced);
        shell.set_sync_short("Đã đồng bộ".into());
        shell.set_sync_title("Đã đồng bộ".into());
        shell.set_sync_detail("Mọi thay đổi đã có trên web và ứng dụng máy tính.".into());
    }
    shell.set_dropping(number::<u8>("NATIVE_HOME_DROP") == Some(1));
    home.invoke_refresh();
    home.set_scroll(number("NATIVE_HOME_SCROLL").unwrap_or(0.0));
}

fn popup(name: &str) -> Option<Popup> {
    Some(match name {
        "paste" => Popup::Paste,
        "font" => Popup::Font,
        "borders" => Popup::Borders,
        "fill" => Popup::Fill,
        "style" => Popup::Style,
        "table" => Popup::Table,
        "cells" => Popup::Cells,
        "cell" => Popup::OnCell,
        "tab" => Popup::OnTab,
        "zoom" => Popup::Zoom,
        "layouts" => Popup::Layouts,
        "shapes" => Popup::Shapes,
        "background" => Popup::Background,
        "object" => Popup::OnObject,
        "margins" => Popup::Margins,
        "block-style" => Popup::BlockStyle,
        "insert-table" => Popup::InsertTable,
        "on-table" => Popup::OnTable,
        "exports" => Popup::Exports,
        "slide-exports" => Popup::SlideExports,
        "slide-tone" => Popup::SlideTone,
        "covers" => Popup::Covers,
        "templates" => Popup::DocTemplates,
        "ink" => Popup::Ink,
        "doc-shortcuts" => Popup::DocShortcuts,
        "doc-case" => Popup::DocCase,
        "doc-levels" => Popup::DocLevels,
        "doc-borders" => Popup::DocBorders,
        "doc-styles" => Popup::DocStyles,
        "quick-parts" => Popup::QuickParts,
        "doc-icons" => Popup::DocIcons,
        "page-headers" => Popup::PageHeaders,
        _ => return None,
    })
}

fn show_sheet(home: &Home) {
    let Ok(request) = std::env::var("NATIVE_HOME_REQUEST") else { return };
    App::with_current(|app| app.request(vec![request]));
    let weak = home.as_weak();
    Timer::single_shot(settle(), move || {
        let Some(home) = weak.upgrade() else { return };
        drop(home.window().take_snapshot());
        let (sheets, editor) = (home.global::<Sheets>(), home.global::<Editor>());
        if let Some(tab) = number("NATIVE_HOME_RIBBON") {
            editor.invoke_show_ribbon(tab);
        }
        if let Ok(range) = std::env::var("NATIVE_HOME_RANGE") {
            sheets.invoke_go_to(range.into());
        }
        if let Some(popup) = std::env::var("NATIVE_HOME_POPUP").ok().and_then(|name| popup(&name)) {
            editor.invoke_show_popup(popup, number("NATIVE_HOME_POPUP_X").unwrap_or(240.0), 214.0);
        }
        match std::env::var("NATIVE_HOME_SHEET").as_deref() {
            Ok("edit") => sheets.invoke_begin_entry(),
            Ok("find") => sheets.set_finding(true),
            Ok("web") => editor.invoke_act(Act::Full, "PivotTable".into()),
            Ok("rename") => editor.invoke_act(Act::RenameSheet, "".into()),
            Ok("home") => editor.invoke_act(Act::Home, "".into()),
            Ok("crop") => editor.invoke_act(Act::Crop, "".into()),
            Ok("rotate") => editor.invoke_act(Act::RotatePages, "".into()),
            Ok("split") => editor.invoke_act(Act::Split, "".into()),
            Ok("numbers") => editor.invoke_act(Act::NumberPages, "".into()),
            Ok("properties") => editor.invoke_act(Act::Properties, "".into()),
            Ok("compress") => editor.invoke_act(Act::Compress, "".into()),
            Ok("page") => editor.invoke_act(Act::GoToPage, "3".into()),
            Ok("select") => editor.invoke_act(Act::SelectAll, "".into()),
            Ok("shape") => editor.invoke_act(Act::Shape, "star".into()),
            Ok("typing") => editor.invoke_act(Act::InsertText, "".into()),
            Ok("placement") => {
                editor.invoke_act(Act::Shape, "rounded-rectangle".into());
                editor.invoke_act(Act::Placement, "".into());
            }
            Ok("sorter") => editor.invoke_act(Act::Sorter, "".into()),
            Ok("present") => editor.invoke_act(Act::Present, "".into()),
            Ok("history") => editor.invoke_act(Act::History, "".into()),
            Ok("print") => editor.invoke_act(Act::Print, "".into()),
            Ok("reading") => editor.invoke_act(Act::DocReading, "".into()),
            Ok("labels") => editor.invoke_act(Act::DocMail, "labels".into()),
            Ok("view-tools") => {
                editor.invoke_act(Act::DocCover, "banner".into());
                editor.invoke_act(Act::DocRuler, "".into());
                editor.invoke_act(Act::DocPanel, "outline".into());
            }
            Ok("words") => editor.invoke_act(Act::WordCount, "".into()),
            Ok("link") => editor.invoke_act(Act::Link, "".into()),
            Ok("margins") => editor.invoke_act(Act::Margins, "".into()),
            Ok("table") => editor.invoke_act(Act::InsertTable, "3x3".into()),
            Ok("find-doc") => {
                let docs = home.global::<crate::Docs>();
                docs.set_find_text("công trình".into());
                docs.set_finding(true);
                docs.invoke_find_next(false);
            }
            Ok("turn") => editor.invoke_act(Act::TurnRight, "".into()),
            _ => {}
        }
        for step in std::env::var("NATIVE_HOME_STEPS").unwrap_or_default().split(';') {
            let (tool, value) = step.split_once(':').unwrap_or((step, ""));
            match tool {
                "review" => editor.invoke_act(Act::DocReview, value.into()),
                "picture" => editor.invoke_act(Act::DocPicture, value.into()),
                "form" => editor.invoke_act(Act::DocForm, value.into()),
                "part" => editor.invoke_act(Act::DocPart, value.into()),
                "text" => editor.invoke_act(Act::DocText, value.into()),
                "view" => editor.invoke_act(Act::DocView, value.into()),
                "signs" => editor.invoke_act(Act::DocSigns, "".into()),
                "fill" => fill(&editor, value),
                "slide" => editor.invoke_act(Act::SlideTool, value.into()),
                "present" => editor.invoke_act(Act::Present, value.into()),
                "show" => home.global::<crate::Slides>().invoke_show_button(value.into()),
                "point" => point(&home, value),
                "agree" => editor.invoke_answer(true),
                _ => {}
            }
        }
        drop(home.window().take_snapshot());
    });
}

fn fill(editor: &crate::Editor, value: &str) {
    let fields = editor.get_fields();
    let Some((index, words)) = value.split_once('=').and_then(|(at, words)| Some((at.parse::<usize>().ok()?, words))) else { return };
    if let Some(field) = fields.row_data(index) {
        fields.set_row_data(index, crate::FormField { value: words.into(), ..field });
    }
}

fn point(home: &Home, place: &str) {
    let mut numbers = place.split(',').filter_map(|part| part.parse::<f32>().ok());
    let (Some(x), Some(y)) = (numbers.next(), numbers.next()) else { return };
    home.window().dispatch_event(WindowEvent::PointerMoved { position: LogicalPosition::new(x, y) });
}

fn settle() -> Duration {
    number("NATIVE_HOME_SETTLE").map_or(SETTLE, Duration::from_millis)
}

pub fn schedule(home: &Home) {
    let Ok(path) = std::env::var(PATH) else { return };
    let weak = home.as_weak();
    Timer::single_shot(settle(), move || {
        if let Some(home) = weak.upgrade() {
            show_state(&home);
            show_sheet(&home);
        }
    });
    let weak = home.as_weak();
    Timer::single_shot(settle() * 3, move || {
        if let Some(home) = weak.upgrade() {
            if let Err(error) = save(&home, &path) {
                eprintln!("snapshot failed: {error}");
            }
        }
        let _ = slint::quit_event_loop();
    });
}
