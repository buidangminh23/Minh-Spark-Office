use crate::error::ExcelError;
use crate::styles::Font;
use crate::xml::{self, broken, local_name, Element};
use quick_xml::events::Event;
use quick_xml::Reader;
use unicode_normalization::UnicodeNormalization;

#[derive(Clone, Debug)]
pub struct Run {
    pub text: String,
    pub font: Option<Font>,
}

#[derive(Clone, Debug, Default)]
pub struct Text {
    pub plain: Box<str>,
    pub runs: Vec<Run>,
}

pub fn unescaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find("_x") {
        out.push_str(&rest[..at]);
        let code = rest.get(at + 2..at + 6).filter(|code| rest[at + 6..].starts_with('_') && code.bytes().all(|byte| matches!(byte, b'0'..=b'9' | b'A'..=b'F')));
        match code.and_then(|code| u32::from_str_radix(code, 16).ok()).and_then(char::from_u32) {
            Some(letter) => {
                out.push(letter);
                rest = &rest[at + 7..];
            }
            None => {
                out.push_str("_x");
                rest = &rest[at + 2..];
            }
        }
    }
    out.push_str(rest);
    out.replace("\r\n", "\n").nfc().collect()
}

impl Text {
    pub fn read(item: &Element) -> Self {
        let words = |element: &Element| unescaped(&element.children("t").map(|text| text.text.as_str()).collect::<String>());
        let runs: Vec<Run> = item.children("r").map(|run| Run { text: words(run), font: run.child("rPr").cloned().map(Font::new) }).collect();
        let plain = if runs.is_empty() { words(item) } else { runs.iter().map(|run| run.text.as_str()).collect() };
        Self { plain: plain.into(), runs }
    }
}

pub fn shared(source: &str) -> Result<Vec<Text>, ExcelError> {
    let mut reader = Reader::from_str(source);
    let mut found = Vec::new();
    let mut start = None;
    loop {
        let before = reader.buffer_position() as usize;
        match reader.read_event().map_err(broken)? {
            Event::Start(tag) if local_name(tag.name().as_ref()) == "si" => start = Some(before),
            Event::Empty(tag) if local_name(tag.name().as_ref()) == "si" => found.push(Text::default()),
            Event::End(tag) if local_name(tag.name().as_ref()) == "si" => {
                let from = start.take().ok_or_else(|| broken("a shared text ends before it starts"))?;
                found.push(Text::read(&xml::parse(&source[from..reader.buffer_position() as usize])?));
            }
            Event::Eof => return Ok(found),
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_texts_keep_their_runs_and_drop_phonetic_hints() {
        let source = "<sst><si><t xml:space=\"preserve\"> Tổng &amp; cộng_x000A_2 </t></si><si/><si><r><t>Đậm</t></r><r><rPr><b/></rPr><t> nhạt</t></r><rPh sb=\"0\" eb=\"1\"><t>x</t></rPh></si></sst>";
        let found = shared(source).unwrap();
        assert_eq!(found.iter().map(|text| &*text.plain).collect::<Vec<_>>(), [" Tổng & cộng\n2 ", "", "Đậm nhạt"]);
        assert_eq!(found[2].runs.len(), 2);
    }

    #[test]
    fn only_escaped_letters_are_decoded() {
        assert_eq!(unescaped("a_x0041_b_x00zz_c_x"), "aAb_x00zz_c_x");
    }
}
