#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod library;

use library::{Library, Listing};
use slint::{ComponentHandle, ModelRc, SharedString, Timer, VecModel};
use std::{cell::RefCell, error::Error, fs::File, io::BufWriter, rc::Rc, time::Duration};

slint::include_modules!();

const CSS_LINE_HEIGHT: f32 = 1.5;
const SEGOE_UI_NATURAL_LINE_HEIGHT: f32 = 1.33;
const SAMPLE: &str = include_str!("sample.json");

fn refresh(home: &Home, library: &Library) {
    let query = home.get_query();
    let listing = Listing {
        view: home.get_view(),
        kind_tab: home.get_kind_tab(),
        sort: home.get_sort(),
        starred_only: home.get_starred_only(),
        query: query.trim(),
    };
    let rows: Vec<FileRow> = library
        .list(&listing)
        .into_iter()
        .map(|file| FileRow {
            id: file.id,
            name: file.name.as_str().into(),
            kind: file.kind.index(),
            updated: file.updated_label().into(),
            starred: file.starred,
            trashed: file.trashed,
        })
        .collect();
    home.set_heading(listing.heading().into());
    home.set_summary(SharedString::from(listing.summary(rows.len())));
    home.set_trash_count(library.trash_count());
    home.set_files(ModelRc::new(VecModel::from(rows)));
}

fn on_file(home: &Home, library: &Rc<RefCell<Library>>, change: fn(&mut Library, i32)) -> impl Fn(i32) {
    let (weak, library) = (home.as_weak(), library.clone());
    move |id| {
        change(&mut library.borrow_mut(), id);
        if let Some(home) = weak.upgrade() {
            refresh(&home, &library.borrow());
        }
    }
}

fn connect(home: &Home, library: &Rc<RefCell<Library>>) {
    let (weak, shared) = (home.as_weak(), library.clone());
    home.on_refresh(move || {
        if let Some(home) = weak.upgrade() {
            refresh(&home, &shared.borrow());
        }
    });
    home.on_toggle_star(on_file(home, library, Library::toggle_star));
    home.on_trash(on_file(home, library, Library::trash));
    home.on_restore(on_file(home, library, Library::restore));
}

fn env_number<T: std::str::FromStr>(name: &str) -> Option<T> {
    std::env::var(name).ok()?.parse().ok()
}

fn save_snapshot(home: &Home, path: &str) -> Result<(), Box<dyn Error>> {
    let pixels = home.window().take_snapshot()?;
    let mut encoder = png::Encoder::new(BufWriter::new(File::create(path)?), pixels.width(), pixels.height());
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.write_header()?.write_image_data(pixels.as_bytes())?;
    Ok(())
}

fn schedule_checks(home: &Home) {
    if let Some(offset) = env_number::<f32>("NATIVE_HOME_SCROLL") {
        let weak = home.as_weak();
        Timer::single_shot(Duration::from_millis(400), move || {
            if let Some(home) = weak.upgrade() {
                home.set_scroll(offset);
            }
        });
    }
    match std::env::var("NATIVE_HOME_MENU").as_deref() {
        Ok("create") => home.set_menu(OpenMenu::Create),
        Ok("filter") => home.set_menu(OpenMenu::Filter),
        Ok("row") => home.set_menu(OpenMenu::Row),
        _ => {}
    }
    if let Ok(path) = std::env::var("NATIVE_HOME_SNAPSHOT") {
        let weak = home.as_weak();
        Timer::single_shot(Duration::from_millis(1200), move || {
            if let Some(home) = weak.upgrade() {
                if let Err(error) = save_snapshot(&home, &path) {
                    eprintln!("snapshot failed: {error}");
                }
            }
            let _ = slint::quit_event_loop();
        });
    }
    if let Some(seconds) = env_number::<u64>("NATIVE_HOME_EXIT_AFTER") {
        Timer::single_shot(Duration::from_secs(seconds), || {
            let _ = slint::quit_event_loop();
        });
    }
}

fn main() -> Result<(), Box<dyn Error>> {
    let library = Rc::new(RefCell::new(Library::from_json(SAMPLE)?));
    let home = Home::new()?;
    if !cfg!(target_os = "macos") {
        home.set_shortcut("Ctrl K".into());
        home.global::<Theme>().set_apple(false);
        home.global::<Theme>().set_leading(CSS_LINE_HEIGHT / SEGOE_UI_NATURAL_LINE_HEIGHT);
    }
    home.set_view(env_number("NATIVE_HOME_VIEW").unwrap_or(0));
    home.set_grid(env_number::<u8>("NATIVE_HOME_GRID") == Some(1));

    connect(&home, &library);
    refresh(&home, &library.borrow());
    schedule_checks(&home);
    home.run()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use i_slint_backend_testing::{AccessibleRole, ElementHandle};

    fn press(home: &Home, label: &str) {
        ElementHandle::find_by_accessible_label(home, label)
            .find(|element| element.accessible_role() == Some(AccessibleRole::Button))
            .unwrap_or_else(|| panic!("no button labelled {label}"))
            .invoke_accessible_default_action();
    }

    fn names(home: &Home) -> Vec<String> {
        use slint::Model;
        home.get_files().iter().map(|file| file.name.to_string()).collect()
    }

    #[test]
    fn buttons_and_menus_change_the_list() {
        i_slint_backend_testing::init_no_event_loop();
        let library = Rc::new(RefCell::new(Library::from_json(SAMPLE).unwrap()));
        let home = Home::new().unwrap();
        connect(&home, &library);
        refresh(&home, &library.borrow());
        home.show().unwrap();
        assert_eq!(names(&home).len(), 197);

        press(&home, "Được gắn sao");
        let starred = names(&home).len();
        press(&home, "Bỏ gắn sao");
        assert_eq!(names(&home).len(), starred - 1);

        press(&home, "Trang chủ");
        press(&home, "Lọc");
        press(&home, "Tên A → Z");
        assert_eq!(names(&home)[0], "Ảnh sự kiện");

        press(&home, "Sheets");
        assert!(names(&home).contains(&"Bảng lương tháng 12".to_string()));
        assert!(!names(&home).contains(&"Hợp đồng mẫu".to_string()));

        press(&home, "Tất cả tệp");
        press(&home, "Thao tác");
        press(&home, "Chuyển vào thùng rác");
        assert_eq!(home.get_trash_count(), 4);
        press(&home, "Thùng rác");
        press(&home, "Thao tác");
        press(&home, "Khôi phục");
        assert_eq!(home.get_trash_count(), 3);

        home.set_query("hop dong".into());
        home.invoke_refresh();
        assert_eq!(names(&home), ["Hợp đồng mẫu"]);
        assert_eq!(home.get_heading(), "Kết quả tìm kiếm");
    }
}
