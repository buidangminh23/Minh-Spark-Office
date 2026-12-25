use super::frame::{CellPlan, Frame, TablePlan};
use super::rtf::{twips, Rtf, END};
use crate::node::Node;

const GAP: &str = "{\\pard\\sa0\\fs8\\par}\n";
const EMPTY_CELL: &str = "{\\pard\\intbl \\cell}\n";
const SIDES: [&str; 4] = ["t", "r", "b", "l"];

impl Rtf<'_> {
    fn borders(&mut self, plan: &CellPlan) -> String {
        let lines = SIDES.iter().zip(plan.look.borders).filter_map(|(side, line)| Some((side, line?)));
        lines.map(|(side, (width, color))| format!("\\clbrdr{side}\\brdrs\\brdrw{}\\brdrcf{}", twips(width as f32), self.color(color))).collect()
    }

    fn cell_shape(&mut self, plan: &CellPlan, (row, right): (usize, i32)) -> String {
        let merged = match plan.spot.rows {
            1 => "",
            _ if plan.spot.row == row => "\\clvmgf",
            _ => "\\clvmrg",
        };
        let low = match plan.low {
            "middle" => "\\clvertalc",
            "bottom" => "\\clvertalb",
            _ => "",
        };
        let fill = plan.look.fill.map(|fill| format!("\\clcbpat{}", self.color(fill))).unwrap_or_default();
        format!("{merged}{low}{}{fill}\\cellx{right}", self.borders(plan))
    }

    fn cell_words(&mut self, plan: &CellPlan, row: usize) -> String {
        if plan.spot.row != row {
            return EMPTY_CELL.to_owned();
        }
        let mut blocks = self.blocks(plan.node.children(), &plan.frame);
        let Some(last) = blocks.pop() else { return EMPTY_CELL.to_owned() };
        let last = last.strip_suffix(END).map_or_else(|| EMPTY_CELL.to_owned(), |words| format!("{words}\\cell}}\n"));
        blocks.concat() + &last
    }

    pub fn table(&mut self, table: &Node, frame: &Frame) -> String {
        let plan = TablePlan::of(table, frame);
        let heads = plan.heads(table);
        let place = match table.word("tableAlign").as_deref() {
            Some("center") => "\\trqc",
            Some("right") => "\\trqr",
            _ => "",
        };
        let mut made = String::new();
        for row in 0..plan.grid.rows {
            let head = if row < heads { "\\trhdr" } else { "" };
            let mut shapes = format!("{{\\trowd\\trgaph108{place}{head}");
            let mut words = String::new();
            let mut column = 0;
            while column < plan.grid.columns {
                let Some(cell) = plan.covering(row, column) else {
                    column += 1;
                    shapes += &format!("\\cellx{}", twips(plan.widths[..column].iter().sum()));
                    words += EMPTY_CELL;
                    continue;
                };
                column = cell.spot.column + cell.spot.columns;
                shapes += &self.cell_shape(cell, (row, twips(plan.widths[..column].iter().sum())));
                words += &self.cell_words(cell, row);
            }
            made += &format!("{shapes}\n{words}\\row}}\n");
        }
        made + GAP
    }
}
