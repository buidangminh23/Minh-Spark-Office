use super::bullets::{entered, label, step};
use super::frame::Frame;
use super::lines::rows_as_lines;
use super::paint::{first_font, is_drawable, Ink, Registry, LINK};
use super::photos::{alt, Photo, PNG};
use super::story::Story;
use crate::atom::{Atom, AtomKind};
use crate::format::TextAlign;
use crate::inline::{Inline, Picture, Piece, Run};
use crate::look::{block_look, BlockLook, Script};
use crate::margins::MarginOf;
use crate::node::{Body, Kind, Node};
use crate::sheet::Sheet;
use office_paint::Color;
use std::sync::Arc;

pub(super) const TWIPS: f32 = 15.0;
const LINE: f32 = 240.0;
const LIST_STEP: f32 = 24.0;
const QUOTE_LEFT: f32 = 37.8;
const HALF_POINTS: f32 = 1.5;
pub(super) const END: &str = "\\par}\n";
const LEVELS: usize = 8;

pub(super) struct Rtf<'a> {
    pub sheet: &'a Sheet,
    fonts: Registry,
    colors: Vec<Color>,
}

pub(super) fn twips(size: f32) -> i32 {
    (size * TWIPS).round() as i32
}

pub(super) fn escaped(text: &str) -> String {
    let mut made = String::with_capacity(text.len());
    for letter in text.chars().filter(|letter| is_drawable(*letter)) {
        match letter {
            '\\' | '{' | '}' => made.extend(['\\', letter]),
            '\t' => made += "\\tab ",
            '\n' => made += "\\line ",
            '\r' => {}
            _ if letter.is_ascii() => made.push(letter),
            _ => letter.encode_utf16(&mut [0; 2]).iter().for_each(|unit| made += &format!("\\u{}?", *unit as i16)),
        }
    }
    made
}

fn field(code: &str) -> String {
    format!("{{\\field{{\\*\\fldinst {code}}}{{\\fldrslt 1}}}}")
}

fn zone(text: &str) -> String {
    let made = escaped(text);
    made.replace("\\{page\\}", &field("PAGE")).replace("\\{roman\\}", &field("PAGE")).replace("\\{pages\\}", &field("NUMPAGES"))
}

impl<'a> Rtf<'a> {
    pub fn new(sheet: &'a Sheet) -> Self {
        Self { sheet, fonts: Registry { entries: vec![first_font(&sheet.text.family)] }, colors: Vec::new() }
    }

    pub fn color(&mut self, color: Color) -> usize {
        let found = self.colors.iter().position(|known| *known == color);
        found.unwrap_or_else(|| {
            self.colors.push(color);
            self.colors.len() - 1
        }) + 1
    }

    fn face(&mut self, look: &BlockLook, ink: &Ink) -> String {
        let font = ink.font.clone().unwrap_or_else(|| first_font(&look.text.family));
        let size = ink.size.map_or(look.text.size, |points| points / 0.75);
        let color = self.color(ink.color.unwrap_or(if ink.link.is_some() { LINK } else { look.text.color }));
        let mut face = format!("\\f{}\\fs{}\\cf{color}", self.fonts.number(font) - 1, (size * HALF_POINTS).round());
        let script = match ink.script {
            Script::Raised => "\\super",
            Script::Lowered => "\\sub",
            Script::Plain => "",
        };
        let flags = [(ink.bold || look.text.bold, "\\b"), (ink.italic || look.text.italic, "\\i"), (ink.underline || look.text.underline || ink.link.is_some(), "\\ul"), (ink.strike, "\\strike"), (look.caps, "\\caps"), (true, script)];
        face.extend(flags.iter().filter(|(on, _)| *on).map(|(_, word)| *word));
        if let Some(wash) = ink.wash {
            face += &format!("\\chshdng0\\chcbpat{}", self.color(wash));
        }
        face
    }

    fn words(&mut self, text: &str, run: &Run, look: &BlockLook) -> String {
        let ink = Ink::of(&run.marks, look.text.size);
        let made = format!("{{{} {}}}", self.face(look, &ink), escaped(text));
        let Some(address) = ink.link else { return made };
        format!("{{\\field{{\\*\\fldinst HYPERLINK \"{}\"}}{{\\fldrslt {made}}}}}", escaped(&address.replace('"', "%22")))
    }

