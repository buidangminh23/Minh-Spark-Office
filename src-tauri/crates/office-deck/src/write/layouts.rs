use super::place::Place;
use super::shapes::preset;

const EMU_PER_POINT: f64 = 12_700.0;
const TITLE: &str = "Bấm để sửa kiểu tiêu đề";
const BODY: &str = "Bấm để sửa kiểu chữ";
const NUMBER: &str = "<a:fld id=\"{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}\" type=\"slidenum\"><a:rPr lang=\"vi-VN\"/><a:t>‹#›</a:t></a:fld>";

pub struct Hole {
    placeholder: &'static str,
    label: &'static str,
    area: [f64; 4],
    style: &'static str,
}

pub struct Layout {
    pub id: &'static str,
    pub kind: &'static str,
    pub name: &'static str,
    holes: &'static [Hole],
}

const CENTRED_TITLE: &str = "<a:lvl1pPr algn=\"ctr\"><a:defRPr sz=\"6000\"/></a:lvl1pPr>";
const SUBTITLE: &str = "<a:lvl1pPr marL=\"0\" indent=\"0\" algn=\"ctr\"><a:buNone/><a:defRPr sz=\"2400\"/></a:lvl1pPr>";
const PLAIN: &str = "<a:lvl1pPr marL=\"0\" indent=\"0\"><a:buNone/><a:defRPr sz=\"2400\"/></a:lvl1pPr>";
const HEADING: &str = "<a:lvl1pPr marL=\"0\" indent=\"0\"><a:buNone/><a:defRPr sz=\"2400\" b=\"1\"/></a:lvl1pPr>";
const CAPTION: &str = "<a:lvl1pPr marL=\"0\" indent=\"0\"><a:buNone/><a:defRPr sz=\"1600\"/></a:lvl1pPr>";
const BIG: &str = "<a:lvl1pPr><a:defRPr sz=\"6000\"/></a:lvl1pPr>";
const MEDIUM: &str = "<a:lvl1pPr><a:defRPr sz=\"3200\"/></a:lvl1pPr>";
const TITLE_AREA: [f64; 4] = [0.06875, 0.05324, 0.8625, 0.19329];
const BODY_AREA: [f64; 4] = [0.06875, 0.26621, 0.8625, 0.63449];

const fn hole(placeholder: &'static str, label: &'static str, area: [f64; 4], style: &'static str) -> Hole {
    Hole { placeholder, label, area, style }
}

pub const LAYOUTS: [Layout; 9] = [
    Layout {
        id: "title",
        kind: "title",
        name: "Trang tiêu đề",
        holes: &[
            hole("type=\"ctrTitle\"", TITLE, [0.125, 0.16366, 0.75, 0.34815], CENTRED_TITLE),
            hole("type=\"subTitle\" idx=\"1\"", BODY, [0.125, 0.52523, 0.75, 0.24143], SUBTITLE),
        ],
    },
    Layout { id: "title-content", kind: "obj", name: "Tiêu đề và nội dung", holes: &[hole("type=\"title\"", TITLE, TITLE_AREA, ""), hole("idx=\"1\"", BODY, BODY_AREA, "")] },
    Layout {
        id: "section",
        kind: "secHead",
        name: "Đầu mục",
        holes: &[hole("type=\"title\"", TITLE, [0.06823, 0.2493, 0.8625, 0.41597], BIG), hole("type=\"body\" idx=\"1\"", BODY, [0.06823, 0.66921, 0.8625, 0.21875], PLAIN)],
    },
    Layout {
        id: "two-content",
        kind: "twoObj",
        name: "Hai nội dung",
        holes: &[
            hole("type=\"title\"", TITLE, TITLE_AREA, ""),
            hole("sz=\"half\" idx=\"1\"", BODY, [0.06875, 0.26621, 0.425, 0.63449], ""),
            hole("sz=\"half\" idx=\"2\"", BODY, [0.50625, 0.26621, 0.425, 0.63449], ""),
        ],
    },
    Layout {
        id: "comparison",
        kind: "twoTxTwoObj",
        name: "So sánh",
        holes: &[
            hole("type=\"title\"", TITLE, [0.07005, 0.05324, 0.8625, 0.19329], ""),
            hole("type=\"body\" idx=\"1\"", BODY, [0.07005, 0.24514, 0.42305, 0.12014], HEADING),
            hole("sz=\"half\" idx=\"2\"", BODY, [0.07005, 0.36528, 0.42305, 0.53727], ""),
            hole("type=\"body\" sz=\"quarter\" idx=\"3\"", BODY, [0.50625, 0.24514, 0.42513, 0.12014], HEADING),
            hole("sz=\"quarter\" idx=\"4\"", BODY, [0.50625, 0.36528, 0.42513, 0.53727], ""),
        ],
    },
    Layout { id: "title-only", kind: "titleOnly", name: "Chỉ tiêu đề", holes: &[hole("type=\"title\"", TITLE, TITLE_AREA, "")] },
    Layout { id: "blank", kind: "blank", name: "Trống", holes: &[] },
    Layout {
        id: "content-caption",
        kind: "objTx",
        name: "Nội dung có chú thích",
        holes: &[
            hole("type=\"title\"", TITLE, [0.07005, 0.06667, 0.3226, 0.23333], MEDIUM),
            hole("idx=\"1\"", BODY, [0.42513, 0.14398, 0.50625, 0.71065], ""),
            hole("type=\"body\" sz=\"half\" idx=\"2\"", BODY, [0.07005, 0.3, 0.3226, 0.55579], CAPTION),
        ],
    },
    Layout {
        id: "picture-caption",
        kind: "picTx",
        name: "Ảnh có chú thích",
        holes: &[
            hole("type=\"title\"", TITLE, [0.07005, 0.06667, 0.3226, 0.23333], MEDIUM),
            hole("type=\"pic\" idx=\"1\"", "Bấm biểu tượng để thêm ảnh", [0.42513, 0.14398, 0.50625, 0.71065], PLAIN),
            hole("type=\"body\" sz=\"half\" idx=\"2\"", BODY, [0.07005, 0.3, 0.3226, 0.55579], CAPTION),
        ],
    },
];

