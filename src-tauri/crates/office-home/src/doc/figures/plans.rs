use super::diagram::{area, block, dark, disc, filled, framed, label, link, most_children, white, Colors, Look, Sheet, ARROW, DARK, GRAY};
use super::outline::Item;
use std::f64::consts::PI;

const TOP: f64 = -PI / 2.0;
const FULL: f64 = PI * 2.0;
const HUB: (f64, f64) = (300.0, 240.0);
const BEAM: &str = "#475569";
const GEARS: [(f64, f64, f64); 5] = [(170.0, 190.0, 120.0), (370.0, 110.0, 90.0), (380.0, 300.0, 80.0), (540.0, 220.0, 70.0), (560.0, 380.0, 56.0)];
const TITLE: Look = Look(14.0, DARK, 600);

fn spin((x, y): (f64, f64), radius: f64, angle: f64) -> (f64, f64) {
    (x + radius * angle.cos(), y + radius * angle.sin())
}

fn turn(index: usize, count: usize) -> f64 {
    TOP + index as f64 * FULL / count.max(1) as f64
}

pub(super) fn cycle(items: &[Item], colors: &Colors) -> Sheet {
    const RADIUS: f64 = 170.0;
    let count = items.len();
    let node = if count > 6 { 48.0 } else { 62.0 };
    let inset = ((node + 10.0) / (2.0 * RADIUS)).asin() * 2.0;
    let arc = |index: usize| {
        let (start, end) = (turn(index, count) + inset, turn(index, count) + FULL / count as f64 - inset);
        if end <= start {
            return String::new();
        }
        let ((x, y), (to, down), large) = (spin(HUB, RADIUS, start), spin(HUB, RADIUS, end), u8::from(end - start > PI));
        link(&format!("M{x} {y} A{RADIUS} {RADIUS} 0 {large} 1 {to} {down}"), GRAY, (4.0, true))
    };
    let draw = |index: usize| {
        let at = spin(HUB, RADIUS, turn(index, count));
        disc(at, node, &filled(colors.at(index))) + &label(at, &items[index].text, node * 1.6, white(13.0))
    };
    let (arcs, nodes): (String, String) = ((0..count).map(arc).collect(), (0..count).map(draw).collect());
    Sheet { width: 600.0, height: 480.0, body: format!("{ARROW}{arcs}{nodes}") }
}

struct Tree<'a> {
    colors: &'a Colors,
    next: f64,
    deepest: usize,
    body: String,
}

impl Tree<'_> {
    const WIDE: f64 = 140.0;
    const TALL: f64 = 52.0;
    const DOWN: f64 = 44.0;
    const APART: f64 = 16.0;

    fn place(&mut self, item: &Item, depth: usize) -> f64 {
        self.deepest = self.deepest.max(depth);
        let y = depth as f64 * (Self::TALL + Self::DOWN);
        let kids: Vec<f64> = item.children.iter().map(|child| self.place(child, depth + 1)).collect();
        let x = match (kids.first(), kids.last()) {
            (Some(first), Some(last)) => (first + last) / 2.0,
            _ => {
                self.next += Self::WIDE + Self::APART;
                self.next - Self::WIDE - Self::APART
            }
        };
        let (middle, bottom) = (x + Self::WIDE / 2.0, y + Self::TALL);
        for kid in kids {
            self.body += &link(&format!("M{middle} {bottom} V{} H{} V{}", bottom + Self::DOWN / 2.0, kid + Self::WIDE / 2.0, bottom + Self::DOWN), GRAY, (2.0, false));
        }
        self.body += &block([x, y, Self::WIDE, Self::TALL], 6.0, &filled(self.colors.at(depth)));
        self.body += &label((middle, y + Self::TALL / 2.0), &item.text, Self::WIDE - 12.0, white(12.0));
        x
    }
}

pub(super) fn hierarchy(items: &[Item], colors: &Colors) -> Sheet {
    let mut tree = Tree { colors, next: 0.0, deepest: 0, body: String::new() };
    for item in items {
        tree.place(item, 0);
    }
    let height = (tree.deepest + 1) as f64 * Tree::TALL + tree.deepest as f64 * Tree::DOWN;
    Sheet { width: (tree.next - Tree::APART).max(Tree::WIDE), height, body: tree.body }
}

