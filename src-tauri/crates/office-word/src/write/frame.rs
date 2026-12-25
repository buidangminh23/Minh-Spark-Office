use super::numbers::Levels;
use std::rc::Rc;

#[derive(Clone, Debug)]
pub struct Family {
    pub tree: usize,
    pub chain: Levels,
    pub multi: Option<(String, usize)>,
}

#[derive(Clone, Copy, Debug)]
pub struct Head {
    pub color: Option<&'static str>,
}

#[derive(Clone, Debug)]
pub struct Frame {
    pub width: f64,
    pub left: i64,
    pub depth: usize,
    pub quote: bool,
    pub head: Option<Head>,
    pub family: Option<Rc<Family>>,
}

impl Frame {
    pub fn story(width: f64) -> Self {
        Self { width, left: 0, depth: 0, quote: false, head: None, family: None }
    }
}
