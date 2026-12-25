use super::cells::within_used;
use crate::app::App;
use office_sheet::{Area, Document, SheetId};

fn same(left: char, right: char) -> bool {
    left == right || left.to_lowercase().eq(right.to_lowercase())
}

fn found_at(text: &[char], needle: &[char]) -> Option<usize> {
    text.windows(needle.len()).position(|part| part.iter().zip(needle).all(|(left, right)| same(*left, *right)))
}

fn holds(text: &str, needle: &[char]) -> bool {
    found_at(&text.chars().collect::<Vec<_>>(), needle).is_some()
}

fn replaced(text: &str, needle: &[char], with: &str) -> Option<String> {
    let letters: Vec<char> = text.chars().collect();
    let (mut output, mut rest, mut changed) = (String::new(), &letters[..], false);
    while let Some(at) = found_at(rest, needle) {
        output.extend(&rest[..at]);
        output.push_str(with);
        rest = &rest[at + needle.len()..];
        changed = true;
    }
    output.extend(rest);
    changed.then_some(output)
}

fn matches(document: &Document, sheet: &SheetId, needle: &[char]) -> Vec<(u32, u32)> {
    let Ok(data) = document.sheet(sheet) else { return Vec::new() };
    let places = data.cells.iter().flat_map(|(&row, cells)| cells.keys().map(move |&column| (row, column)));
    places.filter(|&(row, column)| holds(&document.shown_at(sheet, row, column).text, needle) || holds(&document.editable_at(sheet, row, column), needle)).collect()
}

impl App {
    fn needle(&self) -> Option<Vec<char>> {
        let needle: Vec<char> = self.sheets().get_find_text().chars().collect();
        (!needle.is_empty()).then_some(needle)
    }

    pub(super) fn find_next(&self, backwards: bool) {
        self.commit_entry();
        let Some(needle) = self.needle() else { return self.sheets().set_found("".into()) };
        let found = self.with_book(|book| {
            let places = matches(&book.document, &book.view.sheet, &needle);
            let here = book.view.picked.active;
            let index = if backwards { places.iter().rposition(|place| *place < here).or(places.len().checked_sub(1)) } else { places.iter().position(|place| *place > here).or((!places.is_empty()).then_some(0)) }?;
            let (row, column) = places[index];
            book.view.pick(&book.document, row, column);
            book.view.reveal(row, column);
            Some((index + 1, places.len()))
        });
        let text = match found.flatten() {
            Some((index, count)) => self.text.fill("Kết quả {0} trên {1}", &[&index.to_string(), &count.to_string()]),
            None => self.text.t("Không tìm thấy kết quả nào"),
        };
        self.sheets().set_found(text.into());
        self.show_place();
    }

    pub(super) fn replace(&self, all: bool) {
        self.commit_entry();
        let Some(needle) = self.needle() else { return };
        let with = self.sheets().get_replace_text();
        let count = self.edit(|document, sheet, picked| {
            let area = Area::cell(picked.active.0, picked.active.1);
            let places = if all { matches(document, sheet, &needle) } else { vec![picked.active] };
            let texts: Vec<_> = places.into_iter().filter_map(|(row, column)| Some((row, column, replaced(&document.editable_at(sheet, row, column), &needle, &with)?))).collect();
            let count = texts.len();
            if count > 0 {
                let area = within_used(document, sheet, area)?;
                document.type_all(sheet, area, texts)?;
            }
            Ok(count)
        });
        if !all {
            return self.find_next(false);
        }
        self.sheets().set_found(self.text.fill("Đã thay {0} ô", &[&count.unwrap_or_default().to_string()]).into());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replacing_ignores_case_and_keeps_the_rest() {
        let needle: Vec<char> = "ĐƠN".chars().collect();
        assert_eq!(replaced("Đơn giá, đơn vị", &needle, "x").as_deref(), Some("x giá, x vị"));
        assert_eq!(replaced("Số lượng", &needle, "x"), None);
        assert!(!holds("", &needle));
    }
}
