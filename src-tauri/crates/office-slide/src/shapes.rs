pub use crate::shape_table::SHAPES;

pub const CUSTOM: &str = "custom";
const RECTANGLE: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeGroup {
    Lines,
    Rectangles,
    Basic,
    Arrows,
    Equation,
    Flowchart,
    Stars,
    Callouts,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Heads {
    None,
    End,
    Both,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Shape {
    pub id: &'static str,
    pub label: &'static str,
    pub group: ShapeGroup,
    pub outline: &'static str,
    pub detail: Option<&'static str>,
    pub even_odd: bool,
    pub line: Option<Heads>,
}

pub fn shape(id: Option<&str>) -> &'static Shape {
    SHAPES.iter().find(|shape| Some(shape.id) == id).unwrap_or(&SHAPES[RECTANGLE])
}