    fn picture(picture: &Picture, room: f32) -> String {
        let Some(photo) = Photo::of(picture) else { return format!("[{}]", escaped(&alt(picture))) };
        let (width, height) = photo.shown(picture, room);
        let kind = if photo.ending == PNG { "\\pngblip" } else { "\\jpegblip" };
        let mut made = format!("{{\\pict{kind}\\picw{}\\pich{}\\picwgoal{}\\pichgoal{} ", photo.natural.0.round(), photo.natural.1.round(), twips(width), twips(height));
        made.extend(photo.bytes.iter().map(|byte| format!("{byte:02x}")));
        made + "}"
    }

    fn note(atom: &Atom) -> String {
        let end = if atom.is_end_note() { "\\ftnalt" } else { "" };
        format!("{{\\super\\chftn}}{{\\footnote{end}\\pard\\plain\\fs20{{\\super\\chftn}} {}}}", escaped(&atom.word("text")))
    }

    fn inline(&mut self, inline: &Inline, look: &BlockLook, room: f32) -> String {
        inline.ranges().map(|(range, run)| match &run.piece {
            Piece::Text => self.words(&inline.text[range], run, look),
            Piece::Break => "\\line ".to_owned(),
            Piece::Image(picture) => Self::picture(picture, room),
            Piece::Atom(atom) if atom.kind == AtomKind::Note => Self::note(atom),
            Piece::Atom(atom) => self.words(&atom.label(), run, look),
        }).collect()
    }

    fn shape(&mut self, node: &Node, look: &BlockLook, frame: &Frame) -> String {
        let align = match look.align {
            TextAlign::Left => "\\ql",
            TextAlign::Center => "\\qc",
            TextAlign::Right => "\\qr",
            TextAlign::Justify => "\\qj",
        };
        let depth = frame.lists.len() as f32;
        let quote = if frame.quotes > 0 { QUOTE_LEFT + LIST_STEP * (frame.quotes - 1) as f32 } else { 0.0 };
        let sides = [("li", look.left + quote + depth * LIST_STEP), ("ri", look.right), ("fi", look.first), ("sb", look.before), ("sa", look.after)];
        let mut made = format!("{{\\pard{}{align}", if frame.in_table { "\\intbl" } else { "" });
        made.extend(sides.iter().filter(|(_, size)| *size != 0.0).map(|(word, size)| format!("\\{word}{}", twips(*size))));
        made += &format!("\\sl{}\\slmult1", (look.line * LINE).round());
        if node.kind == Kind::Heading {
            made += &format!("\\keepn\\outlinelevel{}", node.level().clamp(1, 9) - 1);
        }
        if let Some(fill) = look.fill {
            made += &format!("\\cbpat{}", self.color(fill));
        }
        made + " "
    }

    fn text_block(&mut self, node: &Node, inline: &Inline, (frame, lead): (&Frame, Option<&str>)) -> String {
        let mut look = block_look(node, self.sheet, &frame.around);
        if lead.is_some() {
            look.first = -LIST_STEP;
        }
        let shape = self.shape(node, &look, frame);
        let label = lead.map(|lead| {
            let plain = Ink::of(&Default::default(), look.text.size);
            format!("{{{} {}\\tab }}", self.face(&look, &plain), escaped(lead))
        });
        format!("{shape}{}{}{END}", label.unwrap_or_default(), self.inline(inline, &look, frame.room))
    }

    fn list(&mut self, list: &Node, frame: &Frame) -> Vec<String> {
        let mut places = entered(list, &frame.lists);
        let place = places[places.len() - 1].clone();
        let mut made = Vec::new();
        for (index, item) in list.children().iter().enumerate() {
            step(&mut places, index);
            let inner = frame.listed(places.iter().take(LEVELS).cloned().collect());
            let lead = label(&place, index, item);
            let mut children = item.children().iter();
            match children.next() {
                Some(first) if first.inline().is_some() => made.extend(self.block(first, (&inner, Some(&lead)))),
                Some(first) => {
                    made.extend(self.block(&Node::paragraph(), (&inner, Some(&lead))));
                    made.extend(self.block(first, (&inner, None)));
                }
                None => {}
            }
            made.extend(children.flat_map(|child| self.block(child, (&inner, None))).collect::<Vec<_>>());
        }
        made
    }