pub fn part_of(id: Option<&str>) -> String {
    let position = LAYOUTS.iter().position(|layout| Some(layout.id) == id).or_else(|| LAYOUTS.iter().position(|layout| layout.id == "blank"));
    format!("slideLayout{}.xml", position.unwrap_or(0) + 1)
}

struct Box<'t> {
    id: usize,
    name: &'t str,
    placeholder: String,
    place: Option<Place>,
    body: String,
}

impl Box<'_> {
    fn xml(&self) -> String {
        let frame = self.place.map(|place| place.xfrm("a:xfrm") + &preset("rect")).unwrap_or_default();
        format!("<p:sp><p:nvSpPr><p:cNvPr id=\"{id}\" name=\"{} {id}\"/><p:cNvSpPr><a:spLocks noGrp=\"1\"/></p:cNvSpPr><p:nvPr><p:ph {}/></p:nvPr></p:nvSpPr><p:spPr>{frame}</p:spPr><p:txBody>{}</p:txBody></p:sp>", self.name, self.placeholder, self.body, id = self.id)
    }
}

fn area([x, y, w, h]: [f64; 4], size: [i64; 2]) -> Place {
    let [width, height] = size.map(|side| side as f64 / EMU_PER_POINT);
    Place::at(x * width, y * height, w * width, h * height)
}

fn prompt(text: &str) -> String {
    format!("<a:p><a:r><a:rPr lang=\"vi-VN\"/><a:t>{text}</a:t></a:r><a:endParaRPr lang=\"vi-VN\"/></a:p>")
}

fn footers(size: [i64; 2], first_id: usize, on_master: bool) -> String {
    let rows = [("Date Placeholder", "type=\"dt\" sz=\"half\"", 0.04, "l"), ("Footer Placeholder", "type=\"ftr\" sz=\"quarter\"", 0.35, "ctr"), ("Slide Number Placeholder", "type=\"sldNum\" sz=\"quarter\"", 0.66, "r")];
    rows.iter().enumerate().map(|(index, (name, kind, x, align))| {
        let field = if index == 2 { NUMBER } else { "" };
        let style = format!("<a:bodyPr lIns=\"0\" tIns=\"0\" rIns=\"0\" bIns=\"0\" anchor=\"ctr\"/><a:lstStyle><a:lvl1pPr algn=\"{align}\"><a:defRPr sz=\"1000\"><a:solidFill><a:srgbClr val=\"64748B\"/></a:solidFill></a:defRPr></a:lvl1pPr></a:lstStyle>");
        let style = if on_master { style } else { "<a:bodyPr/><a:lstStyle/>".to_owned() };
        Box {
            id: first_id + index,
            name,
            placeholder: format!("{kind} idx=\"{}\"", index + if on_master { 2 } else { 10 }),
            place: on_master.then(|| area([*x, 0.94, 0.3, 0.05], size)),
            body: format!("{style}<a:p>{field}<a:endParaRPr lang=\"vi-VN\"/></a:p>"),
        }.xml()
    }).collect()
}

