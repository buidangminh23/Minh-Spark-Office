use crate::document::{Document, Grouping, SLIDE_HEIGHT};
use crate::element::{Element, ElementId};
use crate::elements::{placed, put_frame};
use crate::error::SlideError;
use crate::fields::Fields;
use crate::ids::fresh;
use crate::pictures::is_readable;

const CODE: &str = "codeContent";
const LANGUAGE: &str = "codeLang";
const FIRST_LANGUAGE: &str = "typescript";
const FIRST_CODE: &str = "// Minh Spark Code Snippet\nexport function calculateGrowth(rate: number, years: number) {\n  return Math.pow(1 + rate, years);\n}";
const COUNTDOWN: &str = "countdownData";
const FIRST_COUNTDOWN: (&str, f64) = ("Thảo luận nhóm: 05:00", 300.0);
const POLL: &str = "pollData";
const FIRST_QUESTION: &str = "Chiến lược trọng tâm của chúng ta trong Q4 là gì?";
const FIRST_OPTIONS: [(&str, f64); 3] = [("Tối ưu trải nghiệm AI offline", 42.0), ("Mở rộng hệ sinh thái Office 23", 68.0), ("Bảo mật dữ liệu tuyệt đối & Cloud Sync", 35.0)];
const ZOOM_SLIDE: &str = "zoomSlideId";
const ZOOM_TITLE: &str = "zoomSlideTitle";
const UNTITLED: &str = "Chi tiết Slide liên kết";
const SMALL_CARD: [f64; 4] = [30.0, 30.0, 40.0, 35.0];
const QR_WIDTH: f64 = 20.0;
const QR_RADIUS: f64 = 8.0;
const SIGNATURE_SIZE: f64 = 16.0;
const SIGNATURE_LINE: usize = 30;
const UNKNOWN_FILE: &str = "application/octet-stream";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Code {
    pub language: String,
    pub content: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Countdown {
    pub title: String,
    pub seconds: f64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct PollOption {
    pub id: Option<String>,
    pub text: String,
    pub votes: f64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Poll {
    pub question: String,
    pub options: Vec<PollOption>,
    pub shows_code: bool,
}

pub struct Attached<'a> {
    pub name: &'a str,
    pub kind: &'a str,
    pub url: &'a str,
    pub size: usize,
}

fn is(element: &Element, kind: &str) -> bool {
    element.fields.text("type").as_deref() == Some(kind)
}

impl Code {
    pub fn of(element: &Element) -> Option<Self> {
        let content = || element.fields.text(CODE).or_else(|| element.fields.text("text")).unwrap_or_default();
        is(element, "code").then(|| Self { language: element.fields.text(LANGUAGE).unwrap_or_else(|| FIRST_LANGUAGE.to_owned()), content: content() })
    }
}

impl Countdown {
    pub fn of(element: &Element) -> Option<Self> {
        let data = || element.fields.get::<Fields>(COUNTDOWN).unwrap_or_default();
        is(element, "countdown").then(data).map(|data| Self { title: data.text("title").unwrap_or_default(), seconds: data.number("duration").unwrap_or(FIRST_COUNTDOWN.1) })
    }

    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        let mut data = fields.get::<Fields>(COUNTDOWN).unwrap_or_default();
        data.set_number("duration", self.seconds)?;
        data.set_number("remaining", self.seconds)?;
        data.set("running", &false)?;
        data.set("title", &self.title)?;
        if data.raw("theme").is_none() {
            data.set("theme", "neon")?;
        }
        fields.set(COUNTDOWN, &data)
    }
}

impl Poll {
    pub fn of(element: &Element) -> Option<Self> {
        let data = element.fields.get::<Fields>(POLL).unwrap_or_default();
        let options = data.get::<Vec<Fields>>("options").unwrap_or_default();
        let options = options.iter().map(|option| PollOption { id: option.text("id"), text: option.text("text").unwrap_or_default(), votes: option.number("votes").unwrap_or(0.0) }).collect();
        is(element, "poll").then(|| Self { question: data.text("question").unwrap_or_default(), options, shows_code: data.flag("qrCode") })
    }

    fn write(&self, fields: &mut Fields) -> Result<(), SlideError> {
        let mut data = fields.get::<Fields>(POLL).unwrap_or_default();
        let known = data.get::<Vec<Fields>>("options").unwrap_or_default();
        let mut options = Vec::with_capacity(self.options.len());
        for wanted in &self.options {
            let mut option = known.iter().find(|option| wanted.id.is_some() && option.text("id") == wanted.id).cloned().unwrap_or_default();
            option.set("id", &wanted.id.clone().unwrap_or_else(|| fresh("opt")))?;
            option.set("text", &wanted.text)?;
            option.set_number("votes", wanted.votes)?;
            options.push(option);
        }
        data.set("question", &self.question)?;
        data.set("options", &options)?;
        if known.is_empty() {
            data.set("type", "multiple")?;
            data.set("active", &true)?;
        }
        data.set("qrCode", &self.shows_code)?;
        fields.set(POLL, &data)
    }
}

impl Document {
    pub fn add_code(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let mut fields = placed("code", "code")?;
        put_frame(&mut fields, [15.0, 25.0, 70.0, 50.0])?;
        for (key, value) in [(LANGUAGE, FIRST_LANGUAGE), (CODE, FIRST_CODE), ("placeholder", "Khối mã nguồn")] {
            fields.set(key, value)?;
        }
        self.add(slide, fields)
    }

    pub fn set_code(&mut self, slide: usize, id: &ElementId, code: &Code) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| {
            fields.set(LANGUAGE, &code.language)?;
            fields.set(CODE, &code.content)
        })
    }

    pub fn add_countdown(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let mut fields = placed("el_countdown", "countdown")?;
        put_frame(&mut fields, SMALL_CARD)?;
        Countdown { title: FIRST_COUNTDOWN.0.to_owned(), seconds: FIRST_COUNTDOWN.1 }.write(&mut fields)?;
        self.add(slide, fields)
    }

    pub fn set_countdown(&mut self, slide: usize, id: &ElementId, countdown: &Countdown) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| countdown.write(fields))
    }

    pub fn add_poll(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let mut fields = placed("el_poll", "poll")?;
        put_frame(&mut fields, [20.0, 18.0, 60.0, 64.0])?;
        let options = FIRST_OPTIONS.iter().zip(1..).map(|((text, votes), place)| PollOption { id: Some(format!("opt_{place}")), text: (*text).to_owned(), votes: *votes }).collect();
        Poll { question: FIRST_QUESTION.to_owned(), options, shows_code: true }.write(&mut fields)?;
        self.add(slide, fields)
    }

    pub fn set_poll(&mut self, slide: usize, id: &ElementId, poll: &Poll) -> Result<(), SlideError> {
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| poll.write(fields))
    }

    fn put_zoom(&self, fields: &mut Fields, target: usize) -> Result<(), SlideError> {
        let page = self.slide(target)?;
        let title = page.elements.iter().find(|element| element.fields.flag("isTitle")).and_then(|element| element.fields.text("text"));
        fields.set(ZOOM_SLIDE, &page.fields.text("id").unwrap_or_default())?;
        fields.set(ZOOM_TITLE, title.as_deref().unwrap_or(UNTITLED))
    }

    pub fn zoom_target(&self, element: &Element) -> Option<usize> {
        let id = element.fields.text(ZOOM_SLIDE).filter(|_| is(element, "zoom"))?;
        self.slides.iter().position(|slide| slide.fields.text("id").as_ref() == Some(&id))
    }

    pub fn add_zoom(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let target = (0..self.slides.len()).find(|index| *index != slide).unwrap_or(slide);
        let mut fields = placed("el_zoom", "zoom")?;
        put_frame(&mut fields, SMALL_CARD)?;
        self.put_zoom(&mut fields, target)?;
        self.add(slide, fields)
    }

    pub fn set_zoom(&mut self, slide: usize, id: &ElementId, target: usize) -> Result<(), SlideError> {
        let mut link = Fields::default();
        self.put_zoom(&mut link, target)?;
        self.edit(Grouping::Alone, slide, std::slice::from_ref(id), |_, fields| {
            for key in [ZOOM_SLIDE, ZOOM_TITLE] {
                if let Some(value) = link.raw(key) {
                    fields.put(key, value.clone());
                }
            }
            Ok(())
        })
    }

    pub fn add_qr(&mut self, slide: usize, url: &str) -> Result<ElementId, SlideError> {
        if !is_readable(url) {
            return Err(SlideError::Content("the code picture cannot be read".to_owned()));
        }
        let mut fields = placed("el-qr", "image")?;
        fields.set("src", url)?;
        put_frame(&mut fields, [40.0, 32.0, QR_WIDTH, f64::from(self.aspect().width() / SLIDE_HEIGHT) * QR_WIDTH])?;
        fields.set_number("borderRadius", QR_RADIUS)?;
        self.add(slide, fields)
    }

    pub fn add_object(&mut self, slide: usize, file: &Attached) -> Result<ElementId, SlideError> {
        let mut data = Fields::default();
        data.set("name", file.name)?;
        data.set("mime", if file.kind.is_empty() { UNKNOWN_FILE } else { file.kind })?;
        data.set("url", file.url)?;
        data.set("size", &file.size)?;
        data.set("displayAsIcon", &true)?;
        let mut fields = placed("obj", "object")?;
        put_frame(&mut fields, [40.0, 38.0, 20.0, 24.0])?;
        fields.set("name", file.name)?;
        fields.set("objectData", &data)?;
        fields.set("altText", file.name)?;
        self.add(slide, fields)
    }

    pub fn add_signature(&mut self, slide: usize) -> Result<ElementId, SlideError> {
        let text = format!("{}\nNgười ký: ", "_".repeat(SIGNATURE_LINE));
        let mut fields = self.new_words(&text, SIGNATURE_SIZE, [58.0, 74.0, 34.0, 14.0])?;
        fields.set("textAlign", "center")?;
        fields.set("name", "Dòng chữ ký")?;
        self.add(slide, fields)
    }
}
