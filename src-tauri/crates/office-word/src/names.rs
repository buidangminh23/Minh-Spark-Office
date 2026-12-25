const MAIN: &str = "http://schemas.openxmlformats.org/";
const PURL: &str = "http://purl.oclc.org/ooxml/";

pub const NAMESPACES: [(&str, &str); 26] = [
    ("w", "http://schemas.openxmlformats.org/wordprocessingml/2006/main"),
    ("r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"),
    ("wp", "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"),
    ("a", "http://schemas.openxmlformats.org/drawingml/2006/main"),
    ("pic", "http://schemas.openxmlformats.org/drawingml/2006/picture"),
    ("c", "http://schemas.openxmlformats.org/drawingml/2006/chart"),
    ("dgm", "http://schemas.openxmlformats.org/drawingml/2006/diagram"),
    ("m", "http://schemas.openxmlformats.org/officeDocument/2006/math"),
    ("v", "urn:schemas-microsoft-com:vml"),
    ("o", "urn:schemas-microsoft-com:office:office"),
    ("w10", "urn:schemas-microsoft-com:office:word"),
    ("mc", "http://schemas.openxmlformats.org/markup-compatibility/2006"),
    ("wps", "http://schemas.microsoft.com/office/word/2010/wordprocessingShape"),
    ("wpg", "http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"),
    ("wpc", "http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas"),
    ("wpi", "http://schemas.microsoft.com/office/word/2010/wordprocessingInk"),
    ("wne", "http://schemas.microsoft.com/office/word/2006/wordml"),
    ("w14", "http://schemas.microsoft.com/office/word/2010/wordml"),
    ("w15", "http://schemas.microsoft.com/office/word/2012/wordml"),
    ("wp14", "http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing"),
    ("w16", "http://schemas.microsoft.com/office/word/2018/wordml"),
    ("w16cid", "http://schemas.microsoft.com/office/word/2016/wordml/cid"),
    ("w16cex", "http://schemas.microsoft.com/office/word/2018/wordml/cex"),
    ("w16se", "http://schemas.microsoft.com/office/word/2015/wordml/symex"),
    ("w16sdtdh", "http://schemas.microsoft.com/office/word/2020/wordml/sdtdatahash"),
    ("dsp", "http://schemas.microsoft.com/office/drawing/2008/diagram"),
];

const STRICT: [(&str, &str); 8] = [
    ("w", "wordprocessingml/main"),
    ("r", "officeDocument/relationships"),
    ("wp", "drawingml/wordprocessingDrawing"),
    ("a", "drawingml/main"),
    ("pic", "drawingml/picture"),
    ("c", "drawingml/chart"),
    ("dgm", "drawingml/diagram"),
    ("m", "officeDocument/math"),
];

pub fn known_prefix(uri: &str) -> Option<&'static str> {
    if let Some(strict) = uri.strip_prefix(PURL) {
        return STRICT.iter().find(|entry| entry.1 == strict).map(|entry| entry.0);
    }
    NAMESPACES.iter().find(|entry| entry.1 == uri).map(|entry| entry.0)
}

pub fn is_strict(uri: &str) -> bool {
    uri.starts_with(PURL)
}

pub fn namespace(prefix: &str) -> &'static str {
    NAMESPACES.iter().find(|entry| entry.0 == prefix).map_or("", |entry| entry.1)
}

pub fn relationship(kind: &str) -> String {
    format!("{MAIN}officeDocument/2006/relationships/{kind}")
}
