const PX_PER_MM: f64 = 96.0 / 25.4;
const TWIPS_PER_MM: f64 = 1440.0 / 25.4;

const PAPERS: [(&str, f64, f64); 35] = [
    ("A4", 210.0, 297.0),
    ("A3", 297.0, 420.0),
    ("A5", 148.0, 210.0),
    ("A6", 105.0, 148.0),
    ("A7", 74.0, 105.0),
    ("A2", 420.0, 594.0),
    ("A1", 594.0, 841.0),
    ("A0", 841.0, 1189.0),
    ("B5", 176.0, 250.0),
    ("B4", 250.0, 353.0),
    ("B6", 125.0, 176.0),
    ("B3", 353.0, 500.0),
    ("JISB5", 182.0, 257.0),
    ("JISB4", 257.0, 364.0),
    ("JISB6", 128.0, 182.0),
    ("Letter", 215.9, 279.4),
    ("Legal", 215.9, 355.6),
    ("Executive", 184.15, 266.7),
    ("Statement", 139.7, 215.9),
    ("Tabloid", 279.4, 431.8),
    ("Folio", 215.9, 330.2),
    ("F4", 210.0, 330.0),
    ("GovLetter", 203.2, 266.7),
    ("Quarto", 215.0, 275.0),
    ("DL", 110.0, 220.0),
    ("C4", 229.0, 324.0),
    ("C5", 162.0, 229.0),
    ("C6", 114.0, 162.0),
    ("Env10", 104.8, 241.3),
    ("Monarch", 98.4, 190.5),
    ("Photo4x6", 101.6, 152.4),
    ("Photo5x7", 127.0, 177.8),
    ("Photo8x10", 203.2, 254.0),
    ("Hagaki", 100.0, 148.0),
    ("Index3x5", 76.2, 127.0),
];

fn px(paper: &(&'static str, f64, f64)) -> (f64, f64) {
    ((paper.1 * PX_PER_MM).round(), (paper.2 * PX_PER_MM).round())
}

fn known(key: &str) -> &'static (&'static str, f64, f64) {
    PAPERS.iter().find(|paper| paper.0 == key).unwrap_or(&PAPERS[0])
}

pub fn size_of(key: &str) -> (f64, f64) {
    px(known(key))
}

pub fn twips_of(key: &str) -> (f64, f64) {
    let paper = known(key);
    ((paper.1 * TWIPS_PER_MM).round(), (paper.2 * TWIPS_PER_MM).round())
}

pub fn closest(width: f64, height: f64) -> &'static str {
    let (short, long) = (width.min(height), width.max(height));
    let distance = |paper: &(&'static str, f64, f64)| {
        let (width, height) = px(paper);
        (height - long).abs() + (width - short).abs()
    };
    let mut best = &PAPERS[0];
    for paper in &PAPERS {
        if distance(paper) < distance(best) {
            best = paper;
        }
    }
    best.0
}
