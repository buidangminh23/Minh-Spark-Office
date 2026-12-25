use super::tables::paragraph_text;
use crate::js::Object;
use crate::xml::Node;

fn kind(shape: &Node) -> Option<&str> {
    shape.path(&["p:nvSpPr", "p:nvPr", "p:ph"])?.attr("type")
}

pub fn read(document: Option<&Node>, footers: &mut Object) -> String {
    let shapes = document.map(|document| document.descendants("p:sp")).unwrap_or_default();
    for shape in &shapes {
        let field = match kind(shape) {
            Some("hdr") => "notesHeader",
            Some("ftr") => "notesFooter",
            _ => continue,
        };
        let text = shape.joined("a:t").trim().to_owned();
        if !text.is_empty() {
            footers.entry(field).or_insert(text.into());
        }
    }
    let Some(body) = shapes.into_iter().find(|shape| kind(shape) == Some("body")).and_then(|shape| shape.child("p:txBody")) else { return String::new() };
    let lines: Vec<String> = body.named("a:p").map(|paragraph| paragraph_text(paragraph).replace("\r\n", "\n").replace('\r', "\n")).collect();
    lines.join("\n").trim().to_owned()
}
