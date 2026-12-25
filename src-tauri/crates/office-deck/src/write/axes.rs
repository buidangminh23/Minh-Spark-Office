use crate::js::{self, Lookup, Object};
use crate::xml::escape;

const AXIS_LINE: &str = "888888";
const GRID_LINE: &str = "D9D9D9";
const LABEL_SIZE: u32 = 1200;

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    Category,
    Value,
}

pub struct Axis<'a> {
    pub kind: Kind,
    pub id: u32,
    pub crosses: u32,
    pub side: &'static str,
    pub settings: Option<&'a Object>,
    pub grid: bool,
    pub hidden: bool,
    pub between: &'static str,
}

fn look(tag: &str, size: u32) -> String {
    format!("<a:{tag} sz=\"{size}\" b=\"0\"><a:solidFill><a:srgbClr val=\"000000\"/></a:solidFill><a:latin typeface=\"Segoe UI\"/></a:{tag}>")
}

pub fn labels() -> String {
    format!("<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr>{}</a:pPr><a:endParaRPr lang=\"vi-VN\"/></a:p></c:txPr>", look("defRPr", LABEL_SIZE))
}

pub fn title(text: &str, size: u32) -> String {
    format!("<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr>{}</a:pPr><a:r>{}<a:t>{}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val=\"0\"/></c:title>", look("defRPr", size), look("rPr", size), escape(text))
}

fn line(color: &str) -> String {
    format!("<c:spPr><a:ln w=\"9525\" cap=\"flat\"><a:solidFill><a:srgbClr val=\"{color}\"/></a:solidFill><a:prstDash val=\"solid\"/><a:round/></a:ln></c:spPr>")
}

impl Axis<'_> {
    fn number(&self, name: &str) -> Option<String> {
        self.settings?.float(name).filter(|value| value.is_finite()).map(js::text_of)
    }

    fn limit(&self, name: &str) -> String {
        self.number(name).map(|value| format!("<c:{name} val=\"{value}\"/>")).unwrap_or_default()
    }

    fn tail(&self) -> String {
        if self.kind == Kind::Category {
            return "<c:auto val=\"1\"/><c:lblAlgn val=\"ctr\"/><c:lblOffset val=\"100\"/><c:noMultiLvlLbl val=\"1\"/>".to_owned();
        }
        let unit = self.number("majorUnit").filter(|unit| !unit.starts_with('-') && unit != "0");
        format!("<c:crossBetween val=\"{}\"/>{}", self.between, unit.map(|unit| format!("<c:majorUnit val=\"{unit}\"/>")).unwrap_or_default())
    }

    pub fn xml(&self) -> String {
        let tag = if self.kind == Kind::Category { "c:catAx" } else { "c:valAx" };
        let grid = self.settings.and_then(|settings| settings.get("gridLines")?.as_bool()).unwrap_or(self.grid);
        let grid = if grid { format!("<c:majorGridlines>{}</c:majorGridlines>", line(GRID_LINE)) } else { String::new() };
        let heading = self.settings.and_then(|settings| settings.filled("title")).map(|text| title(text, LABEL_SIZE)).unwrap_or_default();
        let places = if self.kind == Kind::Category { "low" } else { "nextTo" };
        let crossing = if matches!(self.side, "r" | "t") { "max" } else { "autoZero" };
        format!(
            "<{tag}><c:axId val=\"{}\"/><c:scaling><c:orientation val=\"minMax\"/>{}{}</c:scaling><c:delete val=\"{}\"/><c:axPos val=\"{}\"/>{grid}{heading}<c:numFmt formatCode=\"General\" sourceLinked=\"0\"/><c:majorTickMark val=\"out\"/><c:minorTickMark val=\"none\"/><c:tickLblPos val=\"{places}\"/>{}{}<c:crossAx val=\"{}\"/><c:crosses val=\"{crossing}\"/>{}</{tag}>",
            self.id,
            self.limit("max"),
            self.limit("min"),
            u8::from(self.hidden),
            self.side,
            line(AXIS_LINE),
            labels(),
            self.crosses,
            self.tail()
        )
    }
}
