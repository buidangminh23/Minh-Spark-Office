use super::bullets::{entered, label, step};
use super::frame::{CellPlan, Frame, TablePlan};
use super::latex_text::{add, address, escaped, is_safe_math};
use super::lines::rows_as_lines;
use super::paint::{hex, Ink};
use super::photos::{alt, Gallery};
use super::story::Story;
use super::{Made, Part};
use crate::atom::{Atom, AtomKind};
use crate::format::TextAlign;
use crate::inline::{Inline, Picture, Piece};
use crate::look::{block_look, Script, INK};
use crate::marks::Marks;
use crate::node::{Body, Kind, Node};
use crate::sheet::Sheet;
use std::sync::Arc;

const SECTIONS: [&str; 6] = ["section", "subsection", "subsubsection", "paragraph", "subparagraph", "subparagraph"];
const PER_CENTIMETRE: f32 = 37.795_277;
const DEEPEST: usize = 4;
const LINE_BREAK: &str = "\\\\\n";
const CELL_BREAK: &str = "\\newline\n";
const VERBATIM_END: &str = "\\end{verbatim}";

struct Latex<'a> {
    sheet: &'a Sheet,
    gallery: Gallery,
}

fn cm(size: f32) -> String {
    format!("{:.2}cm", size / PER_CENTIMETRE)
}

fn marked(text: &str, marks: &Marks) -> String {
    let ink = Ink::of(marks, 0.0);
    let script = match ink.script {
        Script::Raised => (true, "textsuperscript"),
        Script::Lowered => (true, "textsubscript"),
        Script::Plain => (false, ""),
    };
    let known = [(ink.is_code, "texttt"), (ink.bold, "textbf"), (ink.italic, "textit"), (ink.underline, "uline"), (ink.strike, "sout"), script];
    let mut made = text.to_owned();
    for (_, command) in known.iter().filter(|(on, _)| *on) {
        made = format!("\\{command}{{{made}}}");
    }
    if let Some(color) = ink.color.filter(|color| *color != INK) {
        made = format!("\\textcolor[HTML]{{{}}}{{{made}}}", hex(color).to_uppercase());
    }
    ink.link.map_or(made.clone(), |link| format!("\\href{{{}}}{{{made}}}", address(&link)))
}

fn equation(atom: &Atom, in_table: bool) -> String {
    let equation = atom.equation();
    if !is_safe_math(&equation.latex) {
        return format!("\\texttt{{{}}}", escaped(&equation.latex));
    }
    let latex = equation.latex.trim().replace(['\n', '\r'], " ");
    if equation.display && !in_table { format!("\\[{latex}\\]") } else { format!("${latex}$") }
}

fn code(text: &str, in_table: bool) -> String {
    if !in_table && !text.contains(VERBATIM_END) {
        return format!("\\begin{{verbatim}}\n{text}\n\\end{{verbatim}}\n\n");
    }
    let lines: Vec<String> = text.lines().map(|line| format!("\\texttt{{{}}}", escaped(line).replace(' ', "~"))).collect();
    format!("{}\n\n", lines.join(CELL_BREAK))
}

