use super::bullets::{entered, label, step};
use super::css;
use super::frame::{CellPlan, Frame, TablePlan};
use super::paint::{hex, Ink, Registry};
use super::photos::{alt, shown, Gallery};
use super::xml::escaped;
use crate::atom::{Atom, AtomKind};
use crate::inline::{Inline, Picture, Piece};
use crate::look::{block_look, color};
use crate::markers::ListPlace;
use crate::marks::Marks;
use crate::node::{Body, Kind, Node};
use crate::pictures::dimensions;
use crate::sheet::Sheet;
use office_paint::{mathml, Color};
use std::sync::Arc;

const BOX_FILL: Color = Color::WHITE;
const BOX_EDGE: Color = Color::rgb(0x94, 0xa3, 0xb8);
const PLAIN_TYPES: [&str; 13] = ["disc", "circle", "square", "decimal", "decimal-leading-zero", "lower-alpha", "upper-alpha", "lower-latin", "upper-latin", "lower-roman", "upper-roman", "none", "multi-outline"];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Dialect {
    Web,
    Word,
    Book,
}

pub(super) struct Markup<'a> {
    sheet: &'a Sheet,
    dialect: Dialect,
    pub blocks: Registry,
    pub cells: Registry,
    pub notes: Vec<String>,
    pub gallery: Option<Gallery>,
    lead: Option<String>,
}

fn spaced(text: &str) -> String {
    escaped(text).replace('\t', "\u{2003}").replace("  ", " \u{a0}")
}

fn marked(text: String, marks: &Marks, around: f32) -> String {
    let ink = Ink::of(marks, around);
    let style = css::ink(&ink);
    let mut made = if style.is_empty() { text } else { format!("<span style=\"{style}\">{text}</span>") };
    for tag in css::tags(&ink) {
        made = format!("<{tag}>{made}</{tag}>");
    }
    match ink.link {
        Some(address) => format!("<a href=\"{}\">{made}</a>", escaped(&address)),
        None => made,
    }
}

fn is_plain(place: &ListPlace) -> bool {
    place.kind != Kind::TaskList && PLAIN_TYPES.contains(&place.style.as_str())
}

impl<'a> Markup<'a> {
    pub fn new(sheet: &'a Sheet, dialect: Dialect, gallery: Option<Gallery>) -> Self {
        Self { sheet, dialect, gallery, blocks: Registry::default(), cells: Registry::default(), notes: Vec::new(), lead: None }
    }

    pub fn classes(&self) -> String {
        let named = |prefix: &str, registry: &Registry| registry.entries.iter().enumerate().map(|(index, css)| format!(".{prefix}{}{{{css}}}", index + 1)).collect::<String>();
        named("p", &self.blocks) + &named("c", &self.cells)
    }

    fn picture(&mut self, picture: &Picture, room: f32) -> String {
        let words = escaped(&alt(picture));
        let place = match &mut self.gallery {
            Some(gallery) => gallery.place(picture).map(|(path, photo)| (path, photo.shown(picture, room))),
            None => picture.source().zip(dimensions(picture)).map(|(source, size)| (escaped(source), shown(picture, size, room))),
        };
        match place {
            Some((path, (width, height))) => format!("<img src=\"{path}\" alt=\"{words}\" width=\"{}\" height=\"{}\"/>", width.round(), height.round()),
            None => format!("<span>[{words}]</span>"),
        }
    }

    fn note(&mut self, atom: &Atom) -> String {
        self.notes.push(atom.word("text"));
        let number = self.notes.len();
        match self.dialect {
            Dialect::Book => format!("<sup><a epub:type=\"noteref\" href=\"notes.xhtml#n{number}\">{number}</a></sup>"),
            _ => format!("<sup><a id=\"ref-{number}\" href=\"#note-{number}\">{number}</a></sup>"),
        }
    }

    fn equation(&self, atom: &Atom, marks: &Marks, around: f32) -> String {
        let equation = atom.equation();
        let made = mathml(&equation.latex, equation.display).unwrap_or_else(|| escaped(&equation.latex));
        let mut style = if equation.size == 100.0 { String::new() } else { format!("font-size:{}%;", equation.size) };
        if let Some(color) = equation.color {
            style += &format!("color:#{};", hex(color));
        }
        if equation.boxed {
            style += "border:1px solid;padding:3px 7px;";
        }
        let made = if style.is_empty() { made } else { format!("<span style=\"{style}\">{made}</span>") };
        marked(made, marks, around)
    }

    fn inline(&mut self, inline: &Inline, (around, room): (f32, f32)) -> String {
        let mut made = self.lead.take().map(|lead| format!("{} ", escaped(&lead))).unwrap_or_default();
        for (range, run) in inline.ranges() {
            made += &match &run.piece {
                Piece::Text => marked(spaced(&inline.text[range]), &run.marks, around),
                Piece::Break => "<br/>".to_owned(),
                Piece::Image(picture) => self.picture(picture, room),
                Piece::Atom(atom) if atom.kind == AtomKind::Note => self.note(atom),
                Piece::Atom(atom) => self.equation(atom, &run.marks, around),
            };
        }
        if made.is_empty() { "<br/>".to_owned() } else { made }
    }