pub(super) fn relationship(items: &[Item], colors: &Colors) -> Sheet {
    let items = &items[..items.len().min(5)];
    let spread = match items.len() {
        0 | 1 => 0.0,
        2 => 80.0,
        _ => 90.0,
    };
    let body = items.iter().enumerate().map(|(index, item)| {
        let (center, angle) = ((300.0, 212.0), turn(index, items.len()));
        let look = format!(r#"{} fill-opacity="0.62""#, framed(colors.at(index), "#ffffff", 2.0));
        disc(spin(center, spread, angle), 120.0, &look) + &label(spin(center, spread + 44.0, angle), &item.text, 130.0, white(14.0))
    }).collect();
    Sheet { width: 600.0, height: 440.0, body }
}

pub(super) fn pyramid(items: &[Item], colors: &Colors) -> Sheet {
    const MIDDLE: f64 = 320.0;
    let count = items.len().max(1) as f64;
    let body = items.iter().enumerate().map(|(index, item)| {
        let (top, upper, lower) = (index as f64 * 76.0, MIDDLE * index as f64 / count, MIDDLE * (index + 1) as f64 / count);
        let shift = if index == 0 { 14.0 } else { 0.0 };
        area(&[(MIDDLE - upper, top), (MIDDLE + upper, top), (MIDDLE + lower, top + 73.0), (MIDDLE - lower, top + 73.0)], colors.at(index))
            + &label((MIDDLE, top + 38.0 + shift), &item.text, (lower * 1.6).max(70.0), white(14.0))
    }).collect();
    Sheet { width: MIDDLE * 2.0, height: count * 76.0, body }
}

pub(super) fn funnel(items: &[Item], colors: &Colors) -> Sheet {
    const MIDDLE: f64 = 320.0;
    let count = items.len().max(1) as f64;
    let half = |index: usize| MIDDLE - 230.0 * index as f64 / count;
    let body = items.iter().enumerate().map(|(index, item)| {
        let (y, upper, lower) = (index as f64 * 70.0, half(index), half(index + 1));
        area(&[(MIDDLE - upper, y), (MIDDLE + upper, y), (MIDDLE + lower, y + 64.0), (MIDDLE - lower, y + 64.0)], colors.at(index))
            + &label((MIDDLE, y + 32.0), &item.with_details(), lower * 1.7, white(14.0))
    }).collect();
    Sheet { width: MIDDLE * 2.0, height: count * 70.0 - 6.0, body }
}

pub(super) fn target(items: &[Item], colors: &Colors) -> Sheet {
    const CENTER: (f64, f64) = (210.0, 210.0);
    const OUTER: f64 = 200.0;
    let count = items.len().max(1) as f64;
    let rings: String = (0..items.len()).map(|index| disc(CENTER, OUTER - index as f64 * OUTER / count, &framed(colors.at(index), "#ffffff", 3.0))).collect();
    let notes: String = items.iter().enumerate().map(|(index, item)| {
        let radius = OUTER - (index as f64 + 0.5) * OUTER / count;
        let y = if items.len() == 1 { CENTER.1 } else { 30.0 + index as f64 * 360.0 / (count - 1.0) };
        let elbow = CENTER.0 + OUTER + 24.0;
        let (x, down) = spin(CENTER, radius, (y - CENTER.1).atan2(elbow - CENTER.0));
        [
            link(&format!("M{x} {down} L{elbow} {y} H450"), "#64748b", (1.5, false)),
            disc((x, down), 4.0, &filled(DARK)),
            label((600.0, y), &item.with_details(), 290.0, TITLE),
        ]
        .concat()
    }).collect();
    Sheet { width: 760.0, height: 420.0, body: rings + &notes }
}

pub(super) fn radial(items: &[Item], colors: &Colors) -> Sheet {
    let around = match items.first() {
        Some(center) if !center.children.is_empty() => &center.children[..],
        _ => items.get(1..).unwrap_or_default(),
    };
    let node = if around.len() > 8 { 46.0 } else { 58.0 };
    let at = |index: usize| spin(HUB, 175.0, turn(index, around.len()));
    let spokes: String = (0..around.len()).map(|index| link(&format!("M{} {} L{} {}", HUB.0, HUB.1, at(index).0, at(index).1), GRAY, (3.0, false))).collect();
    let nodes: String = around.iter().enumerate().map(|(index, item)| disc(at(index), node, &filled(colors.at(index + 1))) + &label(at(index), &item.text, node * 1.6, white(12.0))).collect();
    let hub = items.first().map(|center| disc(HUB, 78.0, &framed(colors.at(0), "#ffffff", 4.0)) + &label(HUB, &center.text, 130.0, white(16.0))).unwrap_or_default();
    Sheet { width: 600.0, height: 480.0, body: [spokes, hub, nodes].concat() }
}

pub(super) fn growth(items: &[Item], colors: &Colors) -> Sheet {
    let arrow = r##"<path d="M20 330 Q360 330 690 60 L660 46 L760 20 L736 120 L716 88 Q380 380 20 370 Z" fill="#e2e8f0"/>"##;
    let nodes: String = items.iter().enumerate().map(|(index, item)| {
        let part = if items.len() > 1 { index as f64 / (items.len() - 1) as f64 } else { 0.5 };
        let (x, y) = (90.0 + part * 560.0, 310.0 - part * part * 230.0);
        [
            disc((x, y), 26.0, &framed(colors.at(index), "#ffffff", 4.0)),
            label((x, y), &(index + 1).to_string(), 30.0, white(16.0)),
            label((x, y - 52.0), &item.text, 150.0, Look(13.0, DARK, 600)),
        ]
        .concat()
    }).collect();
    Sheet { width: 780.0, height: 390.0, body: format!("{arrow}{nodes}") }
}

pub(super) fn gears(items: &[Item], colors: &Colors) -> Sheet {
    let gear = |(x, y, radius): (f64, f64, f64), color: &str| {
        let points = ((radius / 10.0).round().max(8.0) * 4.0) as usize;
        let edge: Vec<(f64, f64)> = (0..points).map(|index| spin((x, y), if index % 4 < 2 { radius } else { radius * 0.84 }, index as f64 / points as f64 * FULL)).collect();
        area(&edge, color) + &disc((x, y), radius * 0.62, r##"fill="#ffffff" fill-opacity="0.18""##)
    };
    let body = items.iter().zip(GEARS).enumerate().map(|(index, (item, place))| {
        let (x, y, radius) = place;
        gear(place, colors.at(index)) + &label((x, y), &item.text, radius * 1.2, white(if radius > 80.0 { 15.0 } else { 12.0 }))
    }).collect();
    Sheet { width: 640.0, height: 460.0, body }
}

pub(super) fn balance(items: &[Item], colors: &Colors) -> Sheet {
    let sides = &items[..items.len().min(2)];
    let pans: String = sides.iter().enumerate().map(|(index, item)| {
        let x = 150.0 + index as f64 * 340.0;
        let rows: String = item.children.iter().enumerate().map(|(row, child)| label((x, 300.0 + row as f64 * 24.0), &child.text, 220.0, dark(12.0))).collect();
        [
            link(&format!("M{} 210 L{x} 96 L{} 210", x - 70.0, x + 70.0), "#64748b", (2.0, false)),
            format!(r#"<path d="M{} 210 H{} Q{x} 270 {} 210 Z" fill="{}"/>"#, x - 90.0, x + 90.0, x - 90.0, colors.at(index)),
            label((x, 168.0), &item.text, 170.0, Look(15.0, DARK, 700)),
            rows,
        ]
        .concat()
    }).collect();
    let frame = area(&[(320.0, 90.0), (290.0, 300.0), (350.0, 300.0)], BEAM) + &block([120.0, 86.0, 400.0, 10.0], 5.0, &filled(BEAM)) + &disc((320.0, 86.0), 12.0, &filled(BEAM));
    Sheet { width: 640.0, height: 310.0 + most_children(sides) as f64 * 24.0, body: frame + &pans }
}
