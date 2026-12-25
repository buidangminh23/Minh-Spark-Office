use crate::app::{on_window_thread, App};
use office_speech::{Event, Speech};

pub(super) struct Aloud {
    of: String,
    turn: u64,
    _speech: Speech,
}

impl App {
    pub(super) fn toggle_reading_aloud(&self) {
        if self.doc_screen.aloud.take().is_some() {
            return self.tell(&self.text.t("Đã dừng đọc"));
        }
        let text = self.with_writing(|writing| if writing.document.selection().is_empty() { writing.document.words_by_line() } else { writing.document.selected_text() }).unwrap_or_default();
        if text.trim().is_empty() {
            return self.fail("Không có nội dung để đọc");
        }
        let turn = self.doc_screen.turn.get() + 1;
        self.doc_screen.turn.set(turn);
        match Speech::start(text, move |event| on_window_thread(move |app| app.heard(turn, event))) {
            Ok(speech) => {
                let of = self.desk.current.borrow().clone();
                self.doc_screen.aloud.replace(Some(Aloud { of, turn, _speech: speech }));
                self.tell(&self.text.t("Đang đọc. Bấm Đọc to lần nữa để dừng."));
            }
            Err(error) => {
                eprintln!("speech: {error}");
                self.fail("Không đọc to được trên máy này.");
            }
        }
    }

    fn heard(&self, turn: u64, event: Event) {
        if self.doc_screen.aloud.borrow().as_ref().map(|aloud| aloud.turn) != Some(turn) {
            return;
        }
        match event {
            Event::UsualVoice => return self.tell(&self.text.t("Máy chưa cài giọng tiếng Việt nên đang dùng giọng mặc định.")),
            Event::Finished => {}
            Event::Failed(error) => {
                eprintln!("speech: {error}");
                self.fail("Không đọc to được trên máy này.");
            }
        }
        self.doc_screen.aloud.take();
    }

    pub(crate) fn leave_doc(&self, id: &str) {
        self.doc_screen.aloud.borrow_mut().take_if(|aloud| aloud.of == id);
        self.doc_screen.pane.checks.forget(id);
    }
}