    fn text_block(&mut self, node: &Node, inline: &Inline, frame: &Frame) -> String {
        let look = block_look(node, self.sheet, &frame.around);
        let is_heading = node.kind == Kind::Heading;
        let class = self.blocks.number(css::block(&look, self.sheet, is_heading));
        if node.kind == Kind::CodeBlock {
            return format!("<pre class=\"p{class}\">{}</pre>", escaped(&inline.text));
        }
        let tag = if is_heading { format!("h{}", node.level().clamp(1, 6)) } else { "p".to_owned() };
        format!("<{tag} class=\"p{class}\">{}</{tag}>", self.inline(inline, (look.text.size, frame.room)))
    }

    fn list(&mut self, list: &Node, frame: &Frame) -> String {
        let mut places = entered(list, &frame.lists);
        let place = places[places.len() - 1].clone();
        let is_plain = is_plain(&place);
        let mut items = String::new();
        for (index, item) in list.children().iter().enumerate() {
            step(&mut places, index);
            if !is_plain {
                self.lead = Some(label(&place, index, item));
            }
            items += &format!("<li>{}</li>", self.write(item.children(), &frame.listed(places.clone())));
            self.lead = None;
        }
        let kind = match place.style.as_str() {
            _ if !is_plain => "none",
            "multi-outline" => ["decimal", "lower-alpha", "lower-roman"][place.numbers.len() % 3],
            style => style,
        };
        let is_numbered = list.kind == Kind::OrderedList && is_plain;
        let (tag, start) = if is_numbered { ("ol", format!(" start=\"{}\"", place.first)) } else { ("ul", String::new()) };
        format!("<{tag}{start} style=\"list-style-type:{kind}\">{items}</{tag}>")
    }

    fn cell(&mut self, plan: &CellPlan) -> String {
        let class = self.cells.number(css::cell(plan));
        let tag = if plan.node.kind == Kind::HeaderCell { "th" } else { "td" };
        let span = |name: &str, count: usize| if count > 1 { format!(" {name}=\"{count}\"") } else { String::new() };
        let spans = span("colspan", plan.spot.columns) + &span("rowspan", plan.spot.rows);
        format!("<{tag} class=\"c{class}\"{spans}>{}</{tag}>", self.write(plan.node.children(), &plan.frame))
    }

    fn table(&mut self, table: &Node, frame: &Frame) -> String {
        let plan = TablePlan::of(table, frame);
        let columns: String = plan.widths.iter().map(|width| format!("<col style=\"width:{}px\"/>", width.round())).collect();
        let rows: String = (0..plan.grid.rows).map(|row| {
            let cells: String = plan.cells.iter().filter(|cell| cell.spot.row == row).map(|cell| self.cell(cell)).collect();
            format!("<tr>{cells}</tr>")
        }).collect();
        let place = match table.word("tableAlign").as_deref() {
            Some("center") => "margin:8pt auto",
            Some("right") => "margin:8pt 0 8pt auto",
            _ => "margin:8pt 0",
        };
        let width = plan.widths.iter().sum::<f32>().round();
        format!("<table style=\"border-collapse:collapse;width:{width}px;{place}\"><colgroup>{columns}</colgroup><tbody>{rows}</tbody></table>")
    }

    fn page_break(&self) -> String {
        match self.dialect {
            Dialect::Word => "<br clear=\"all\" style=\"page-break-before:always\"/>".to_owned(),
            _ => "<div style=\"page-break-after:always\"></div>".to_owned(),
        }
    }

    fn holder(&mut self, node: &Node, frame: &Frame) -> String {
        let inside = self.write(node.children(), frame);
        let style = match node.kind {
            Kind::Quote => return format!("<blockquote>{inside}</blockquote>"),
            Kind::Columns => format!("column-count:{}", node.number("count").unwrap_or(2.0).clamp(1.0, 8.0) as usize),
            Kind::TextBox if node.word("wordShape").is_none() => {
                let paint = |key: &str, usual: Color| hex(node.word(key).and_then(|text| color(&text)).unwrap_or(usual));
                format!("border:1px solid #{};background:#{};padding:8px 12px;margin:8pt 0", paint("stroke", BOX_EDGE), paint("fill", BOX_FILL))
            }
            _ => return inside,
        };
        format!("<div style=\"{style}\">{inside}</div>")
    }

    pub fn write(&mut self, nodes: &[Arc<Node>], frame: &Frame) -> String {
        nodes.iter().map(|node| match (&node.body, node.kind) {
            (Body::Text(inline), _) => self.text_block(node, inline, frame),
            (_, Kind::Rule) => "<hr/>".to_owned(),
            (_, Kind::PageBreak) => self.page_break(),
            (_, Kind::Table) => self.table(node, frame),
            (_, Kind::Quote) => self.holder(node, &frame.quoted()),
            (_, kind) if kind.is_list() => self.list(node, frame),
            _ => self.holder(node, frame),
        }).collect()
    }
}
