use super::bullets::{entered, label, step};
use super::frame::{Frame, TablePlan};
use super::odt_styles::{block_shape, block_text, cm, is_counted, Styles};
use super::paint::{Ink, LINK};
use super::photos::{alt, Gallery};
use super::xml::escaped;
use crate::atom::{Atom, AtomKind};
use crate::inline::{Inline, Picture, Piece, Run};
use crate::look::{block_look, BlockLook};
use crate::markers::{Bullet, ListPlace};
use crate::node::{Body, Kind, Node};
use crate::sheet::Sheet;
use std::sync::Arc;

const QUOTE_LEFT: f32 = 37.8;
const LIST_STEP: f32 = 24.0;
const COVERED: &str = "<table:covered-table-cell/>";
const EMPTY: &str = "<text:p text:style-name=\"Standard\"/>";

pub(super) struct Odt<'a> {
    sheet: &'a Sheet,
    pub styles: Styles,
    pub gallery: Gallery,
    notes: usize,
    drawings: usize,
    start: Option<usize>,
    lead: Option<String>,
}

pub(super) fn spaced(text: &str) -> String {
    let mut made = String::new();
    let mut rest = text;
    while let Some(at) = rest.find([' ', '\t', '\n']) {
        made += &escaped(&rest[..at]);
        rest = &rest[at..];
        let blanks = rest.len() - rest.trim_start_matches(' ').len();
        match blanks {
            0 => {
                made += if rest.starts_with('\t') { "<text:tab/>" } else { "<text:line-break/>" };
                rest = &rest[1..];
            }
            1 if !made.is_empty() => {
                made.push(' ');
                rest = &rest[1..];
            }
            _ => {
                made += &format!("<text:s text:c=\"{blanks}\"/>");
                rest = &rest[blanks..];
            }
        }
    }
    made + &escaped(rest)
}

impl<'a> Odt<'a> {
    pub fn new(sheet: &'a Sheet) -> Self {
        let start = Some(sheet.first_number).filter(|first| *first != 1);
        Self { sheet, styles: Styles::default(), gallery: Gallery::new("Pictures/", "anh-"), notes: 0, drawings: 0, start, lead: None }
    }

    fn words(&mut self, text: &str, run: &Run, look: &BlockLook) -> String {
        let mut ink = Ink::of(&run.marks, look.text.size);
        if ink.link.is_some() {
            ink.underline = true;
            ink.color = ink.color.or(Some(LINK));
        }
        let made = match self.styles.text(&ink, look) {
            Some(style) => format!("<text:span text:style-name=\"{style}\">{}</text:span>", spaced(text)),
            None => spaced(text),
        };
        match ink.link {
            Some(address) => format!("<text:a xlink:type=\"simple\" xlink:href=\"{}\">{made}</text:a>", escaped(&address)),
            None => made,
        }
    }

    fn picture(&mut self, picture: &Picture, room: f32) -> String {
        let words = escaped(&alt(picture));
        let Some((path, photo)) = self.gallery.place(picture) else { return format!("[{words}]") };
        let (width, height) = photo.shown(picture, room);
        self.drawings += 1;
        format!("<draw:frame draw:name=\"Image{}\" text:anchor-type=\"as-char\" svg:width=\"{}\" svg:height=\"{}\"><draw:image xlink:href=\"{path}\" xlink:type=\"simple\" xlink:show=\"embed\" xlink:actuate=\"onLoad\"/><svg:desc>{words}</svg:desc></draw:frame>", self.drawings, cm(width), cm(height))
    }

    fn note(&mut self, atom: &Atom) -> String {
        self.notes += 1;
        let (class, number) = (if atom.is_end_note() { "endnote" } else { "footnote" }, self.notes);
        format!("<text:note text:id=\"ftn{number}\" text:note-class=\"{class}\"><text:note-citation>{number}</text:note-citation><text:note-body><text:p text:style-name=\"Standard\">{}</text:p></text:note-body></text:note>", spaced(&atom.word("text")))
    }

    fn inline(&mut self, inline: &Inline, look: &BlockLook, room: f32) -> String {
        inline.ranges().map(|(range, run)| match &run.piece {
            Piece::Text => self.words(&inline.text[range], run, look),
            Piece::Break => "<text:line-break/>".to_owned(),
            Piece::Image(picture) => self.picture(picture, room),
            Piece::Atom(atom) if atom.kind == AtomKind::Note => self.note(atom),
            Piece::Atom(atom) => self.words(&atom.label(), run, look),
        }).collect()
    }

