use super::drawing::data_url;
use super::page::{is_color, whole};
use crate::app::App;
use crate::desk::{png_of, text_field, Form};
use crate::FormField;
use office_doc::{draw, Atom, AtomKind, Fields, Position};
use serde_json::json;

const PAD_HEIGHT: i32 = 150;
const BOARD_HEIGHT: i32 = 280;
const INK: &str = "#1f2430";
const DRAWING_INK: &str = "#2b579a";
const SIGN_STROKE: f64 = 2.2;
const DRAWING_STROKE: f64 = 3.0;
const MOST_STROKE: f64 = 12.0;
const EDGE: f32 = 6.0;
const SHARPNESS: f32 = 2.0;
const DRAWN_KINDS: [&str; 2] = ["signature", "initials"];

type Points = Vec<(f32, f32)>;

fn strokes(commands: &str) -> Vec<Points> {
    let mut lines: Vec<Points> = Vec::new();
    let mut words = commands.split_whitespace();
    while let Some(verb) = words.next() {
        let (Some(Ok(x)), Some(Ok(y))) = (words.next().map(str::parse::<f32>), words.next().map(str::parse::<f32>)) else { break };
        match lines.last_mut().filter(|_| verb == "L") {
            Some(line) => line.push((x, y)),
            None => lines.push(vec![(x, y)]),
        }
    }
    lines
}

fn drawn(commands: &str, ink: &str, stroke: f64) -> Option<(String, f32, f32)> {
    let lines = strokes(commands);
    let points = || lines.iter().flatten();
    let edge = EDGE + stroke as f32;
    let (left, top) = points().fold((f32::MAX, f32::MAX), |low, point| (low.0.min(point.0), low.1.min(point.1)));
    let (right, bottom) = points().fold((0.0_f32, 0.0_f32), |high, point| (high.0.max(point.0), high.1.max(point.1)));
    if left > right {
        return None;
    }
    let (width, height) = ((right - left + edge * 2.0).ceil(), (bottom - top + edge * 2.0).ceil());
    let path = |line: &Points| line.iter().chain(line.first().filter(|_| line.len() == 1)).enumerate().map(|(at, (x, y))| format!("{}{} {}", if at == 0 { 'M' } else { 'L' }, x - left + edge, y - top + edge)).collect::<String>();
    let paths: String = lines.iter().map(|line| format!(r#"<path d="{}"/>"#, path(line))).collect();
    let svg = format!(r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}" fill="none" stroke="{ink}" stroke-width="{stroke}" stroke-linecap="round" stroke-linejoin="round">{paths}</svg>"#);
    Some((data_url(&svg), width, height))
}

fn picture(commands: &str, ink: &str, stroke: f64) -> Option<(String, f32)> {
    let (source, width, height) = drawn(commands, ink, stroke)?;
    let bitmap = draw(&source, ((width * SHARPNESS) as u32, (height * SHARPNESS) as u32))?;
    Some((office_slide::data_url("image/png", &png_of(&bitmap).ok()?), width))
}

fn pad(label: &str, height: i32) -> FormField {
    FormField { pad: height, ..text_field(label, "") }
}

impl App {
    fn put_drawn(&self, (source, width): (String, f32), alt: &str) {
        let attrs = Fields::from([("src", source.into()), ("alt", self.text.t(alt).into()), ("width", (width.round() as i64).into())]);
        self.change_doc(|document| document.insert_picture(attrs));
    }

    pub(super) fn ask_hand_signature(&self) {
        self.ask_form(Form {
            title: "Chữ ký tay".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![pad("Ký vào khung", PAD_HEIGHT)],
            submit: Box::new(|app, fields| {
                let Some(picture) = picture(&fields[0].value, INK, SIGN_STROKE) else { return Err(app.text.t("Hãy ký vào khung.")) };
                Ok(Box::new(move |app| app.put_drawn(picture, "Chữ ký")))
            }),
        });
    }

    pub(super) fn ask_drawing(&self) {
        self.ask_form(Form {
            title: "Bản vẽ".into(),
            text: String::new(),
            agree: "Chèn",
            fields: vec![pad("Vẽ vào khung", BOARD_HEIGHT), text_field("Màu nét, ví dụ #2b579a", DRAWING_INK), text_field("Độ dày nét (1 đến 12)", &DRAWING_STROKE.to_string())],
            submit: Box::new(|app, fields| {
                let ink = fields[1].value.trim().to_owned();
                let (true, Some(stroke)) = (is_color(&ink), whole(&fields[2], MOST_STROKE)) else { return Err(app.text.t("Nhập màu dạng #475569 và độ dày từ 1 đến 12.")) };
                let Some(picture) = picture(&fields[0].value, &ink, stroke) else { return Err(app.text.t("Hãy vẽ vào khung.")) };
                Ok(Box::new(move |app| app.put_drawn(picture, "Hình vẽ")))
            }),
        });
    }

    pub(super) fn fill_sign_field(&self, place: Position, atom: &Atom) {
        let mut fields = vec![text_field("Nội dung, bỏ trống để xoá", &atom.word("value"))];
        if DRAWN_KINDS.contains(&atom.word("kind").as_str()) {
            fields.push(pad("Hoặc ký tay vào khung", PAD_HEIGHT));
        }
        self.ask_form(Form {
            title: "Điền trường ký".into(),
            text: self.text.t("Đây là chữ ký hình ảnh, không phải chữ ký số có giá trị pháp lý."),
            agree: "Lưu",
            fields,
            submit: Box::new(move |_, fields| {
                let signed = fields.get(1).and_then(|field| picture(&field.value, INK, SIGN_STROKE)).map(|picture| picture.0);
                let words = if signed.is_some() { String::new() } else { fields[0].value.trim().to_owned() };
                let image = signed.unwrap_or_default();
                let at = if words.is_empty() && image.is_empty() { String::new() } else { chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true) };
                let place = place.clone();
                Ok(Box::new(move |app| app.put_atom(AtomKind::Sign, Some(&place), json!({"value": words, "image": image, "signedAt": at}))))
            }),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strokes_are_cut_to_what_was_drawn() {
        assert_eq!(strokes("M 10 20 L 30 40 M 5 5 L"), [vec![(10.0, 20.0), (30.0, 40.0)], vec![(5.0, 5.0)]]);
        let (source, width, height) = drawn("M 100 50 L 140 60", INK, 2.0).unwrap();
        assert_eq!((width, height), (56.0, 26.0));
        assert!(office_doc::draws(&source));
        assert!(drawn("", INK, 2.0).is_none());
        assert!(picture("M 9 9", INK, 2.0).unwrap().0.starts_with("data:image/png;base64,"));
    }
}
