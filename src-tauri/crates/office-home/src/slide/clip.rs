use crate::app::App;
use crate::Act;
use office_slide::{Clip, SlideError};

const PASTED_WIDTH: f64 = 60.0;
const UNREADABLE_PICTURE: &str = "Không đọc được ảnh vừa dán. Hãy thử sao chép lại.";

pub(super) struct Copied {
    clip: Clip,
    mark: Option<String>,
}

impl App {
    fn board_text(&self) -> Option<String> {
        self.desk.board.borrow_mut().take(self.threaded)
    }

    fn put_text(&self, text: &str) {
        if !text.is_empty() && !self.desk.board.borrow_mut().put(text, self.threaded) {
            self.fail("Không ghi được vào bộ nhớ tạm.");
        }
    }

    pub(super) fn clip_act(&self, act: Act) -> bool {
        match act {
            Act::Undo => self.change_deck(|deck, _| {
                deck.view.undo(&mut deck.document);
                Ok(())
            }),
            Act::Redo => self.change_deck(|deck, _| {
                deck.view.redo(&mut deck.document);
                Ok(())
            }),
            Act::Copy => self.copy_slide_part(),
            Act::Cut => self.cut_slide_part(),
            Act::Paste => self.paste_on_slide(),
            Act::Duplicate => self.duplicate_part(),
            Act::SelectAll => self.look_at_deck(|deck, fonts| if deck.view.is_editing() { deck.view.select_all_text(&deck.document, fonts) } else { deck.view.select_all(&deck.document) }),
            Act::Delete => self.change_deck(|deck, _| deck.view.delete(&mut deck.document)),
            _ => return false,
        }
        true
    }

    fn duplicate_part(&self) {
        let slide = self.with_deck(|deck| deck.view.selection().is_empty().then(|| deck.view.slide())).flatten();
        match slide {
            Some(slide) => self.place_slide(|deck| deck.document.duplicate_slide(slide)),
            None => self.change_deck(|deck, _| deck.view.duplicate(&mut deck.document)),
        }
    }

    fn copy_slide_part(&self) {
        let picked = self.with_type(|deck, fonts| {
            if deck.view.is_editing() {
                return deck.view.selected_text(&deck.document, fonts).map(|text| (None, text));
            }
            let clip = deck.document.copy(deck.view.slide(), deck.view.selection())?;
            let text = clip.text();
            Ok((Some(clip), text))
        });
        let (clip, text) = match picked {
            Some(Ok(picked)) => picked,
            Some(Err(error)) => return self.report(Some(Err(error))),
            None => return,
        };
        if text.is_empty() {
            self.desk.board.borrow_mut().clear(self.threaded);
        }
        self.put_text(&text);
        if let Some(clip) = clip.filter(|clip| !clip.is_empty()) {
            let mark = self.board_text();
            self.slides_screen.copied.replace(Some(Copied { clip, mark }));
        }
    }

    fn cut_slide_part(&self) {
        self.copy_slide_part();
        self.change_deck(|deck, fonts| if deck.view.is_editing() { deck.view.cut_text(&mut deck.document, fonts).map(|_| ()) } else { deck.view.delete(&mut deck.document) });
    }

    fn paste_picture(&self) -> bool {
        let picture = match self.desk.board.borrow_mut().take_picture(self.threaded) {
            Ok(Some(picture)) => office_slide::data_url("image/png", &picture),
            Ok(None) => return false,
            Err(error) => {
                eprintln!("clipboard: {error}");
                self.fail(UNREADABLE_PICTURE);
                return true;
            }
        };
        self.end_text();
        let name = self.text.t("Ảnh dán");
        self.add_part(|deck| deck.document.paste_picture(deck.view.slide(), (&name, &picture)));
        true
    }

    fn paste_on_slide(&self) {
        let text = self.board_text();
        if text.is_none() && self.paste_picture() {
            return;
        }
        let editing = self.with_deck(|deck| deck.view.is_editing()).unwrap_or_default();
        let copied = self.slides_screen.copied.borrow();
        match (&*copied, text) {
            (_, Some(text)) if editing => self.change_deck(|deck, fonts| deck.view.paste_text(&mut deck.document, fonts, &text)),
            (Some(copied), text) if !editing && copied.mark == text => self.change_deck(|deck, _| deck.view.paste(&mut deck.document, &copied.clip)),
            (_, Some(text)) => self.change_deck(|deck, _| paste_box(deck, &text)),
            _ => {}
        }
    }
}

fn paste_box(deck: &mut super::Deck, text: &str) -> Result<(), SlideError> {
    let slide = deck.view.slide();
    let id = deck.document.add_text(slide)?;
    deck.document.set_text(slide, &id, text.trim_end())?;
    let frame = deck.document.element(slide, &id)?.frame();
    let wide = office_slide::Frame { width: PASTED_WIDTH, x: (100.0 - PASTED_WIDTH) / 2.0, ..frame };
    deck.document.set_frame(office_slide::Grouping::Alone, slide, &id, wide)?;
    deck.document.close_group();
    deck.view.select(vec![id]);
    Ok(())
}
