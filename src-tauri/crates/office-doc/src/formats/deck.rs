use super::outline::{topics, Line, Piecewise, Topic};
use super::paint::{first_font, hex, Ink};
use super::photos::shown;
use super::story::Story;
use crate::clip::text_of;
use crate::inline::{Picture, Piece};
use crate::look::Script;
use crate::node::Node;
use crate::pictures::dimensions;
use crate::tables::Grid;
use serde_json::{json, Value};

const WIDTH: f32 = 13.333;
const HEIGHT: f32 = 7.5;
const MARGIN: f32 = 0.6;
const BODY_TOP: f32 = 1.5;
const PER_INCH: f32 = 96.0;
const BRAND: &str = "#2B579A";
const INK: &str = "#1E2430";
const QUIET: &str = "#586071";
const LINES: usize = 8;
const LETTERS: usize = 620;
const CONTINUED: &str = " (tiếp)";
const ROW_HEIGHT: f32 = 0.4;
const RAISED: i32 = 30;
const LOWERED: i32 = -25;

type Place = (f32, f32, f32, f32);

struct Deck {
    font: String,
    slides: Vec<Value>,
}

fn placed((left, top, width, height): Place, look: Value) -> Value {
    let mut element = json!({ "x": left / WIDTH * 100.0, "y": top / HEIGHT * 100.0, "width": width / WIDTH * 100.0, "height": height / HEIGHT * 100.0 });
    if let (Some(element), Value::Object(look)) = (element.as_object_mut(), look) {
        element.extend(look);
    }
    element
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

#[derive(Default)]
struct Words {
    text: String,
    marks: Vec<Value>,
    links: Vec<Value>,
}

impl Words {
    fn run(&mut self, text: &str, (ink, is_heading): (&Ink, bool)) {
        let start = units(&self.text);
        self.text.push_str(text);
        let mut mark = json!({ "start": start, "text": text });
        for (key, on) in [("bold", ink.bold || is_heading), ("italic", ink.italic), ("underline", ink.underline), ("strike", ink.strike)] {
            if on {
                mark[key] = true.into();
            }
        }
        if let Some(color) = ink.color {
            mark["color"] = format!("#{}", hex(color)).into();
        }
        if let Some(font) = &ink.font {
            mark["fontFamily"] = font.as_str().into();
        }
        if let Some(wash) = ink.wash {
            mark["highlight"] = format!("#{}", hex(wash)).into();
        }
        match ink.script {
            Script::Raised => mark["baseline"] = RAISED.into(),
            Script::Lowered => mark["baseline"] = LOWERED.into(),
            Script::Plain => {}
        }
        if mark.as_object().is_some_and(|mark| mark.len() > 2) {
            self.marks.push(mark);
        }
        if let Some(link) = &ink.link {
            self.links.push(json!({ "start": start, "text": text, "url": link }));
        }
    }

    fn line(&mut self, line: &Line) {
        if !self.text.is_empty() {
            self.text.push('\n');
        }
        if !line.lead.is_empty() {
            self.text += &format!("{}{} ", "  ".repeat(line.level), line.lead);
        }
        for (range, run) in line.words.ranges() {
            match &run.piece {
                Piece::Text => self.run(&line.words.text[range].replace('\n', " "), (&Ink::of(&run.marks, 0.0), line.is_heading)),
                Piece::Break => self.text.push('\n'),
                _ => {}
            }
        }
    }
}

fn chunks(lines: &[Line]) -> Vec<&[Line]> {
    let mut made = Vec::new();
    let (mut start, mut letters) = (0, 0);
    for (index, line) in lines.iter().enumerate() {
        let length = line.words.text.chars().count();
        if index > start && (index - start >= LINES || letters + length > LETTERS) {
            made.push(&lines[start..index]);
            (start, letters) = (index, 0);
        }
        letters += length;
    }
    made.push(&lines[start..]);
    made
}

impl Deck {
    fn slide(&mut self, elements: Vec<Value>) {
        let number = self.slides.len() + 1;
        let named: Vec<Value> = elements.into_iter().zip(1..).map(|(mut element, index)| {
            element["id"] = format!("s{number}-{index}").into();
            element
        }).collect();
        self.slides.push(json!({ "id": format!("s{number}"), "background": "#FFFFFF", "elements": named }));
    }

    fn text(&self, place: Place, (size, color): (f32, &str), text: &str) -> Value {
        placed(place, json!({ "type": "text", "text": text, "fontSize": size, "fontFamily": self.font, "color": color, "textAlign": "left", "verticalAlign": "top" }))
    }

    fn cover(&mut self, title: &str, author: Option<String>) {
        let wide = WIDTH - 2.0 * MARGIN;
        let centred = |mut element: Value| {
            element["textAlign"] = "center".into();
            element
        };
        let mut heading = centred(self.text((MARGIN, 2.6, wide, 1.4), (40.0, BRAND), title));
        heading["fontWeight"] = "bold".into();
        let mut elements = vec![heading];
        elements.extend(author.map(|author| centred(self.text((MARGIN, 4.1, wide, 0.6), (18.0, QUIET), &author))));
        self.slide(elements);
    }

    fn page(&mut self, title: &str, body: Option<Value>) {
        let mut heading = self.text((MARGIN, 0.4, WIDTH - 2.0 * MARGIN, 1.0), (30.0, BRAND), title);
        heading["fontWeight"] = "bold".into();
        let mut number = self.text((WIDTH - 1.2, HEIGHT - 0.5, 0.8, 0.3), (11.0, "#798394"), &(self.slides.len() + 1).to_string());
        number["field"] = "slide-number".into();
        number["textAlign"] = "right".into();
        self.slide([Some(heading), body, Some(number)].into_iter().flatten().collect());
    }

    fn lines(&self, lines: &[Line]) -> Value {
        let mut words = Words::default();
        lines.iter().for_each(|line| words.line(line));
        let mut body = self.text((MARGIN, BODY_TOP, WIDTH - 2.0 * MARGIN, HEIGHT - BODY_TOP - MARGIN), (20.0, INK), &words.text);
        body["textMarks"] = words.marks.into();
        body["textLinks"] = words.links.into();
        body
    }

    fn table(&self, table: &Node) -> Value {
        let grid = Grid::of(table);
        let words = |row: usize, column: usize| {
            let spot = grid.covering(row, column).filter(|spot| (spot.row, spot.column) == (row, column));
            spot.map(|spot| text_of(table.children()[spot.row].children()[spot.index].children(), "\n").trim().to_owned()).unwrap_or_default()
        };
        let data: Vec<Vec<String>> = (0..grid.rows).map(|row| (0..grid.columns).map(|column| words(row, column)).collect()).collect();
        let merges: Vec<Value> = grid.spots.iter().filter(|spot| spot.rows * spot.columns > 1).map(|spot| json!({ "row": spot.row, "col": spot.column, "rowSpan": spot.rows, "colSpan": spot.columns })).collect();
        let style = json!({ "fill": "#FFFFFF", "color": INK, "align": "left", "verticalAlign": "top", "fontSize": 14, "fontFace": self.font });
        let head = json!({ "fill": "#E8EEF9", "color": INK, "align": "left", "verticalAlign": "top", "fontSize": 14, "fontFace": self.font, "bold": true });
        let styles: Vec<Vec<&Value>> = (0..grid.rows).map(|row| vec![if row == 0 { &head } else { &style }; grid.columns]).collect();
        let height = (grid.rows as f32 * ROW_HEIGHT).min(HEIGHT - BODY_TOP - MARGIN);
        placed((MARGIN, BODY_TOP, WIDTH - 2.0 * MARGIN, height), json!({ "type": "table", "tableData": data, "tableMerges": merges, "tableCellStyles": styles, "tableBorderColor": "#C8CED8" }))
    }

    fn picture(picture: &Picture) -> Option<Value> {
        let room = (WIDTH - 2.0 * MARGIN) * PER_INCH;
        let (width, height) = shown(picture, dimensions(picture)?, room);
        let fit = ((HEIGHT - BODY_TOP - MARGIN) * PER_INCH / height).min(1.0) / PER_INCH;
        let (width, height) = (width * fit, height * fit);
        Some(placed(((WIDTH - width) / 2.0, BODY_TOP, width, height), json!({ "type": "image", "src": picture.source()?, "objectFit": "contain" })))
    }

    fn topic(&mut self, topic: &Topic) {
        let bodies = topic.pieces.iter().flat_map(|piece| match piece {
            Piecewise::Lines(lines) => chunks(lines).into_iter().map(|lines| self.lines(lines)).collect(),
            Piecewise::Table(table) => vec![self.table(table)],
            Piecewise::Picture(picture) => Self::picture(picture).into_iter().collect(),
        });
        let bodies: Vec<Value> = bodies.collect();
        if bodies.is_empty() {
            return self.page(&topic.title, None);
        }
        for (index, body) in bodies.into_iter().enumerate() {
            let suffix = if index > 0 { CONTINUED } else { "" };
            self.page(&format!("{}{suffix}", topic.title), Some(body));
        }
    }
}

pub(super) fn deck(story: &Story) -> Vec<u8> {
    let mut deck = Deck { font: first_font(&story.sheet.text.family), slides: Vec::new() };
    deck.cover(story.title, story.property("author"));
    topics(story).iter().for_each(|topic| deck.topic(topic));
    json!({ "kind": "slide", "presentation": { "aspectRatio": "16:9", "author": story.author(), "slides": deck.slides } }).to_string().into_bytes()
}
