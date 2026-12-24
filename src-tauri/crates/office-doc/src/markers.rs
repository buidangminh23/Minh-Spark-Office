use crate::node::{Kind, Node};
use crate::units::MarkerShape;

const ROMAN: [(usize, &str); 13] = [(1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")];
const OUTLINE: [&str; 3] = ["decimal", "lower-alpha", "lower-roman"];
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
}

pub enum Bullet {
    Shape(MarkerShape),
    Words(String),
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

fn letters(mut number: usize) -> String {
    let mut text = Vec::new();
    while number > 0 {
        number -= 1;
        text.push(char::from(b'a' + (number % 26) as u8));
        number /= 26;
    }
    text.iter().rev().collect()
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
        }
    }

    pub fn bullet(&self, index: usize) -> Bullet {
        let number = self.first + index;
        let depth = self.numbers.len();
        let style = if self.style == MULTILEVEL { OUTLINE[depth % OUTLINE.len()] } else { self.style.as_str() };
        let words = match style {
            "none" => String::new(),
            "disc" => return Bullet::Shape(MarkerShape::Disc),
            "circle" => return Bullet::Shape(MarkerShape::Circle),
            "square" => return Bullet::Shape(MarkerShape::Square),
            "lower-alpha" | "lower-latin" if number > 0 => format!("{}. ", letters(number)),
            "upper-alpha" | "upper-latin" if number > 0 => format!("{}. ", letters(number).to_uppercase()),
            "lower-roman" => format!("{}. ", roman(number)),
            "upper-roman" => format!("{}. ", roman(number).to_uppercase()),
            "decimal-leading-zero" => format!("{number:02}. "),
            LEGAL => format!("{}{number}. ", self.numbers.iter().map(|number| format!("{number}.")).collect::<String>()),
            other if other.contains(|letter: char| !letter.is_ascii_lowercase() && letter != '-') => format!("{} ", other.trim_matches(['"', '\''])),
            _ => format!("{number}. "),
        };
        Bullet::Words(words)
    }
}
