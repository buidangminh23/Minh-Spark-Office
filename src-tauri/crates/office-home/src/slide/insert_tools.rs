use super::draw_tools::{kind_of, values};
use super::menus::short;
use crate::app::App;
use crate::desk::qr::qr_picture;
use crate::desk::{choice_field, text_field, Form};
use crate::FormField;
use office_slide::{data_url, Attached, Code, Countdown, Element, ElementId, Poll, PollOption};
use slint::SharedString;

const FIRST_ADDRESS: &str = "https://office.minhspark.com";
const LANGUAGES: [&str; 12] = ["typescript", "javascript", "python", "java", "csharp", "cpp", "go", "rust", "sql", "html", "css", "json"];
const CODE_LINES: i32 = 12;
const MOST_OPTIONS: usize = 8;
const LEAST_OPTIONS: usize = 2;
const MINUTE: f64 = 60.0;
const LONGEST_COUNTDOWN: f64 = 86_400.0;
const FILE_LIMIT: usize = 25 * 1024 * 1024;
const FILE_KINDS: [(&str, &str); 14] = [
    ("pdf", "application/pdf"),
    ("docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
    ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
    ("pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"),
    ("txt", "text/plain"),
    ("csv", "text/csv"),
    ("html", "text/html"),
    ("json", "application/json"),
    ("zip", "application/zip"),
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("mp3", "audio/mpeg"),
    ("mp4", "video/mp4"),
];

type Place = (usize, ElementId);

fn seconds_in(text: &str) -> Option<f64> {
    let number = |text: &str| text.trim().parse::<u32>().ok().map(f64::from);
    let total = match text.split_once(':') {
        Some((minutes, seconds)) => number(minutes)? * MINUTE + number(seconds).filter(|seconds| *seconds < MINUTE)?,
        None => number(text)?,
    };
    Some(total).filter(|total| (1.0..=LONGEST_COUNTDOWN).contains(total))
}

fn clock(seconds: f64) -> String {
    if seconds.fract() > 0.0 { short(seconds) } else { format!("{}:{:02}", (seconds / MINUTE).floor(), seconds % MINUTE) }
}

fn file_kind(name: &str) -> &'static str {
    let ending = name.rsplit('.').next().unwrap_or_default().to_lowercase();
    FILE_KINDS.iter().find(|(known, _)| *known == ending).map_or("", |(_, kind)| kind)
}

fn read_options(values: &[String], known: &[PollOption]) -> Vec<PollOption> {
    let typed = values.iter().enumerate().filter(|(_, text)| !text.is_empty());
    let kept = typed.map(|(index, text)| PollOption { text: text.clone(), ..known.get(index).cloned().unwrap_or_default() });
    kept.chain(known.iter().skip(values.len()).cloned()).collect()
}

impl App {
    pub(super) fn insert_tool(&self, name: &str) -> bool {
        match name {
            "signature" => self.add_part(|deck| deck.document.add_signature(deck.view.slide())),
            "qr" => self.ask_words(("Mã QR", "Chèn"), FIRST_ADDRESS, |app, words| app.add_qr(words)),
            "code" => self.add_part(|deck| deck.document.add_code(deck.view.slide())),
            "countdown" => self.add_part(|deck| deck.document.add_countdown(deck.view.slide())),
            "poll" => self.add_part(|deck| deck.document.add_poll(deck.view.slide())),
            "zoom-link" => self.add_part(|deck| deck.document.add_zoom(deck.view.slide())),
            "attach" => self.pick_then("", &[], false, |app, files| {
                for (name, bytes) in files {
                    app.attach_file(&name, &bytes);
                }
            }),
            "card-edit" => {
                if !self.edit_picked_drawing() {
                    self.tell("Đối tượng này không có nội dung riêng để sửa.");
                }
            }
            _ => return false,
        }
        true
    }

    fn add_qr(&self, words: &str) {
        let Some(picture) = qr_picture(words) else { return self.fail("Nội dung quá dài để tạo mã QR.") };
        let url = data_url("image/png", &picture);
        self.add_part(|deck| deck.document.add_qr(deck.view.slide(), &url));
    }

    pub(super) fn attach_file(&self, name: &str, bytes: &[u8]) {
        if bytes.len() > FILE_LIMIT {
            return self.fail("Tệp lớn hơn 25 MB, không nhúng được.");
        }
        let kind = file_kind(name);
        let url = data_url(if kind.is_empty() { "application/octet-stream" } else { kind }, bytes);
        self.add_part(|deck| deck.document.add_object(deck.view.slide(), &Attached { name, kind, url: &url, size: bytes.len() }));
    }

