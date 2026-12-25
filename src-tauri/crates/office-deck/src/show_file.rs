use crate::error::DeckError;
use crate::package::{Package, CONTENT_TYPES};

const SHOW: &str = "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml";
const OTHERS: [&str; 2] = ["application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml", "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml"];

pub fn as_show(file: &[u8]) -> Result<Vec<u8>, DeckError> {
    let mut package = Package::open(file)?;
    let types = package.text(CONTENT_TYPES).ok_or_else(|| DeckError::Damaged(CONTENT_TYPES.to_owned()))?;
    let types = OTHERS.iter().fold(types, |types, kind| types.replace(kind, SHOW));
    if !types.contains(SHOW) {
        return Err(DeckError::Damaged(CONTENT_TYPES.to_owned()));
    }
    package.put(CONTENT_TYPES, types);
    package.save()
}

#[cfg(test)]
mod tests {
    use super::*;

    const DECK: &str = r##"{"kind":"slide","presentation":{"aspectRatio":"16:9","themeId":"office-classic","slides":[{"id":"s","layout":"blank","background":{"type":"solid","value":"#FFFFFF"},"elements":[]}]}}"##;

    #[test]
    fn a_show_file_differs_only_in_its_type() {
        let deck = crate::write(DECK.as_bytes(), "Mẫu", None).unwrap();
        let show = as_show(&deck).unwrap();
        let (before, after) = (Package::open(&deck).unwrap(), Package::open(&show).unwrap());
        assert!(after.text(CONTENT_TYPES).unwrap().contains(SHOW) && !after.text(CONTENT_TYPES).unwrap().contains(OTHERS[0]));
        assert!(before.paths().eq(after.paths()));
        assert!(before.paths().filter(|path| *path != CONTENT_TYPES).all(|path| before.bytes(path) == after.bytes(path)));
        assert!(crate::read(&show, "Mẫu.ppsx").is_ok());
        assert_eq!(as_show(&show).unwrap(), show);
    }

    #[test]
    fn a_file_that_is_not_a_deck_is_refused() {
        let mut other = Package::default();
        other.put(CONTENT_TYPES, "<Types/>");
        assert!(as_show(&other.save().unwrap()).is_err() && as_show(b"x").is_err());
    }
}
