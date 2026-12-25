use super::frame::{Frame, Tilt};
use office_paint::Bitmap;

const DISTANCE: f32 = 900.0;
const BYTES: usize = 4;

type Matrix = [[f32; 3]; 3];

fn times(one: &Matrix, two: &Matrix) -> Matrix {
    let cell = |row: usize, column: usize| (0..3).map(|step| one[row][step] * two[step][column]).sum();
    [0, 1, 2].map(|row| [0, 1, 2].map(|column| cell(row, column)))
}

fn moved(across: f32, down: f32) -> Matrix {
    [[1.0, 0.0, across], [0.0, 1.0, down], [0.0, 0.0, 1.0]]
}

fn inverse(m: &Matrix) -> Option<Matrix> {
    let minor = |a: usize, b: usize, c: usize, d: usize| m[a][c] * m[b][d] - m[a][d] * m[b][c];
    let whole = m[0][0] * minor(1, 2, 1, 2) - m[0][1] * minor(1, 2, 0, 2) + m[0][2] * minor(1, 2, 0, 1);
    if whole.abs() < f32::EPSILON {
        return None;
    }
    let scaled = |value: f32| value / whole;
    Some([
        [minor(1, 2, 1, 2), -minor(0, 2, 1, 2), minor(0, 1, 1, 2)].map(scaled),
        [-minor(1, 2, 0, 2), minor(0, 2, 0, 2), -minor(0, 1, 0, 2)].map(scaled),
        [minor(1, 2, 0, 1), -minor(0, 2, 0, 1), minor(0, 1, 0, 1)].map(scaled),
    ])
}

fn placed(frame: &Frame, (width, height): (f32, f32)) -> Matrix {
    let origin = (width * frame.origin.0, height * frame.origin.1);
    let grow = [[frame.grow.0, 0.0, 0.0], [0.0, frame.grow.1, 0.0], [0.0, 0.0, 1.0]];
    let (turn, depth) = match frame.tilt {
        Some(Tilt::Across(degrees)) => {
            let (sin, cos) = degrees.to_radians().sin_cos();
            ([[cos, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], [-sin, 0.0])
        }
        Some(Tilt::Down(degrees)) => {
            let (sin, cos) = degrees.to_radians().sin_cos();
            ([[1.0, 0.0, 0.0], [0.0, cos, 0.0], [0.0, 0.0, 1.0]], [0.0, sin])
        }
        None => ([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], [0.0, 0.0]),
    };
    let sheet = times(&moved(origin.0 + frame.shift.0, origin.1 + frame.shift.1), &turn);
    let seen = |row: [f32; 3], center: f32| [row[0] * DISTANCE - center * depth[0], row[1] * DISTANCE - center * depth[1], row[2] * DISTANCE];
    let flat = [seen(sheet[0], width / 2.0), seen(sheet[1], height / 2.0), [-depth[0], -depth[1], DISTANCE]];
    times(&flat, &times(&grow, &moved(-origin.0, -origin.1)))
}

fn sampled(source: &Bitmap, x: f32, y: f32) -> [u8; BYTES] {
    let (width, height) = (source.width() as i32, source.height() as i32);
    let (left, top) = (x.floor(), y.floor());
    let (across, down) = (x - left, y - top);
    let mut total = [0.0; BYTES];
    for (column, row, share) in [(0, 0, (1.0 - across) * (1.0 - down)), (1, 0, across * (1.0 - down)), (0, 1, (1.0 - across) * down), (1, 1, across * down)] {
        let (column, row) = (left as i32 + column, top as i32 + row);
        if (0..width).contains(&column) && (0..height).contains(&row) {
            let start = (row * width + column) as usize * BYTES;
            total.iter_mut().zip(&source.pixels()[start..start + BYTES]).for_each(|(total, value)| *total += f32::from(*value) * share);
        }
    }
    total.map(|value| value as u8)
}

pub fn turned_page(source: &Bitmap, frame: &Frame, slide: (f32, f32)) -> Option<Bitmap> {
    let scale = source.width() as f32 / slide.0;
    let back = inverse(&placed(frame, slide))?;
    let (width, height) = (source.width(), source.height());
    let mut pixels = Vec::with_capacity((width * height) as usize * BYTES);
    for row in 0..height {
        for column in 0..width {
            let (x, y) = ((column as f32 + 0.5) / scale, (row as f32 + 0.5) / scale);
            let [across, down, depth] = [0, 1, 2].map(|line: usize| back[line][0] * x + back[line][1] * y + back[line][2]);
            let is_seen = depth > 0.0;
            pixels.extend(if is_seen { sampled(source, across / depth * scale - 0.5, down / depth * scale - 0.5) } else { [0; BYTES] });
        }
    }
    Bitmap::from_premultiplied(width, height, pixels)
}

#[cfg(test)]
mod tests {
    use super::super::frame::frame;
    use super::*;
    use office_paint::{Color, Rect};

    #[test]
    fn a_page_turned_around_its_edge_narrows_and_keeps_that_edge() {
        let mut page = Bitmap::new(96, 54);
        page.surface(0.1).fill(Rect::new(0.0, 0.0, 960.0, 540.0), Color::BLACK);
        let shown = |degrees: f32| turned_page(&page, &frame().tilt(Tilt::Across(degrees)).origin(0.0, 0.5), (960.0, 540.0)).unwrap();
        let at = |page: &Bitmap, x: usize, y: usize| page.pixels()[(y * 96 + x) * 4 + 3];
        assert_eq!((at(&shown(0.0), 1, 1), at(&shown(0.0), 94, 52)), (255, 255));
        let turned = shown(60.0);
        assert_eq!((at(&turned, 1, 27), at(&turned, 80, 27)), (255, 0));
    }
}