    pub(super) fn edit_card(&self, slide: usize, element: &Element) -> bool {
        let place = (slide, element.id.clone());
        match kind_of(element).as_str() {
            "code" => Code::of(element).into_iter().for_each(|code| self.ask_code(place.clone(), &code)),
            "countdown" => Countdown::of(element).into_iter().for_each(|countdown| self.ask_countdown(place.clone(), &countdown)),
            "poll" => Poll::of(element).into_iter().for_each(|poll| self.ask_poll(place.clone(), poll)),
            "zoom" => self.ask_zoom(place, element),
            _ => return false,
        }
        true
    }

    fn ask_code(&self, (slide, id): Place, code: &Code) {
        let mut languages: Vec<String> = LANGUAGES.map(str::to_owned).to_vec();
        if !languages.contains(&code.language) {
            languages.push(code.language.clone());
        }
        let picked = languages.iter().position(|language| *language == code.language).and_then(|place| i32::try_from(place).ok()).unwrap_or_default();
        self.ask_form(Form {
            title: "Khối mã nguồn".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![
                FormField { picked, ..choice_field("Ngôn ngữ", languages.iter().map(SharedString::from).collect()) },
                FormField { lines: CODE_LINES, ..text_field("Mã nguồn", &code.content) },
            ],
            submit: Box::new(move |_, fields| {
                let language = usize::try_from(fields[0].picked).ok().and_then(|place| languages.get(place)).cloned().unwrap_or_default();
                let (wanted, id) = (Code { language, content: fields[1].value.replace("\r\n", "\n") }, id.clone());
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_code(slide, &id, &wanted))))
            }),
        });
    }

    fn ask_countdown(&self, (slide, id): Place, countdown: &Countdown) {
        self.ask_form(Form {
            title: "Đồng hồ đếm ngược".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field("Tiêu đề", &countdown.title), text_field("Thời lượng (phút:giây)", &clock(countdown.seconds))],
            submit: Box::new(move |app, fields| {
                let Some(seconds) = seconds_in(&fields[1].value) else { return Err(app.text.t("Nhập thời lượng dạng phút:giây, ví dụ 5:00, dài nhất 24 giờ.")) };
                let (wanted, id) = (Countdown { title: fields[0].value.trim().to_owned(), seconds }, id.clone());
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_countdown(slide, &id, &wanted))))
            }),
        });
    }

    fn ask_poll(&self, (slide, id): Place, poll: Poll) {
        let shown = (poll.options.len() + 1).min(MOST_OPTIONS);
        let option = |index: usize| text_field(&self.text.fill("Lựa chọn {0}", &[&(index + 1).to_string()]), poll.options.get(index).map_or("", |option| &option.text));
        let code = FormField { picked: i32::from(poll.shows_code), ..choice_field("Hiện mã QR", vec![self.text.t("Không").into(), self.text.t("Có").into()]) };
        self.ask_form(Form {
            title: "Bình chọn trực tiếp".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: [text_field("Câu hỏi", &poll.question), code].into_iter().chain((0..shown).map(option)).collect(),
            submit: Box::new(move |app, fields| {
                let options = read_options(&values(&fields[2..]), &poll.options);
                let question = fields[0].value.trim().to_owned();
                if question.is_empty() || options.len() < LEAST_OPTIONS {
                    return Err(app.text.t("Nhập câu hỏi và ít nhất hai lựa chọn."));
                }
                let (wanted, id) = (Poll { question, options, shows_code: fields[1].picked == 1 }, id.clone());
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_poll(slide, &id, &wanted))))
            }),
        });
    }

    fn ask_zoom(&self, (slide, id): Place, element: &Element) {
        let (count, target) = self.with_deck(|deck| (deck.document.slide_count(), deck.document.zoom_target(element))).unwrap_or_default();
        self.ask_form(Form {
            title: "Thu phóng trang chiếu".into(),
            text: String::new(),
            agree: "Áp dụng",
            fields: vec![text_field(&self.text.fill("Trang chiếu cần mở (1 đến {0})", &[&count.to_string()]), &target.map(|target| (target + 1).to_string()).unwrap_or_default())],
            submit: Box::new(move |app, fields| {
                let wanted = fields[0].value.trim().parse::<usize>().ok().filter(|number| (1..=count).contains(number));
                let Some(number) = wanted else { return Err(app.text.fill("Nhập số trang từ 1 đến {0}.", &[&count.to_string()])) };
                let id = id.clone();
                Ok(Box::new(move |app| app.change_deck(|deck, _| deck.document.set_zoom(slide, &id, number - 1))))
            }),
        });
    }
}
