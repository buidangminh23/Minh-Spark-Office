use super::tools::tool_row;
use crate::app::App;
use crate::desk::menus::choice;
use crate::desk::{choice_field, text_field, Form};
use crate::{Act, FormField, SlideOutline, Popup, PopupRow};
use office_slide::{notes_size, paint_slide, HandoutMaster, NotesMaster, Painter, Tone, PER_PAGE};
use slint::{Image, SharedString};

const EXPORTS: [(&str, &str); 4] = [("Trình chiếu PowerPoint (.ppsx)", "ppsx"), ("Trình chiếu web (.html)", "html"), ("Mọi trang chiếu thành ảnh (.zip)", "pngs"), ("Dàn ý (.txt)", "txt")];
const PAGE_WIDTH: f32 = 560.0;
const USUAL_NOTES_SIZE: f32 = 13.0;
const USUAL_PER_PAGE: u32 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Cover {
    Nothing,
    Sorter,
    Compare,
    Page,
}

fn is_yes(field: &FormField) -> bool {
    field.picked == 1
}

fn typed(field: &FormField) -> String {
    field.value.trim().to_owned()
}

impl App {
    pub(super) fn cover_with(&self, cover: Cover) {
        let slides = self.slides();
        slides.set_sorting(cover == Cover::Sorter);
        slides.set_comparing(cover == Cover::Compare);
        slides.set_paging(cover == Cover::Page);
    }

    pub(super) fn view_tool(&self, name: &str, given: &str) -> bool {
        let slides = self.slides();
        match name {
            "outline" => {
                self.end_text();
                let is_seen = slides.get_outlining() && !(slides.get_sorting() || slides.get_comparing() || slides.get_paging());
                self.cover_with(Cover::Nothing);
                slides.set_outlining(!is_seen);
                self.show_deck();
            }
            "notes-page" => {
                self.end_text();
                self.cover_with(if slides.get_paging() { Cover::Nothing } else { Cover::Page });
                self.show_deck();
            }
            "reading" => {
                self.present_as(self.with_deck(|deck| deck.view.slide()), |plan| (plan.presenter, plan.is_kiosk, plan.is_windowed) = (false, false, true));
            }
            "tone" => self.use_tone(given),
            "handout-master" => self.ask_handout_master(),
            "notes-master" => self.ask_notes_master(),
            _ => return false,
        }
        true
    }

    fn use_tone(&self, label: &str) {
        let tone = Tone::ALL.iter().find(|(_, name)| *name == label).map_or(Tone::Color, |(tone, _)| *tone);
        self.with_deck(|deck| deck.view.set_tone(tone));
        self.slides_screen.painted.borrow_mut().clear();
        self.show_deck();
    }

    pub(super) fn view_rows(&self, popup: Popup) -> Vec<PopupRow> {
        if popup == Popup::SlideExports {
            return EXPORTS.iter().map(|(label, form)| choice(&self.text.t(label), Act::ExportFile, form, false)).collect();
        }
        let Some(now) = self.with_deck(|deck| deck.view.tone()).filter(|_| popup == Popup::SlideTone) else { return Vec::new() };
        Tone::ALL.iter().map(|(tone, label)| tool_row(&self.text.t(label), &format!("tone:{label}"), *tone == now)).collect()
    }

    fn direction_field(&self, is_landscape: bool) -> FormField {
        FormField { picked: i32::from(is_landscape), ..choice_field("Hướng trang", ["Dọc", "Ngang"].map(|text| SharedString::from(self.text.t(text))).to_vec()) }
    }

