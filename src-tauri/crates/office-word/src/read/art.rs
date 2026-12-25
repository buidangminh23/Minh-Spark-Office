use super::color::Paint;
use crate::units::decimal;

const PX_PER_PT: f64 = 1.0 / 0.75;
const CURVE: f64 = 0.552_284_75;
const CORNER: f64 = 0.166_67;
const HEAD: f64 = 3.2;
const LEAST_HEAD: f64 = 6.0;

#[derive(Debug, PartialEq)]
pub struct Art {
    pub svg: String,
    pub corner: (f64, f64),
    pub size: (f64, f64),
}

fn round(value: f64) -> String {
    decimal((value * 100.0).round() / 100.0)
}

fn path(points: &[(char, &[(f64, f64)])]) -> String {
    let pairs = |points: &[(f64, f64)]| points.iter().map(|(x, y)| format!("{} {}", round(*x), round(*y))).collect::<Vec<_>>().join(" ");
    points.iter().map(|(code, points)| format!("{code}{}", pairs(points))).collect()
}

fn polygon(points: &[(f64, f64)]) -> String {
    let mut out = path(&[('M', &points[..1])]);
    points[1..].iter().for_each(|point| out.push_str(&path(&[('L', &[*point])])));
    out + "Z"
}

fn ellipse(w: f64, h: f64) -> String {
    let (x, y) = (w / 2.0, h / 2.0);
    let (dx, dy) = (x * CURVE, y * CURVE);
    path(&[
        ('M', &[(0.0, y)]),
        ('C', &[(0.0, y - dy), (x - dx, 0.0), (x, 0.0)]),
        ('C', &[(x + dx, 0.0), (w, y - dy), (w, y)]),
        ('C', &[(w, y + dy), (x + dx, h), (x, h)]),
        ('C', &[(x - dx, h), (0.0, y + dy), (0.0, y)]),
    ]) + "Z"
}

fn rounded(w: f64, h: f64) -> String {
    let r = w.min(h) * CORNER;
    let c = r * (1.0 - CURVE);
    path(&[
        ('M', &[(0.0, r)]),
        ('C', &[(0.0, c), (c, 0.0), (r, 0.0)]),
        ('L', &[(w - r, 0.0)]),
        ('C', &[(w - c, 0.0), (w, c), (w, r)]),
        ('L', &[(w, h - r)]),
        ('C', &[(w, h - c), (w - c, h), (w - r, h)]),
        ('L', &[(r, h)]),
        ('C', &[(c, h), (0.0, h - c), (0.0, h - r)]),
    ]) + "Z"
}

fn right_arrow(w: f64, h: f64) -> Vec<(f64, f64)> {
    let head = (w.min(h) / 2.0).min(w);
    vec![(0.0, h * 0.25), (w - head, h * 0.25), (w - head, 0.0), (w, h / 2.0), (w - head, h), (w - head, h * 0.75), (0.0, h * 0.75)]
}

fn outline(preset: &str, w: f64, h: f64) -> Option<String> {
    let turned = |points: Vec<(f64, f64)>| points.into_iter().map(|(x, y)| (y, x)).collect::<Vec<_>>();
    Some(match preset {
        "line" | "straightConnector1" => path(&[('M', &[(0.0, 0.0)]), ('L', &[(w, h)])]),
        "lineInv" => path(&[('M', &[(0.0, h)]), ('L', &[(w, 0.0)])]),
        "rect" | "flowChartProcess" => polygon(&[(0.0, 0.0), (w, 0.0), (w, h), (0.0, h)]),
        "roundRect" | "flowChartAlternateProcess" => rounded(w, h),
        "ellipse" | "flowChartConnector" => ellipse(w, h),
        "triangle" => polygon(&[(0.0, h), (w / 2.0, 0.0), (w, h)]),
        "rtTriangle" => polygon(&[(0.0, h), (0.0, 0.0), (w, h)]),
        "diamond" | "flowChartDecision" => polygon(&[(0.0, h / 2.0), (w / 2.0, 0.0), (w, h / 2.0), (w / 2.0, h)]),
        "rightArrow" => polygon(&right_arrow(w, h)),
        "leftArrow" => polygon(&right_arrow(w, h).into_iter().map(|(x, y)| (w - x, y)).collect::<Vec<_>>()),
        "downArrow" => polygon(&turned(right_arrow(h, w))),
        "upArrow" => polygon(&turned(right_arrow(h, w)).into_iter().map(|(x, y)| (x, h - y)).collect::<Vec<_>>()),
        _ => return None,
    })
}

fn head(from: (f64, f64), to: (f64, f64), size: f64) -> String {
    let (dx, dy) = (to.0 - from.0, to.1 - from.1);
    let length = dx.hypot(dy).max(1.0);
    let (ux, uy) = (dx / length * size, dy / length * size);
    let base = (to.0 - ux, to.1 - uy);
    polygon(&[to, (base.0 - uy / 2.0, base.1 + ux / 2.0), (base.0 + uy / 2.0, base.1 - ux / 2.0)])
}

fn dashes(kind: &str, width: f64) -> String {
    let kind = kind.to_ascii_lowercase();
    let pattern = if kind.contains("dot") { Some((1.0, 1.6)) } else if kind.contains("dash") { Some((4.0, 2.5)) } else { None };
    pattern.map(|(on, off)| format!(" stroke-dasharray=\"{} {}\"", round(width * on), round(width * off))).unwrap_or_default()
}

pub fn art(preset: &str, size: (f64, f64), flips: (bool, bool), paint: &Paint) -> Option<Art> {
    let line = matches!(preset, "line" | "straightConnector1" | "lineInv");
    let preset = if line && flips.0 != flips.1 { "lineInv" } else { preset };
    let d = outline(preset, size.0, size.1)?;
    let width = paint.stroke.as_ref().map_or(0.0, |stroke| (stroke.width * PX_PER_PT).max(0.5));
    let fill = paint.fill.as_ref().filter(|_| !line).map_or_else(|| "none".to_owned(), |color| color.css());
    let mut parts = String::new();
    if let Some(stroke) = &paint.stroke {
        let color = stroke.color.css();
        parts = format!("<path d=\"{d}\" fill=\"{fill}\" fill-rule=\"evenodd\" stroke=\"{color}\" stroke-width=\"{}\" stroke-linejoin=\"round\"{}/>", round(width), dashes(&stroke.dash, width));
        if line && stroke.ends != [false; 2] {
            let ends = if preset == "lineInv" { ((0.0, size.1), (size.0, 0.0)) } else { ((0.0, 0.0), size) };
            let (from, to) = if flips.0 { (ends.1, ends.0) } else { ends };
            for (start, end) in [(to, from), (from, to)].into_iter().zip(stroke.ends).filter(|entry| entry.1).map(|entry| entry.0) {
                parts.push_str(&format!("<path d=\"{}\" fill=\"{color}\"/>", head(start, end, (width * HEAD).max(LEAST_HEAD))));
            }
        }
    } else if fill != "none" {
        parts = format!("<path d=\"{d}\" fill=\"{fill}\" fill-rule=\"evenodd\"/>");
    }
    (!parts.is_empty()).then(|| framed(&parts, size, width / 2.0 + 0.5))
}

fn framed(parts: &str, size: (f64, f64), pad: f64) -> Art {
    let corner = (-pad).floor();
    let side = |value: f64| ((value + pad).ceil() - corner).max(1.0);
    let (w, h) = (side(size.0), side(size.1));
    let svg = format!("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"{corner} {corner} {w} {h}\">{parts}</svg>");
    Art { svg, corner: (corner, corner), size: (w, h) }
}
