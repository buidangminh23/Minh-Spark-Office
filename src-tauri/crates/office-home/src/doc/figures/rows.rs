use super::board::DROP;
use super::diagram::{area, block, dark, disc, filled, framed, label, link, most_children, plain, white, Colors, Look, Sheet, ARROW, DARK, GRAY};
use super::outline::Item;
use crate::doc::drawing::escaped;

const WIDE: f64 = 800.0;
const PALE: &str = "#f8fafc";

fn joined(items: &[Item], part: impl Fn(usize, &Item) -> String) -> String {
    items.iter().enumerate().map(|(index, item)| part(index, item)).collect()
}

fn below(item: &Item, (x, top, step): (f64, f64, f64), (width, look): (f64, Look)) -> String {
    joined(&item.children, |index, child| label((x, top + index as f64 * step), &child.text, width, look))
}

fn two_lines(item: &Item, (x, y): (f64, f64), width: f64, (size, shift, small, drop): (f64, f64, f64, f64)) -> String {
    if item.children.is_empty() {
        return label((x, y), &item.text, width, white(size));
    }
    label((x, y - shift), &item.text, width, white(size)) + &label((x, y + drop), &item.details(" · "), width, plain(small))
}

pub(super) fn list(items: &[Item], colors: &Colors) -> Sheet {
    let count = items.len().max(1) as f64;
    let width = (WIDE - 16.0 * (count - 1.0)).max(count) / count;
    let height = 60.0 + most_children(items).max(1) as f64 * 34.0 + 18.0;
    let body = joined(items, |index, item| {
        let (x, color) = (index as f64 * (width + 16.0), colors.at(index));
        let middle = x + width / 2.0;
        [
            block([x, 1.0, width, height - 2.0], 8.0, &framed(PALE, color, 2.0)),
            block([x, 1.0, width, 56.0], 8.0, &filled(color)),
            label((middle, 29.0), &item.text, width - 16.0, white(14.0)),
            below(item, (middle, 80.0, 34.0), (width - 16.0, dark(12.0))),
        ]
        .concat()
    });
    Sheet { width: WIDE, height, body }
}

pub(super) fn upright(items: &[Item], colors: &Colors) -> Sheet {
    let body = joined(items, |index, item| {
        let (y, color) = (1.0 + index as f64 * 72.0, colors.at(index));
        [
            block([1.0, y, 220.0, 60.0], 8.0, &filled(color)),
            label((111.0, y + 30.0), &item.text, 200.0, white(14.0)),
            block([221.0, y + 8.0, 578.0, 44.0], 0.0, &framed("#f1f5f9", color, 1.0)),
            label((510.0, y + 30.0), &item.details(" · "), 560.0, dark(12.0)),
        ]
        .concat()
    });
    Sheet { width: WIDE, height: (items.len() as f64 * 72.0 + 1.0).max(80.0), body }
}

pub(super) fn process(items: &[Item], colors: &Colors) -> Sheet {
    let width = WIDE / items.len().max(1) as f64;
    let tip = (width / 4.0).min(24.0);
    let body = joined(items, |index, item| {
        let (x, notch) = (index as f64 * width, if index > 0 { tip } else { 0.0 });
        let (left, right) = (x + 1.0, x + width - 2.0);
        let points = [(left, 2.0), (right - tip, 2.0), (right, 60.0), (right - tip, 118.0), (left, 118.0), (left + notch, 60.0)];
        [
            area(&points, colors.at(index)),
            label((x + width / 2.0 + notch / 4.0, 60.0), &item.text, width - tip - notch - 8.0, white(13.0)),
            below(item, (x + width / 2.0, 142.0, 26.0), (width - 16.0, dark(12.0))),
        ]
        .concat()
    });
    let rows = most_children(items) as f64;
    Sheet { width: WIDE, height: 124.0 + rows * 26.0 + if rows > 0.0 { 8.0 } else { 0.0 }, body }
}

pub(super) fn matrix(items: &[Item], colors: &Colors) -> Sheet {
    let rows = items.len().div_ceil(2).max(1) as f64;
    let body = joined(items, |index, item| {
        let (x, y) = ((index % 2) as f64 * 308.0, (index / 2) as f64 * 138.0);
        block([x, y, 300.0, 130.0], 6.0, &filled(colors.at(index))) + &two_lines(item, (x + 150.0, y + 65.0), 276.0, (15.0, 16.0, 12.0, 24.0))
    });
    Sheet { width: 608.0, height: rows * 138.0 - 8.0, body }
}

