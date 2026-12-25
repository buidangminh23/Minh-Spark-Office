use super::paint::is_drawable;
use crate::html;

pub(super) const HEADER: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>";

pub(super) fn escaped(text: &str) -> String {
    html::escaped(&text.chars().filter(|letter| is_drawable(*letter)).collect::<String>())
}