    fn ask_handout_master(&self) {
        let Some(now) = self.with_deck(|deck| deck.document.handout_draft()) else { return };
        let place = PER_PAGE.iter().position(|count| *count == now.per_page).unwrap_or_default();
        self.ask_form(Form {
            title: "Bản cái tài liệu phát tay".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                FormField { picked: place as i32, ..choice_field("Số trang chiếu mỗi trang", PER_PAGE.map(|count| count.to_string().into()).to_vec()) },
                self.direction_field(now.is_landscape),
                text_field("Đầu trang", &now.header),
                text_field("Chân trang", &now.footer),
                self.yes_no("Ngày", now.shows_date),
                self.yes_no("Số trang", now.shows_number),
            ],
            submit: Box::new(|_, fields| {
                let per_page = usize::try_from(fields[0].picked).ok().and_then(|at| PER_PAGE.get(at)).copied().unwrap_or(USUAL_PER_PAGE);
                let master = HandoutMaster { per_page, is_landscape: is_yes(&fields[1]), header: typed(&fields[2]), footer: typed(&fields[3]), shows_date: is_yes(&fields[4]), shows_number: is_yes(&fields[5]) };
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_handout_master(&master))))
            }),
        });
    }

    fn ask_notes_master(&self) {
        let Some(now) = self.with_deck(|deck| deck.document.notes_draft()) else { return };
        self.ask_form(Form {
            title: "Bản cái ghi chú".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                self.direction_field(now.is_landscape),
                text_field("Cỡ chữ ghi chú", &now.size.to_string()),
                text_field("Đầu trang", &now.header),
                text_field("Chân trang", &now.footer),
                self.yes_no("Ảnh trang chiếu", now.shows_slide),
                self.yes_no("Số trang", now.shows_number),
            ],
            submit: Box::new(|_, fields| {
                let master = NotesMaster { is_landscape: is_yes(&fields[0]), size: notes_size(&fields[1].value), header: typed(&fields[2]), footer: typed(&fields[3]), shows_slide: is_yes(&fields[4]), shows_number: is_yes(&fields[5]) };
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_notes_master(&master))))
            }),
        });
    }

    pub(super) fn show_views(&self) {
        let is_outlining = self.slides().get_outlining();
        let rows = self.with_deck(|deck| {
            let row = |(index, slide): (usize, office_slide::Outlined)| SlideOutline {
                number: index as i32 + 1,
                is_untitled: slide.title.is_empty(),
                title: slide.title.into(),
                body: slide.bodies.join("\n").into(),
                active: index == deck.view.slide(),
                hidden: slide.is_hidden,
            };
            if is_outlining { deck.document.outline().into_iter().enumerate().map(row).collect() } else { Vec::new() }
        });
        crate::desk::sync(&self.slides_screen.outline, rows.unwrap_or_default());
        self.show_notes_page();
    }

    fn show_notes_page(&self) {
        let slides = self.slides();
        if !slides.get_paging() {
            return slides.set_page_picture(Image::default());
        }
        let Some((master, (header, footer), slide)) = self.with_deck(|deck| (deck.document.notes_master(), deck.document.notes_edges(), deck.view.slide())) else { return };
        let shows_slide = master.as_ref().is_none_or(|master| master.shows_slide);
        slides.set_page_header(header.into());
        slides.set_page_footer(footer.into());
        slides.set_page_number(if master.as_ref().is_none_or(|master| master.shows_number) { (slide + 1).to_string() } else { String::new() }.into());
        slides.set_page_size(master.map_or(USUAL_NOTES_SIZE, |master| master.size as f32));
        slides.set_page_shows_slide(shows_slide);
        slides.set_page_picture(if shows_slide { self.page_picture(slide) } else { Image::default() });
    }

    fn page_picture(&self, slide: usize) -> Image {
        let size = (PAGE_WIDTH, PAGE_WIDTH / self.slides().get_ratio());
        let mut pictures = self.slides_screen.pictures.borrow_mut();
        let painted = self.with_type(|deck, fonts| {
            self.picture_of(size, |surface, area| paint_slide(&mut Painter { document: &deck.document, fonts, pictures: &mut pictures, surface }, slide, area))
        });
        drop(pictures);
        match painted {
            Some(Ok(picture)) => picture,
            failed => {
                self.report(failed.map(|picture| picture.map(|_| ())));
                Image::default()
            }
        }
    }
}