pub(super) fn timeline(items: &[Item], colors: &Colors) -> Sheet {
    const AXIS: f64 = 160.0;
    let step = if items.len() > 1 { 620.0 / (items.len() - 1) as f64 } else { 0.0 };
    let width = (step * 1.7).clamp(110.0, 170.0);
    let body = joined(items, |index, item| {
        let (x, is_up, color) = (if items.len() > 1 { 90.0 + index as f64 * step } else { 400.0 }, index % 2 == 0, colors.at(index));
        let top = if is_up { AXIS - 118.0 } else { AXIS + 34.0 };
        let (from, to) = if is_up { (top + 84.0, AXIS - 14.0) } else { (AXIS + 14.0, top) };
        [
            link(&format!("M{x} {from} V{to}"), color, (2.0, false)),
            disc((x, AXIS), 14.0, &framed(color, "#ffffff", 3.0)),
            block([x - width / 2.0, top, width, 84.0], 8.0, &framed("#ffffff", color, 2.0)),
            block([x - width / 2.0, top, width, 34.0], 8.0, &filled(color)),
            label((x, top + 17.0), &item.text, width - 12.0, white(13.0)),
            label((x, top + 58.0), &item.details(" · "), width - 12.0, dark(11.0)),
        ]
        .concat()
    });
    Sheet { width: WIDE, height: 320.0, body: block([0.0, AXIS - 4.0, WIDE, 8.0], 4.0, &filled("#cbd5e1")) + &body }
}

pub(super) fn chevrons(items: &[Item], colors: &Colors) -> Sheet {
    let body = joined(items, |index, item| {
        let (y, color) = (1.0 + index as f64 * 74.0, colors.at(index));
        [
            area(&[(1.0, y), (170.0, y), (200.0, y + 32.0), (170.0, y + 64.0), (1.0, y + 64.0), (31.0, y + 32.0)], color),
            label((104.0, y + 32.0), &item.text, 130.0, white(13.0)),
            block([210.0, y + 6.0, 589.0, 52.0], 6.0, &framed(PALE, color, 1.0)),
            label((505.0, y + 32.0), &item.details(" · "), 570.0, dark(12.0)),
        ]
        .concat()
    });
    Sheet { width: WIDE, height: (items.len() as f64 * 74.0 + 1.0).max(80.0), body }
}

pub(super) fn bending(items: &[Item], colors: &Colors) -> Sheet {
    const EACH: usize = 3;
    let at = |index: usize| {
        let (row, column) = (index / EACH, index % EACH);
        let column = if row % 2 == 1 { EACH - 1 - column } else { column };
        (column as f64 * 270.0, row as f64 * 140.0)
    };
    let links: String = (1..items.len()).map(|index| {
        let ((x, y), (next, lower)) = (at(index - 1), at(index));
        let path = match (y == lower, next > x) {
            (true, true) => format!("M{} {} H{}", x + 206.0, y + 42.0, next - 10.0),
            (true, false) => format!("M{} {} H{}", x - 6.0, y + 42.0, next + 210.0),
            _ => format!("M{} {} V{}", x + 100.0, y + 90.0, lower - 10.0),
        };
        link(&path, GRAY, (4.0, true))
    }).collect();
    let boxes = joined(items, |index, item| {
        let (x, y) = at(index);
        block([x, y, 200.0, 84.0], 10.0, &filled(colors.at(index))) + &two_lines(item, (x + 100.0, y + 42.0), 180.0, (14.0, 12.0, 11.0, 18.0))
    });
    Sheet { width: 740.0, height: items.len().div_ceil(EACH).max(1) as f64 * 140.0 - 56.0, body: format!("{ARROW}{links}{boxes}") }
}

