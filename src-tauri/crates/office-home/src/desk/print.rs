use crate::app::{on_window_thread, App};
use office_print::{Job, Outcome, PrintError};
use slint::winit_030::winit::raw_window_handle::{HasWindowHandle, RawWindowHandle};
use slint::winit_030::{winit, WinitWindowAccessor};
use slint::ComponentHandle;
use std::sync::Arc;

fn handle_of(window: &winit::window::Window) -> isize {
    match window.window_handle().map(|handle| handle.as_raw()) {
        Ok(RawWindowHandle::Win32(handle)) => handle.hwnd.get(),
        Ok(RawWindowHandle::AppKit(handle)) => handle.ns_view.as_ptr() as isize,
        _ => 0,
    }
}

impl App {
    pub(crate) fn print_file(&self, file: Arc<Vec<u8>>) {
        let window = self.home.window().with_winit_window(handle_of).unwrap_or_default();
        let job = Job { file, title: self.stem(), window };
        office_print::print(job, |outcome| on_window_thread(move |app| app.printed(&outcome)));
    }

    fn printed(&self, outcome: &Result<Outcome, PrintError>) {
        match outcome {
            Ok(Outcome::Sent) => self.tell(&self.text.t("Đã gửi tài liệu tới máy in")),
            Ok(Outcome::Opened) => self.tell(&self.text.t("Đã mở bản PDF, hãy in từ cửa sổ vừa mở")),
            Ok(Outcome::Cancelled) => {}
            Err(PrintError::NoPrinter) => self.fail("Máy này chưa có máy in nào. Hãy thêm máy in rồi thử lại."),
            Err(error) => {
                eprintln!("Unable to print: {error}");
                self.fail("Chưa in được tài liệu. Hãy kiểm tra máy in rồi thử lại.");
            }
        }
    }
}
