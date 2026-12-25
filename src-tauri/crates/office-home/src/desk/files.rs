use crate::app::App;
use crate::messages::ACTION_FAILED;
use slint::winit_030::WinitWindowAccessor;
use slint::ComponentHandle;
use std::path::{Path, PathBuf};

pub(crate) type Picked = Vec<(String, Vec<u8>)>;

fn read(paths: &[PathBuf]) -> std::io::Result<Picked> {
    let name = |path: &Path| path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    paths.iter().map(|path| Ok((name(path), std::fs::read(path)?))).collect()
}

fn write_over(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut staged = path.file_name().unwrap_or_default().to_owned();
    staged.push(".office23.tmp");
    let staged = path.with_file_name(staged);
    let written = std::fs::write(&staged, bytes).and_then(|()| std::fs::rename(&staged, path));
    if written.is_err() {
        drop(std::fs::remove_file(&staged));
    }
    written
}

const IS_QUIET: bool = cfg!(test);

impl App {
    fn picker(&self, kind: &str, endings: &[&str]) -> rfd::AsyncFileDialog {
        let picker = || {
            let picker = rfd::AsyncFileDialog::new();
            if endings.is_empty() { picker } else { picker.add_filter(kind, endings) }
        };
        self.home.window().with_winit_window(|window| picker().set_parent(window)).unwrap_or_else(picker)
    }

    pub(crate) fn save_as(&self, name: &str, bytes: Vec<u8>, done: &'static str) {
        #[cfg(test)]
        self.desk.handed.borrow_mut().push((name.to_owned(), bytes.clone()));
        if IS_QUIET {
            return;
        }
        let ending = name.rsplit_once('.').map_or("", |(_, ending)| ending);
        let picker = self.picker(&ending.to_uppercase(), &[ending]).set_file_name(name);
        let started = slint::spawn_local(async move {
            let Some(file) = picker.save_file().await else { return };
            let path = file.path().to_owned();
            Self::with_current(|app| {
                app.in_background(
                    move |_| write_over(&path, &bytes),
                    move |app, written| match written {
                        Ok(()) => app.tell(&app.text.fill(done, &[&file.file_name()])),
                        Err(_) => app.fail("Chưa ghi được tệp. Hãy chọn thư mục khác rồi thử lại."),
                    },
                );
            });
        });
        if started.is_err() {
            self.fail(ACTION_FAILED);
        }
    }

    pub(crate) fn pick_then(&self, kind: &str, endings: &[&str], many: bool, then: impl FnOnce(&Self, Picked) + Send + 'static) {
        let picker = self.picker(kind, endings);
        let asked = self.desk.current.borrow().clone();
        let started = slint::spawn_local(async move {
            let picked = if many { picker.pick_files().await } else { picker.pick_file().await.map(|file| vec![file]) };
            let Some(files) = picked else { return };
            let paths: Vec<PathBuf> = files.iter().map(|file| file.path().to_owned()).collect();
            Self::with_current(|app| {
                app.in_background(
                    move |_| read(&paths),
                    move |app, files| match files {
                        Ok(files) if *app.desk.current.borrow() == asked => then(app, files),
                        Ok(_) => app.fail("Bạn đã chuyển sang tài liệu khác nên tệp vừa chọn chưa được dùng."),
                        Err(_) => app.fail("Không đọc được tệp đã chọn. Hãy thử lại."),
                    },
                );
            });
        });
        if started.is_err() {
            self.fail(ACTION_FAILED);
        }
    }
}
