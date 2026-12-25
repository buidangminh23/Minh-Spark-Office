pub const HEIGHT: f64 = 540.0;

pub struct Aspect {
    pub id: &'static str,
    pub width: f64,
    pub inches: f64,
}

const ASPECTS: [Aspect; 5] = [
    Aspect { id: "16:9", width: 960.0, inches: 13.333 },
    Aspect { id: "4:3", width: 720.0, inches: 10.0 },
    Aspect { id: "16:10", width: 864.0, inches: 12.0 },
    Aspect { id: "A4", width: 764.0, inches: 10.61 },
    Aspect { id: "1:1", width: 540.0, inches: 7.5 },
];

impl Aspect {
    pub fn canvas(&self) -> [f64; 2] {
        [self.width, HEIGHT]
    }
}

pub fn nearest(ratio: f64) -> &'static Aspect {
    let distance = |aspect: &Aspect| (aspect.width / HEIGHT - ratio).abs();
    ASPECTS.iter().min_by(|a, b| distance(a).total_cmp(&distance(b))).unwrap_or(&ASPECTS[0])
}

pub fn named(id: Option<&str>) -> &'static Aspect {
    ASPECTS.iter().find(|aspect| Some(aspect.id) == id).unwrap_or(&ASPECTS[0])
}
