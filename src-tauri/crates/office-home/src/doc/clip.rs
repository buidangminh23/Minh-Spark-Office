use crate::app::App;
use crate::Act;
use office_doc::Clip;

pub(super) struct Copied {
    clip: Clip,
    mark: Option<String>,
}

impl App {
    fn text_on_board(&self) -> Option<String> {
        self.desk.board.borrow_mut().take(self.threaded)
    }

    pub(super) fn doc_clip_act(&self, act: Act) -> bool {
        match act {
            Act::Undo => self.change_doc(|document| {
                document.undo();
            }),
            Act::Redo => self.change_doc(|document| {
                document.redo();
            }),
            Act::Copy => {
                self.keep_clip(self.with_writing(|writing| writing.document.copy()).flatten());
            }
            Act::Cut => {
                if self.keep_clip(self.with_writing(|writing| writing.document.copy()).flatten()) {
                    self.change_doc(|document| {
                        document.delete_selection();
                    });
                }
            }
            Act::Paste => self.paste_in_doc(true),
            Act::PasteValues => self.paste_in_doc(false),
            Act::SelectAll => self.look_at_doc(|writing, _| writing.document.select_all()),
            Act::Delete => self.change_doc(|document| {
                document.delete_selection();
            }),
            _ => return false,
        }
        true
    }

    fn keep_clip(&self, clip: Option<Clip>) -> bool {
        let Some(clip) = clip else { return false };
        if !self.desk.board.borrow_mut().put_styled(clip.text(), clip.html(), self.threaded) {
            self.fail("Không ghi được vào bộ nhớ tạm.");
            return false;
        }
        let mark = self.text_on_board();
        self.doc_screen.copied.replace(Some(Copied { clip, mark }));
        true
    }

    fn paste_in_doc(&self, styled: bool) {
        let text = self.text_on_board();
        let copied = self.doc_screen.copied.borrow();
        if let Some(copied) = copied.as_ref().filter(|copied| styled && copied.mark == text) {
            return self.change_doc(|document| document.paste(&copied.clip));
        }
        if styled && self.paste_page() {
            return;
        }
        if let Some(text) = text {
            self.change_doc(|document| document.paste_text(&text));
        }
    }

    fn paste_page(&self) -> bool {
        let html = self.desk.board.borrow_mut().take_html(self.threaded);
        let Some((clip, skipped)) = html.as_deref().and_then(Clip::from_html) else { return false };
        self.change_doc(|document| document.paste(&clip));
        if skipped > 0 {
            self.tell(&self.text.fill("Đã dán, bỏ qua {0} ảnh không đọc được.", &[&skipped.to_string()]));
        }
        true
    }
}