impl Latex<'_> {
    fn picture(&mut self, picture: &Picture, room: f32) -> String {
        let Some((path, photo)) = self.gallery.place(picture) else { return format!("{{[}}{}{{]}}", escaped(&alt(picture))) };
        format!("\\includegraphics[width={}]{{{path}}}", cm(photo.shown(picture, room).0))
    }

    fn inline(&mut self, inline: &Inline, frame: &Frame) -> String {
        let mut made = String::new();
        for (range, run) in inline.ranges() {
            let part = match &run.piece {
                Piece::Text => marked(&escaped(&inline.text[range]), &run.marks),
                Piece::Break if frame.in_table => CELL_BREAK.to_owned(),
                Piece::Break if made.trim().is_empty() => "\\leavevmode\\\\\n".to_owned(),
                Piece::Break => LINE_BREAK.to_owned(),
                Piece::Image(picture) => self.picture(picture, frame.room),
                Piece::Atom(atom) if atom.kind == AtomKind::Note => format!("\\footnote{{{}}}", escaped(&atom.word("text")).replace('\n', " ")),
                Piece::Atom(atom) => equation(atom, frame.in_table),
            };
            add(&mut made, &part);
        }
        made
    }

    fn text_block(&mut self, node: &Node, inline: &Inline, frame: &Frame) -> String {
        if node.kind == Kind::CodeBlock {
            return code(&inline.text, frame.in_table);
        }
        let made = self.inline(inline, frame);
        if node.kind == Kind::Heading {
            let command = if frame.in_table || !frame.lists.is_empty() { "textbf" } else { SECTIONS[usize::from(node.level().clamp(1, 6)) - 1] };
            return format!("\\{command}{{{made}}}\n\n");
        }
        if made.trim().is_empty() {
            return String::new();
        }
        let holder = match block_look(node, self.sheet, &frame.around).align {
            TextAlign::Center => "center",
            TextAlign::Right => "flushright",
            _ => return format!("{made}\n\n"),
        };
        if frame.in_table {
            let command = if holder == "center" { "\\centering" } else { "\\raggedleft" };
            return format!("{{{command} {made}\\par}}\n\n");
        }
        format!("\\begin{{{holder}}}\n{made}\n\\end{{{holder}}}\n\n")
    }

    fn list(&mut self, list: &Node, frame: &Frame) -> String {
        let mut places = entered(list, &frame.lists);
        let place = places[places.len() - 1].clone();
        let is_plain = list.kind == Kind::OrderedList && place.style == "decimal" && places.len() == 1;
        let mut items = String::new();
        for (index, item) in list.children().iter().enumerate() {
            step(&mut places, index);
            let head = match list.kind {
                Kind::TaskList => (if item.flag("checked") { "\\item[$\\boxtimes$]" } else { "\\item[$\\square$]" }).to_owned(),
                Kind::BulletList => "\\item".to_owned(),
                _ if is_plain => "\\item".to_owned(),
                _ => format!("\\item[{{{}}}]", escaped(&label(&place, index, item))),
            };
            let body = self.write(item.children(), &frame.listed(places.clone()));
            let body = body.trim();
            items += &if places.len() > DEEPEST { format!("{} {body}\n\n", escaped(&label(&place, index, item))) } else { format!("{head} {body}\n") };
        }
        if places.len() > DEEPEST || items.is_empty() {
            return items;
        }
        let holder = if is_plain { "enumerate" } else { "itemize" };
        let start = if is_plain && place.first != 1 { format!("\\setcounter{{enumi}}{{{}}}\n", place.first as i64 - 1) } else { String::new() };
        format!("\\begin{{{holder}}}\n{start}{items}\\end{{{holder}}}\n\n")
    }

    fn cell(&mut self, cell: &CellPlan) -> String {
        let made = self.write(cell.node.children(), &cell.frame);
        let made = made.trim();
        if cell.node.kind == Kind::HeaderCell && !made.contains("\n\n") { format!("\\textbf{{{made}}}") } else { made.to_owned() }
    }

    fn row(&mut self, plan: &TablePlan, row: usize) -> String {
        let mut cells = Vec::new();
        let mut column = 0;
        while column < plan.grid.columns {
            let Some(cell) = plan.covering(row, column) else {
                cells.push(String::new());
                column += 1;
                continue;
            };
            let words = if cell.spot.row == row { self.cell(cell) } else { String::new() };
            let across = cell.spot.columns;
            let edge = if column == 0 { "|" } else { "" };
            cells.push(if across > 1 { format!("\\multicolumn{{{across}}}{{{edge}p{{{}}}|}}{{{words}}}", cm(cell.frame.room)) } else { words });
            column += across;
        }
        format!("{} \\\\{}\n", cells.join(" & "), rules(plan, row))
    }

    fn table(&mut self, table: &Node, frame: &Frame) -> String {
        if frame.in_table {
            return self.write(&rows_as_lines(table), frame);
        }
        let plan = TablePlan::of(table, frame);
        let rows: String = (0..plan.grid.rows).map(|row| self.row(&plan, row)).collect();
        format!("\\begin{{center}}\n\\begin{{tabularx}}{{\\linewidth}}{{|{}}}\n\\hline\n{rows}\\end{{tabularx}}\n\\end{{center}}\n\n", "X|".repeat(plan.grid.columns))
    }

    fn write(&mut self, nodes: &[Arc<Node>], frame: &Frame) -> String {
        nodes.iter().map(|node| match (&node.body, node.kind) {
            (Body::Text(inline), _) => self.text_block(node, inline, frame),
            (_, Kind::Rule) => "\\noindent\\rule{\\linewidth}{0.4pt}\n\n".to_owned(),
            (_, Kind::PageBreak) if frame.in_table => String::new(),
            (_, Kind::PageBreak) => "\\newpage\n\n".to_owned(),
            (_, Kind::Table) => self.table(node, frame),
            (_, Kind::Quote) if frame.in_table => self.write(node.children(), &frame.quoted()),
            (_, Kind::Quote) => format!("\\begin{{quote}}\n{}\\end{{quote}}\n\n", self.write(node.children(), &frame.quoted())),
            (_, kind) if kind.is_list() => self.list(node, frame),
            _ => self.write(node.children(), frame),
        }).collect()
    }
}

fn rules(plan: &TablePlan, row: usize) -> String {
    let goes_on = |column: &usize| plan.covering(row, *column).is_some_and(|cell| cell.spot.row + cell.spot.rows > row + 1);
    if !(0..plan.grid.columns).any(|column| goes_on(&column)) {
        return " \\hline".to_owned();
    }
    (0..plan.grid.columns).filter(|column| !goes_on(column)).map(|column| format!(" \\cline{{{0}-{0}}}", column + 1)).collect()
}

fn preamble(story: &Story) -> String {
    let sheet = &story.sheet;
    let size = (sheet.text.size * 0.75).round().clamp(10.0, 12.0);
    let paper = format!("paperwidth={},paperheight={},top={},bottom={},left={},right={}", cm(sheet.width), cm(sheet.height), cm(sheet.top), cm(sheet.bottom), cm(sheet.left), cm(sheet.right));
    let author = story.property("author").unwrap_or_default();
    format!("\\documentclass[{size}pt]{{article}}\n\\usepackage[T5]{{fontenc}}\n\\usepackage[utf8]{{inputenc}}\n\\usepackage[vietnamese]{{babel}}\n\\usepackage{{amsmath,amssymb,graphicx,tabularx,xcolor,hyperref}}\n\\usepackage[normalem]{{ulem}}\n\\usepackage[{paper}]{{geometry}}\n\\title{{{}}}\n\\author{{{}}}\n\\date{{}}\n\\begin{{document}}\n\n", escaped(story.title), escaped(&author))
}

pub(super) fn latex(story: &Story) -> Made {
    let mut writer = Latex { sheet: &story.sheet, gallery: Gallery::new("images/", "anh-") };
    let body = writer.write(&story.flat.blocks, &Frame::page(&story.sheet));
    let file = format!("{}{body}\\end{{document}}\n", preamble(story)).into_bytes();
    if writer.gallery.parts.is_empty() {
        return Made::File(file);
    }
    let parts: Vec<Part> = std::iter::once(("tai-lieu.tex".to_owned(), file)).chain(writer.gallery.parts).collect();
    Made::Package(parts)
}