    fn text_block(&mut self, node: &Node, inline: &Inline, frame: &Frame) -> String {
        let look = block_look(node, self.sheet, &frame.around);
        let quote = if frame.quotes > 0 { QUOTE_LEFT + LIST_STEP * (frame.quotes - 1) as f32 } else { 0.0 };
        let start = self.start.take_if(|_| !frame.in_table && frame.lists.is_empty()).map(|start| format!(" style:page-number=\"{start}\"")).unwrap_or_default();
        let mut shape = block_shape(&look, (quote, &start));
        if !frame.lists.is_empty() {
            shape = shape.replace(&format!(" fo:margin-left=\"{}\"", cm(look.left + quote)), "").replace(&format!(" fo:text-indent=\"{}\"", cm(look.first)), "");
        }
        let style = self.styles.paragraph(node, (&shape, &block_text(&look)));
        let lead = self.lead.take().map(|lead| format!("{} ", escaped(&lead))).unwrap_or_default();
        let made = lead + &self.inline(inline, &look, frame.room);
        match node.kind {
            Kind::Heading => format!("<text:h text:style-name=\"{style}\" text:outline-level=\"{}\">{made}</text:h>", node.level().clamp(1, 6)),
            _ => format!("<text:p text:style-name=\"{style}\">{made}</text:p>"),
        }
    }

    fn needs_label(place: &ListPlace) -> bool {
        place.kind == Kind::TaskList || (!is_counted(place) && !matches!(place.bullet(0), Bullet::Shape(_)))
    }

    fn list(&mut self, list: &Node, frame: &Frame) -> String {
        let mut places = entered(list, &frame.lists);
        let place = places[places.len() - 1].clone();
        let style = self.styles.list(&place, frame.lists.len());
        let mut items = String::new();
        for (index, item) in list.children().iter().enumerate() {
            step(&mut places, index);
            if Self::needs_label(&place) {
                self.lead = Some(label(&place, index, item));
            }
            items += &format!("<text:list-item>{}</text:list-item>", self.write(item.children(), &frame.listed(places.clone())));
            self.lead = None;
        }
        format!("<text:list text:style-name=\"{style}\">{items}</text:list>")
    }

    fn table(&mut self, table: &Node, frame: &Frame) -> String {
        let plan = TablePlan::of(table, frame);
        let style = self.styles.table(table, &plan);
        let columns: String = plan.widths.iter().map(|width| format!("<table:table-column table:style-name=\"{}\"/>", self.styles.column(*width))).collect();
        let rows: Vec<String> = (0..plan.grid.rows).map(|row| format!("<table:table-row>{}</table:table-row>", self.row(&plan, row))).collect();
        let (heads, rest) = rows.split_at(plan.heads(table).min(rows.len().saturating_sub(1)));
        let heads = if heads.is_empty() { String::new() } else { format!("<table:table-header-rows>{}</table:table-header-rows>", heads.concat()) };
        format!("<table:table table:style-name=\"{style}\">{columns}{heads}{}</table:table>", rest.concat())
    }

    fn row(&mut self, plan: &TablePlan, row: usize) -> String {
        let cell = |column: usize| match plan.covering(row, column) {
            None => format!("<table:table-cell office:value-type=\"string\">{EMPTY}</table:table-cell>"),
            Some(cell) if (cell.spot.row, cell.spot.column) != (row, column) => COVERED.to_owned(),
            Some(cell) => {
                let span = |name: &str, count: usize| if count > 1 { format!(" table:number-{name}-spanned=\"{count}\"") } else { String::new() };
                let spans = span("columns", cell.spot.columns) + &span("rows", cell.spot.rows);
                let style = self.styles.cell(cell);
                format!("<table:table-cell table:style-name=\"{style}\"{spans} office:value-type=\"string\">{}</table:table-cell>", self.write(cell.node.children(), &cell.frame))
            }
        };
        (0..plan.grid.columns).map(cell).collect()
    }

    pub fn write(&mut self, nodes: &[Arc<Node>], frame: &Frame) -> String {
        nodes.iter().map(|node| match (&node.body, node.kind) {
            (Body::Text(inline), _) => self.text_block(node, inline, frame),
            (_, Kind::Rule) => "<text:p text:style-name=\"Rule\"/>".to_owned(),
            (_, Kind::PageBreak) if frame.in_table => String::new(),
            (_, Kind::PageBreak) => "<text:p text:style-name=\"BreakAfter\"/>".to_owned(),
            (_, Kind::Table) => self.table(node, frame),
            (_, Kind::Quote) => self.write(node.children(), &frame.quoted()),
            (_, kind) if kind.is_list() => self.list(node, frame),
            _ => self.write(node.children(), frame),
        }).collect()
    }
}