pub fn layout_shapes(layout: &Layout, size: [i64; 2]) -> String {
    let holes: String = layout.holes.iter().enumerate().map(|(index, hole)| Box {
        id: index + 2,
        name: if hole.label == TITLE { "Title" } else { "Content Placeholder" },
        placeholder: hole.placeholder.to_owned(),
        place: Some(area(hole.area, size)),
        body: format!("<a:bodyPr/><a:lstStyle>{}</a:lstStyle>{}", hole.style, prompt(hole.label)),
    }.xml()).collect();
    holes + &footers(size, layout.holes.len() + 2, false)
}

pub fn master_shapes(size: [i64; 2]) -> String {
    let title = Box { id: 2, name: "Title Placeholder", placeholder: "type=\"title\"".to_owned(), place: Some(area(TITLE_AREA, size)), body: format!("<a:bodyPr vert=\"horz\" anchor=\"ctr\"><a:normAutofit/></a:bodyPr><a:lstStyle/>{}", prompt(TITLE)) };
    let body = Box { id: 3, name: "Text Placeholder", placeholder: "type=\"body\" idx=\"1\"".to_owned(), place: Some(area(BODY_AREA, size)), body: format!("<a:bodyPr vert=\"horz\"><a:normAutofit/></a:bodyPr><a:lstStyle/>{}", prompt(BODY)) };
    title.xml() + &body.xml() + &footers(size, 4, true)
}

pub fn notes_shapes() -> String {
    const EDGE: f64 = 305.88;
    const BOTTOM: f64 = 683.875;
    let corner = |x: f64, y: f64| Some(Place::at(x, y, 234.0, 36.125));
    let small = |align: &str, content: &str| format!("<a:bodyPr/><a:lstStyle><a:lvl1pPr algn=\"{align}\"><a:defRPr sz=\"1200\"/></a:lvl1pPr></a:lstStyle><a:p>{content}<a:endParaRPr lang=\"vi-VN\"/></a:p>");
    let named = |id, name, placeholder: &str, place, body| Box { id, name, placeholder: placeholder.to_owned(), place, body }.xml();
    let picture = format!("<p:sp><p:nvSpPr><p:cNvPr id=\"4\" name=\"Slide Image Placeholder 4\"/><p:cNvSpPr><a:spLocks noGrp=\"1\" noRot=\"1\" noChangeAspect=\"1\"/></p:cNvSpPr><p:nvPr><p:ph type=\"sldImg\" idx=\"2\"/></p:nvPr></p:nvSpPr><p:spPr>{}{}<a:noFill/><a:ln w=\"12700\"><a:solidFill><a:prstClr val=\"black\"/></a:solidFill></a:ln></p:spPr></p:sp>", Place::at(54.0, 90.0, 432.0, 243.0).xfrm("a:xfrm"), preset("rect"));
    named(2, "Header Placeholder", "type=\"hdr\" sz=\"quarter\"", corner(0.0, 0.0), small("l", ""))
        + &named(3, "Date Placeholder", "type=\"dt\" idx=\"1\"", corner(EDGE, 0.0), small("r", ""))
        + &picture
        + &named(5, "Notes Placeholder", "type=\"body\" sz=\"quarter\" idx=\"3\"", Some(Place::at(54.0, 346.5, 432.0, 283.5)), format!("<a:bodyPr/><a:lstStyle/>{}", prompt(BODY)))
        + &named(6, "Footer Placeholder", "type=\"ftr\" sz=\"quarter\" idx=\"4\"", corner(0.0, BOTTOM), small("l", ""))
        + &named(7, "Slide Number Placeholder", "type=\"sldNum\" sz=\"quarter\" idx=\"5\"", corner(EDGE, BOTTOM), small("r", NUMBER))
}
