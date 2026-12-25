use office_deck::js;
use office_deck::xml::Node;

pub type Pair = [f64; 2];

#[derive(Clone, Copy, Debug)]
pub struct Matrix(pub [f64; 6]);

fn numbers(node: Option<&Node>, names: [&str; 2]) -> Pair {
    names.map(|name| node.and_then(|node| node.attr(name)).and_then(js::to_number).unwrap_or(0.0))
}

pub fn offset(xfrm: Option<&Node>, name: &str) -> Pair {
    numbers(xfrm.and_then(|xfrm| xfrm.child(name)), ["x", "y"])
}

pub fn extent(xfrm: Option<&Node>, name: &str) -> Pair {
    numbers(xfrm.and_then(|xfrm| xfrm.child(name)), ["cx", "cy"])
}

impl Matrix {
    pub fn scale([x, y]: Pair) -> Self {
        Self([x, 0.0, 0.0, y, 0.0, 0.0])
    }

    pub fn shift([x, y]: Pair) -> Self {
        Self([1.0, 0.0, 0.0, 1.0, x, y])
    }

    pub fn then(self, inner: Self) -> Self {
        let (outer, inner) = (self.0, inner.0);
        let along = |x: f64, y: f64| [outer[0] * x + outer[2] * y, outer[1] * x + outer[3] * y];
        let ([a, b], [c, d], [x, y]) = (along(inner[0], inner[1]), along(inner[2], inner[3]), along(inner[4], inner[5]));
        Self([a, b, c, d, x + outer[4], y + outer[5]])
    }

    pub fn of_box(xfrm: Option<&Node>, [x, y]: Pair, [width, height]: Pair) -> Self {
        const UNITS: f64 = 60_000.0;
        let angle = (xfrm.and_then(|xfrm| xfrm.attr("rot")).and_then(js::to_number).unwrap_or(0.0) / UNITS).to_radians();
        let mirror = |name: &str| if xfrm.is_some_and(|xfrm| xfrm.is_on(name)) { -1.0 } else { 1.0 };
        let (flip_x, flip_y, sin, cos) = (mirror("flipH"), mirror("flipV"), angle.sin(), angle.cos());
        let turned = Self([cos * flip_x, sin * flip_x, -sin * flip_y, cos * flip_y, x + width / 2.0, y + height / 2.0]);
        turned.then(Self::shift([-width / 2.0, -height / 2.0]))
    }

    pub fn project(&self, [x, y]: Pair) -> Pair {
        let own = self.0;
        [own[0] * x + own[2] * y + own[4], own[1] * x + own[3] * y + own[5]]
    }

    pub fn across(&self) -> f64 {
        self.0[0].hypot(self.0[1])
    }

    pub fn down(&self) -> f64 {
        self.0[2].hypot(self.0[3])
    }

    pub fn is_mirrored(&self) -> bool {
        self.0[0] * self.0[3] - self.0[1] * self.0[2] < 0.0
    }

    pub fn degrees(&self) -> f64 {
        self.0[1].atan2(self.0[0]).to_degrees()
    }
}