pub(super) fn steps(items: &[Item], colors: &Colors) -> Sheet {
    let count = items.len().max(1) as f64;
    let (width, rise) = (WIDE / count, (260.0 / count).min(60.0));
    let base = items.iter().enumerate().map(|(index, item)| 60.0 + item.children.len() as f64 * 22.0 - rise * index as f64).fold(110.0, f64::max);
    let height = base + rise * (count - 1.0);
    let body = joined(items, |index, item| {
        let (x, tall) = (index as f64 * width, base + rise * index as f64);
        let (middle, y) = (x + width / 2.0, height - tall);
        [
            block([x + 1.0, y, (width - 2.0).max(1.0), tall], 4.0, &filled(colors.at(index))),
            label((middle, y + 28.0), &item.text, width - 14.0, white(14.0)),
            below(item, (middle, y + 60.0, 22.0), (width - 14.0, plain(11.0))),
        ]
        .concat()
    });
    Sheet { width: WIDE, height, body }
}

pub(super) fn compare(items: &[Item], colors: &Colors) -> Sheet {
    let sides = &items[..items.len().min(2)];
    let height = 90.0 + most_children(sides).max(1) as f64 * 40.0;
    let body = joined(sides, |index, item| {
        let (x, color) = (index as f64 * 440.0, colors.at(index * 2));
        let rows = joined(&item.children, |row, child| {
            let y = 86.0 + row as f64 * 40.0;
            disc((x + 26.0, y), 5.0, &filled(color)) + &format!(r#"<text x="{}" y="{}" font-family="Arial, sans-serif" font-size="13" fill="{DARK}">{}</text>"#, x + 42.0, y + 13.0 * DROP, escaped(&child.text))
        });
        [
            block([x, 1.0, 360.0, height - 2.0], 10.0, &framed(PALE, color, 2.0)),
            block([x, 1.0, 360.0, 58.0], 10.0, &filled(color)),
            label((x + 180.0, 30.0), &item.text, 336.0, white(16.0)),
            rows,
        ]
        .concat()
    });
    let middle = (400.0, height / 2.0);
    Sheet { width: WIDE, height, body: [body, disc(middle, 34.0, &filled(DARK)), label(middle, "VS", 60.0, white(18.0))].concat() }
}

pub(super) fn grid(items: &[Item], colors: &Colors) -> Sheet {
    let body = joined(items, |index, item| {
        let (x, y) = ((index % 3) as f64 * 272.0, (index / 3) as f64 * 136.0);
        [
            block([x, y, 256.0, 120.0], 10.0, &filled(colors.at(index))),
            block([x + 12.0, y + 12.0, 8.0, 96.0], 4.0, r##"fill="#ffffff" fill-opacity="0.45""##),
            two_lines(item, (x + 134.0, y + 60.0), 212.0, (15.0, 14.0, 11.0, 22.0)),
        ]
        .concat()
    });
    Sheet { width: WIDE, height: items.len().div_ceil(3).max(1) as f64 * 136.0 - 16.0, body }
}

pub(super) fn circles(items: &[Item], colors: &Colors) -> Sheet {
    let step = WIDE / items.len().max(1) as f64;
    let radius = (step / 2.0 - 14.0).clamp(8.0, 60.0);
    let body = joined(items, |index, item| {
        let x = step * (index as f64 + 0.5);
        let next = if index + 1 < items.len() { area(&[(x + radius + 6.0, 61.0), (x + radius + 20.0, 70.0), (x + radius + 6.0, 79.0)], GRAY) } else { String::new() };
        [
            disc((x, 70.0), radius, &filled(colors.at(index))),
            label((x, 70.0), &item.text, radius * 1.6, white(13.0)),
            next,
            below(item, (x, 94.0 + radius, 22.0), (step - 12.0, dark(12.0))),
        ]
        .concat()
    });
    let rows = most_children(items) as f64;
    Sheet { width: WIDE, height: 80.0 + radius + rows * 22.0 + if rows > 0.0 { 14.0 } else { 0.0 }, body }
}

pub(super) fn stacked(items: &[Item], colors: &Colors) -> Sheet {
    const TALL: f64 = 54.0;
    let count = items.len().max(1) as f64;
    let layer = |index: usize| {
        let (y, inset) = (index as f64 * (TALL - 12.0), index as f64 * (240.0 / count).min(12.0));
        let look = framed(colors.at(index), "#ffffff", 3.0);
        block([inset, y, 640.0 - inset * 2.0, TALL], 27.0, &look) + &label((320.0, y + TALL / 2.0), &items[index].text, 560.0 - inset * 2.0, white(14.0))
    };
    Sheet { width: 640.0, height: (count - 1.0) * (TALL - 12.0) + TALL, body: (0..items.len()).rev().map(layer).collect() }
}
