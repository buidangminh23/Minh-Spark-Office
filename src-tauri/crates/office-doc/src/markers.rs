use crate::node::{Kind, Node};
use crate::units::MarkerShape;

const ROMAN: [(usize, &str); 13] = [(1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")];
const OUTLINE: [&str; 3] = ["decimal", "lower-alpha", "lower-roman"];
pub const LABELLED: &str = "label:";
const LEGAL: &str = "multi-legal";
const MULTILEVEL: &str = "multi-outline";
const LARGEST_ROMAN: usize = 3999;

#[derive(Clone, Debug)]
pub struct ListPlace {
    pub style: String,
    pub first: usize,
    pub kind: Kind,
    pub numbers: Vec<usize>,
    pub current: usize,
    pub trail: Vec<usize>,
}

pub enum Bullet {
    Shape(MarkerShape),
    Words(String),
    Prefix(String),
}

pub fn roman(mut number: usize) -> String {
    if number == 0 || number > LARGEST_ROMAN {
        return number.to_string();
    }
    let mut text = String::new();
    for (value, letters) in ROMAN {
        while number >= value {
            text.push_str(letters);
            number -= value;
        }
    }
    text
}

pub fn letters(mut number: usize) -> String {
    let mut text = Vec::new();
    while number > 0 {
        number -= 1;
        text.push(char::from(b'a' + (number % 26) as u8));
        number /= 26;
    }
    text.iter().rev().collect()
}

fn numeral(style: &str, number: usize) -> String {
    match style {
        "lower-alpha" | "lower-latin" if number > 0 => letters(number),
        "upper-alpha" | "upper-latin" if number > 0 => letters(number).to_uppercase(),
        "lower-roman" => roman(number),
        "upper-roman" => roman(number).to_uppercase(),
        "decimal-leading-zero" => format!("{number:02}"),
        _ => number.to_string(),
    }
}

fn trail(outer: &[ListPlace]) -> Vec<usize> {
    let mut numbers: Vec<usize> = outer.iter().rev().take_while(|place| place.kind == Kind::OrderedList).map(|place| place.current).collect();
    numbers.reverse();
    numbers
}

fn default_style(list: &Node, depth: usize) -> String {
    if list.kind == Kind::BulletList {
        return ["disc", "circle", "square"][depth.min(2)].to_owned();
    }
    match list.word("type").as_deref() {
        Some("a") => "lower-alpha",
        Some("A") => "upper-alpha",
        Some("i") => "lower-roman",
        Some("I") => "upper-roman",
        _ => "decimal",
    }
    .to_owned()
}

impl ListPlace {
    pub fn of(list: &Node, outer: &[Self]) -> Self {
        let own = list.word("listStyle");
        let parent = outer.last().filter(|parent| parent.style == LEGAL || parent.style == MULTILEVEL).filter(|_| own.is_none() && list.kind == Kind::OrderedList);
        let bullets = outer.iter().filter(|place| place.kind != Kind::OrderedList).count();
        Self {
            style: own.or_else(|| parent.map(|parent| parent.style.clone())).unwrap_or_else(|| default_style(list, bullets)),
            first: list.number("start").map_or(1, |start| start.max(0.0) as usize),
            kind: list.kind,
            numbers: parent.map(|parent| [&parent.numbers[..], &[parent.current]].concat()).unwrap_or_default(),
            current: 0,
            trail: trail(outer),
        }
    }

    fn labelled(&self, text: &str, own: &str, number: usize) -> String {
        let path = self.trail.iter().chain([&number]).map(usize::to_string).collect::<Vec<_>>().join(".");
        text.replace("%N", own).replace("%L", &path)
    }

    pub fn bullet(&self, index: usize) -> Bullet {
        let number = self.first + index;
        let depth = self.numbers.len();
        let style = if self.style == MULTILEVEL { OUTLINE[depth % OUTLINE.len()] } else { self.style.as_str() };
        if let Some((format, text)) = style.strip_prefix(LABELLED).and_then(|label| label.split_once(':')) {
            return Bullet::Words(format!("{} ", self.labelled(text, &numeral(format, number), number)));
        }
        let words = match style {
            "none" => String::new(),
            "disc" => return Bullet::Shape(MarkerShape::Disc),
            "circle" => return Bullet::Shape(MarkerShape::Circle),
            "square" => return Bullet::Shape(MarkerShape::Square),
            LEGAL => return Bullet::Prefix(format!("{}{number}. ", self.numbers.iter().map(|number| format!("{number}.")).collect::<String>())),
            other if other.contains(|letter: char| !letter.is_ascii_lowercase() && letter != '-') => format!("{} ", other.trim_matches(['"', '\''])),
            other => format!("{}. ", numeral(other, number)),
        };
        Bullet::Words(words)
    }
}
