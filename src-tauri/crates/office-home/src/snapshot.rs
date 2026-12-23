use crate::{Dialog, Home, OpenMenu, Shell, SyncMode};
use slint::{ComponentHandle, Timer};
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

pub fn schedule(home: &Home) {
    let Ok(path) = std::env::var(PATH) else { return };
    let weak = home.as_weak();
    Timer::single_shot(SETTLE, move || {
        if let Some(home) = weak.upgrade() {
            show_state(&home);
        }
    });
    let weak = home.as_weak();
    Timer::single_shot(SETTLE * 2, move || {
        if let Some(home) = weak.upgrade() {
            if let Err(error) = save(&home, &path) {
                eprintln!("snapshot failed: {error}");
            }
        }
        let _ = slint::quit_event_loop();
    });
}
