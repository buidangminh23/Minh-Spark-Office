use super::xml::HEADER;
use super::Part;

const SCHEMA: &str = "http://schemas.microsoft.com/xps/2005/06";
const RELATIONS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const TYPES: [(&str, &str); 5] = [
    ("rels", "application/vnd.openxmlformats-package.relationships+xml"),
    ("fdseq", "application/vnd.ms-package.xps-fixeddocumentsequence+xml"),
    ("fdoc", "application/vnd.ms-package.xps-fixeddocument+xml"),
    ("fpage", "application/vnd.ms-package.xps-fixedpage+xml"),
    ("jpeg", "image/jpeg"),
];

pub struct PagePicture {
    pub jpeg: Vec<u8>,
    pub pixels: (u32, u32),
}

fn relation(kind: &str, target: &str) -> String {
    format!("{HEADER}<Relationships xmlns=\"{RELATIONS}\"><Relationship Id=\"R1\" Type=\"{SCHEMA}/{kind}\" Target=\"{target}\"/></Relationships>")
}

fn page(number: usize, (width, height): (f32, f32), (across, down): (u32, u32)) -> String {
    format!("<FixedPage xmlns=\"{SCHEMA}\" xml:lang=\"vi-VN\" Width=\"{width}\" Height=\"{height}\"><Path Data=\"M0,0 L{width},0 {width},{height} 0,{height} Z\"><Path.Fill><ImageBrush ImageSource=\"/Documents/1/Resources/Images/{number}.jpeg\" Viewbox=\"0,0,{across},{down}\" ViewboxUnits=\"Absolute\" Viewport=\"0,0,{width},{height}\" ViewportUnits=\"Absolute\" TileMode=\"None\"/></Path.Fill></Path></FixedPage>")
}

pub fn xps(pages: Vec<PagePicture>, size: (f32, f32)) -> Vec<Part> {
    let types: String = TYPES.iter().map(|(ending, kind)| format!("<Default Extension=\"{ending}\" ContentType=\"{kind}\"/>")).collect();
    let links: String = (1..=pages.len()).map(|number| format!("<PageContent Source=\"/Documents/1/Pages/{number}.fpage\"/>")).collect();
    let mut parts = vec![
        ("[Content_Types].xml".to_owned(), format!("{HEADER}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">{types}</Types>").into_bytes()),
        ("_rels/.rels".to_owned(), relation("fixedrepresentation", "/FixedDocSeq.fdseq").into_bytes()),
        ("FixedDocSeq.fdseq".to_owned(), format!("<FixedDocumentSequence xmlns=\"{SCHEMA}\"><DocumentReference Source=\"/Documents/1/FixedDoc.fdoc\"/></FixedDocumentSequence>").into_bytes()),
        ("Documents/1/FixedDoc.fdoc".to_owned(), format!("<FixedDocument xmlns=\"{SCHEMA}\">{links}</FixedDocument>").into_bytes()),
    ];
    for (picture, number) in pages.into_iter().zip(1..) {
        let image = format!("Documents/1/Resources/Images/{number}.jpeg");
        parts.push((format!("Documents/1/Pages/{number}.fpage"), page(number, size, picture.pixels).into_bytes()));
        parts.push((format!("Documents/1/Pages/_rels/{number}.fpage.rels"), relation("required-resource", &format!("/{image}")).into_bytes()));
        parts.push((image, picture.jpeg));
    }
    parts
}
