use crate::document::{Document, Opened};
use crate::element::ElementId;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::{ImageFormat, Rgba, RgbaImage};
use std::io::Cursor;

pub const DECK: &str = concat!(
    r##"{"kind":"slide","presentation":{"aspectRatio":"16:9","themeId":"office-classic","title":"Kế hoạch quý IV","author":"Nguyễn Văn A","futureSetting":{"depth":1.50,"list":[1e3,-0,"á\u0301"]},"##,
    r##""sections":[{"id":"s1","name":"Mở đầu"}],"slides":[{"id":"slide-1","layout":"title","background":{"type":"solid","value":"#FFFFFF","extra":true},"elements":["##,
    r##"{"id":"a","type":"text","x":10,"y":10,"width":40.0,"height":20,"text":"Xem trang chủ nhé","fontSize":24,"color":"#112233","textLinks":[{"start":4,"text":"trang chủ","url":"https://example.com","tooltip":"mở"}],"animations":[{"id":"a-fx0","type":"fade","triggerElementId":"b","duration":0.50}],"unknownField":{"x":[1,2,{"y":null}]}},"##,
    r##"{"id":"b","type":"shape","shapeType":"rectangle","x":60,"y":20,"width":20,"height":30,"fill":"#0000FF","stroke":"transparent","groupId":"g","zIndex":12,"morphKey":"m-1"},"##,
    r##"{"id":"c","type":"shape","shapeType":"circle","x":82,"y":20,"width":10,"height":10,"fill":"#00FF00","groupId":"g"},"##,
    r##"{"id":"d","type":"table","x":10,"y":60,"width":40,"height":30,"tableRows":2,"tableCols":2,"tableData":[["Tên","Số"],["A","12"]],"tableHeaderRow":true},"##,
    r##"{"id":"e","type":"chart","x":1,"y":1,"width":5,"height":5,"hidden":true,"chartCategories":[],"chartSeries":[]}],"##,
    r##""notes":"Nhắc khách mời\nđọc tài liệu","transition":{"type":"morph","duration":0.70,"easing":"in"},"comments":[{"id":"k","elementId":"a","text":"?","replies":[{"id":"r"}]}],"rehearsal":12.340},"##,
    r##"{"id":"slide-2","layout":"blank","background":{"type":"gradient","value":"linear-gradient(90deg, #FF0000 0%, #0000FF 100%)"},"elements":[],"notes":""}],"watermark":{"enabled":false,"text":"MẪU"}},"comments":[{"id":"z"}],"savedBy":"web"}"##
);

pub fn open(json: &str) -> Document {
    match Document::open(json.as_bytes()).unwrap() {
        Opened::Ready(document) => *document,
        Opened::NeedsFullEditor(missing) => panic!("{missing:?}"),
    }
}

pub fn deck() -> Document {
    open(DECK)
}

pub fn text_of(document: &Document) -> String {
    String::from_utf8(document.bytes().unwrap()).unwrap()
}

pub fn ids(names: &[&str]) -> Vec<ElementId> {
    names.iter().map(|name| ElementId::from(*name)).collect()
}

pub fn single(elements: &str) -> String {
    format!(r##"{{"kind":"slide","presentation":{{"aspectRatio":"16:9","themeId":"office-classic","slides":[{{"id":"s","layout":"blank","background":{{"type":"solid","value":"#FFFFFF"}},"elements":[{elements}]}}]}}}}"##)
}

pub fn picture(width: u32, height: u32, color: impl Fn(u32, u32) -> [u8; 4]) -> String {
    let image = RgbaImage::from_fn(width, height, |x, y| Rgba(color(x, y)));
    let mut bytes = Cursor::new(Vec::new());
    image.write_to(&mut bytes, ImageFormat::Png).unwrap();
    format!("data:image/png;base64,{}", STANDARD.encode(bytes.into_inner()))
}
