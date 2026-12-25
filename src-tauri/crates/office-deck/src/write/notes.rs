use super::page::Page;
use super::run::Look;
use super::slide::{NAMESPACES, SAME_COLORS, TREE};
use super::text::number_field;
use crate::js::{Lookup, Object};
use crate::rels::HEADER;
use crate::xml::escape;

const LOCKED: &str = "<p:cNvSpPr><a:spLocks noGrp=\"1\"/></p:cNvSpPr>";

fn footers(presentation: &Object) -> [Option<&str>; 2] {
    let own = |name: &str, key: &str| presentation.part("notesMaster").and_then(|notes| notes.filled(name)).or_else(|| presentation.part("headerFooter")?.filled(key));
    [own("header", "notesHeader"), own("footer", "notesFooter")]
}

fn shape(id: usize, name: &str, placeholder: &str, paragraphs: &str) -> String {
    format!("<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{name} {id}\"/>{LOCKED}<p:nvPr><p:ph {placeholder}/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>{paragraphs}</p:txBody></p:sp>")
}

fn paragraph(text: &str) -> String {
    let run = if text.is_empty() { String::new() } else { format!("<a:r><a:rPr lang=\"vi-VN\" dirty=\"0\"/><a:t>{}</a:t></a:r>", escape(text)) };
    format!("<a:p>{run}<a:endParaRPr lang=\"vi-VN\" dirty=\"0\"/></a:p>")
}

impl Page<'_> {
    pub fn notes_xml(&self) -> Option<String> {
        let [header, footer] = footers(self.deck.presentation);
        let notes = self.slide.text("notes").unwrap_or_default().replace("\r\n", "\n").replace('\r', "\n");
        if notes.is_empty() && header.is_none() && footer.is_none() {
            return None;
        }
        let picture = "<p:sp><p:nvSpPr><p:cNvPr id=\"2\" name=\"Slide Image Placeholder 2\"/><p:cNvSpPr><a:spLocks noGrp=\"1\" noRot=\"1\" noChangeAspect=\"1\"/></p:cNvSpPr><p:nvPr><p:ph type=\"sldImg\"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>".to_owned();
        let mut shapes = picture + &shape(3, "Notes Placeholder", "type=\"body\" idx=\"1\"", &notes.split('\n').map(paragraph).collect::<String>());
        shapes += &header.map(|text| shape(4, "Header Placeholder", "type=\"hdr\" sz=\"quarter\"", &paragraph(text))).unwrap_or_default();
        shapes += &footer.map(|text| shape(5, "Footer Placeholder", "type=\"ftr\" sz=\"quarter\" idx=\"4\"", &paragraph(text))).unwrap_or_default();
        let number = number_field(&Look::plain("000000", 12.0), &self.number().to_string());
        shapes += &shape(6, "Slide Number Placeholder", "type=\"sldNum\" sz=\"quarter\" idx=\"5\"", &format!("<a:p>{number}</a:p>"));
        Some(format!("{HEADER}<p:notes {NAMESPACES}><p:cSld><p:spTree>{TREE}{shapes}</p:spTree></p:cSld>{SAME_COLORS}</p:notes>"))
    }
}
