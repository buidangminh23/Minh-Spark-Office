use crate::app::App;
use office_doc::{Query, Selection};

impl App {
    fn doc_query(&self) -> Query {
        let docs = self.docs();
        Query { text: docs.get_find_text().into(), match_accents: true, match_case: docs.get_find_case(), whole_words: docs.get_find_words(), pattern: docs.get_find_pattern() }
    }

    pub(super) fn find_in_doc(&self, backwards: bool) {
        let query = self.doc_query();
        let found = self.with_page(|writing, fonts| {
            let places = writing.document.find(&query);
            let here = writing.document.selection().clone();
            let index = next_place(&places, &here, backwards);
            if let Some(index) = index {
                writing.document.select(places[index].clone());
            }
            let count = places.len();
            writing.view.set_marks(places, index);
            writing.view.reveal(&writing.document, fonts);
            index.map(|index| (index + 1, count))
        });
        let margins = self.with_writing(|writing| writing.document.found_in_margins(&query)).unwrap_or_default();
        let text = match found.flatten() {
            _ if query.text.is_empty() => String::new(),
            _ if query.is_broken() => self.text.t("Biểu thức lỗi"),
            None if margins > 0 => self.text.fill("{0} kết quả ở đầu trang và chân trang", &[&margins.to_string()]),
            Some((index, count)) => self.text.fill("Kết quả {0} trên {1}", &[&index.to_string(), &count.to_string()]),
            None => self.text.t("Không tìm thấy kết quả nào"),
        };
        self.docs().set_found(text.into());
        self.show_writing();
    }

    pub(super) fn replace_in_doc(&self, all: bool) {
        let query = self.doc_query();
        if query.text.is_empty() {
            return;
        }
        let with = self.docs().get_replace_text();
        if all {
            let mut count = 0;
            self.change_doc(|document| count = document.replace_all(&query, &with));
            self.with_writing(|writing| writing.view.set_marks(Vec::new(), None));
            self.docs().set_found(self.text.fill("Đã thay {0} chỗ", &[&count.to_string()]).into());
            return self.show_writing();
        }
        self.change_doc(|document| {
            let here = document.selection().clone();
            document.replace_found(&query, &here, &with);
        });
        self.find_in_doc(false);
    }

    pub(super) fn open_find(&self) {
        let picked = self.with_writing(|writing| writing.document.selected_text()).unwrap_or_default();
        if !picked.is_empty() && !picked.contains('\n') {
            self.docs().set_find_text(picked.into());
        }
        self.docs().set_finding(true);
    }

    pub(super) fn close_find(&self) {
        self.docs().set_finding(false);
        self.docs().set_found("".into());
        self.look_at_doc(|writing, _| writing.view.set_marks(Vec::new(), None));
    }
}

fn next_place(places: &[Selection], here: &Selection, backwards: bool) -> Option<usize> {
    let (start, end) = here.ordered();
    if backwards {
        return places.iter().rposition(|place| place.anchor < *start).or(places.len().checked_sub(1));
    }
    places.iter().position(|place| place.anchor >= *end).or((!places.is_empty()).then_some(0))
}
