use crate::flow::{Flow, Room};
use crate::node::{Kind, Node};
use crate::tables::{widths, Grid, Spot};
use crate::turned::{across, Turned, ENDLESS};
use crate::units::{PieceBody, TextUnit, Words};

const SLACK: f32 = 1.0;

#[derive(Clone, Copy, Default)]
struct Need {
    least: f32,
    most: f32,
}

impl Words {
    fn across(&self) -> (f32, f32) {
        let clusters = self.block.layout().lines().flat_map(|line| line.runs().flat_map(|run| run.clusters().map(|cluster| (cluster.is_space_or_nbsp(), cluster.advance())).collect::<Vec<_>>()));
        let (least, _) = clusters.fold((0.0_f32, 0.0_f32), |(widest, word), (space, advance)| {
            let word = if space { 0.0 } else { word + advance };
            (widest.max(word), word)
        });
        (least / self.block.scale(), self.block.width())
    }
}

impl TextUnit {
    pub fn across(&self) -> (f32, f32) {
        let sizes = self.pieces.iter().map(|piece| match &piece.body {
            PieceBody::Text(words) => words.across(),
            PieceBody::Image { width, .. } => (*width, *width),
        });
        sizes.fold((0.0, 0.0), |most, size| (f32::max(most.0, size.0), f32::max(most.1, size.1)))
    }
}

fn spread(needs: &mut [Need], need: Need) {
    let (least, most) = needs.iter().fold((0.0, 0.0), |sum, own| (sum.0 + own.least, sum.1 + own.most));
    let count = needs.len() as f32;
    for own in needs {
        own.least += (need.least - least).max(0.0) / count;
        own.most = (own.most + (need.most - most).max(0.0) / count).max(own.least);
    }
}

fn shared(needs: &[Need], room: f32) -> Vec<f32> {
    let (least, most) = needs.iter().fold((0.0, 0.0), |sum, own| (sum.0 + own.least, sum.1 + own.most));
    if most <= room {
        return needs.iter().map(|need| need.most).collect();
    }
    let share = if most > least { ((room - least) / (most - least)).clamp(0.0, 1.0) } else { 0.0 };
    needs.iter().map(|need| need.least + (need.most - need.least) * share).collect()
}

impl Flow<'_> {
    fn need(&mut self, table: &Node, spot: &Spot) -> Need {
        let cell = &table.children()[spot.row].children()[spot.index];
        let frame = 2.0 * self.cell_pad(table).0 + SLACK;
        let mut inner = Flow::new(self.tools.again(), vec![spot.row, spot.index]);
        inner.children(cell, &Room::cell(0.0, ENDLESS, cell.kind == Kind::HeaderCell, None, None));
        let units = inner.finish().units;
        if Turned::of(cell).is_some() {
            let tall = units.iter().map(|unit| unit.gap + unit.height).sum::<f32>() + frame;
            return Need { least: tall, most: tall };
        }
        let size = units.iter().map(|unit| (unit.x + across(unit).0, unit.x + across(unit).1)).fold((0.0, 0.0), |most, size| (f32::max(most.0, size.0), f32::max(most.1, size.1)));
        Need { least: size.0.ceil() + frame, most: size.1.ceil() + frame }
    }

    pub fn content_columns(&mut self, table: &Node, grid: &Grid, room: f32) -> Vec<f32> {
        let mut needs = vec![Need::default(); grid.columns];
        let mut order: Vec<&Spot> = grid.spots.iter().collect();
        order.sort_by_key(|spot| spot.columns);
        for spot in order {
            let need = self.need(table, spot);
            let set = widths(&table.children()[spot.row].children()[spot.index]);
            let columns = spot.column..spot.column + spot.columns;
            spread(&mut needs[columns.clone()], need);
            for (own, width) in needs[columns].iter_mut().zip(set).filter(|entry| entry.1 > 0.0) {
                own.most = (width as f32).max(own.least);
            }
        }
        shared(&needs, room)
    }
}