    fn block(&mut self, node: &Arc<Node>, (frame, lead): (&Frame, Option<&str>)) -> Vec<String> {
        match (&node.body, node.kind) {
            (Body::Text(inline), _) => vec![self.text_block(node, inline, (frame, lead))],
            (_, Kind::Rule) => vec![format!("{{\\pard{}\\brdrb\\brdrs\\brdrw10\\sa120{END}", if frame.in_table { "\\intbl" } else { "" })],
            (_, Kind::PageBreak) if frame.in_table => Vec::new(),
            (_, Kind::PageBreak) => vec!["\\page\n".to_owned()],
            (_, Kind::Table) if frame.in_table => self.blocks(&rows_as_lines(node), frame),
            (_, Kind::Table) => vec![self.table(node, frame)],
            (_, Kind::Quote) => self.blocks(node.children(), &frame.quoted()),
            (_, kind) if kind.is_list() => self.list(node, frame),
            _ => self.blocks(node.children(), frame),
        }
    }

    pub fn blocks(&mut self, nodes: &[Arc<Node>], frame: &Frame) -> Vec<String> {
        nodes.iter().flat_map(|node| self.block(node, (frame, None))).collect()
    }

    fn tables(&self) -> String {
        let fonts: String = self.fonts.entries.iter().enumerate().map(|(index, name)| format!("{{\\f{index}\\fnil {};}}", escaped(name))).collect();
        let colors: String = self.colors.iter().map(|color| format!("\\red{}\\green{}\\blue{};", color.red, color.green, color.blue)).collect();
        format!("{{\\fonttbl{fonts}}}{{\\colortbl;{colors}}}")
    }
}

fn layout(story: &Story) -> String {
    let sheet = &story.sheet;
    let sides = [("paperw", sheet.width), ("paperh", sheet.height), ("margl", sheet.left), ("margr", sheet.right), ("margt", sheet.top), ("margb", sheet.bottom)];
    let mut made: String = sides.iter().map(|(word, size)| format!("\\{word}{}", twips(*size))).collect();
    let first = sheet.first_number;
    let flags = [(sheet.width > sheet.height, "\\landscape".to_owned()), (first != 1, format!("\\pgnstart{first}\\pgnstarts{first}\\pgnrestart")), (story.lines().has_roman_numbers(), "\\pgnucrm".to_owned()), (story.has("differentOddEven"), "\\facingp".to_owned()), (story.has("differentFirstPage"), "\\titlepg".to_owned()), (sheet.columns > 1, format!("\\cols{}\\colsx{}", sheet.columns, twips(sheet.column_gap))), (sheet.columns > 1 && sheet.column_line, "\\linebetcol".to_owned())];
    made.extend(flags.into_iter().filter(|(on, _)| *on).map(|(_, words)| words));
    made
}

fn regions(story: &Story) -> String {
    let width = twips(story.sheet.content_width());
    let is_split = story.has("differentOddEven");
    let mut kinds = vec![(MarginOf::Every, if is_split { "r" } else { "" })];
    kinds.extend(is_split.then_some((MarginOf::Even, "l")));
    kinds.extend(story.has("differentFirstPage").then_some((MarginOf::First, "f")));
    let region = |(margin, suffix): (MarginOf, &str), header: bool| {
        let zones = story.lines().patterns(margin, header);
        if zones.iter().all(String::is_empty) {
            return String::new();
        }
        let name = if header { "header" } else { "footer" };
        format!("{{\\{name}{suffix}\\pard\\tqc\\tx{}\\tqr\\tx{width}\\fs18 {}\\tab {}\\tab {}\\par}}\n", width / 2, zone(&zones[0]), zone(&zones[1]), zone(&zones[2]))
    };
    kinds.into_iter().map(|kind| region(kind, true) + &region(kind, false)).collect()
}

pub(super) fn rtf(story: &Story) -> Vec<u8> {
    let mut writer = Rtf::new(&story.sheet);
    let body = writer.blocks(&story.flat.blocks, &Frame::page(&story.sheet)).concat();
    let about = format!("{{\\info{{\\title {}}}{{\\author {}}}}}", escaped(story.title), escaped(&story.author()));
    format!("{{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{}{about}\\ftnbj\\aenddoc\\fet2{}\n{}{body}}}", writer.tables(), layout(story), regions(story)).into_bytes()
}
