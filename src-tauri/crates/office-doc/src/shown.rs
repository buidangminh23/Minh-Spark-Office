use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Swap {
    pub at: usize,
    pub len: usize,
    pub shown: usize,
}

#[derive(Clone, Debug, Default)]
pub struct Swaps(Vec<Swap>);

impl Swaps {
    pub fn add(&mut self, swap: Swap) {
        if swap.len + swap.shown > 0 {
            self.0.push(swap);
        }
    }

    pub fn append_to(&mut self, other: &mut Self) {
        other.0.append(&mut self.0);
    }

    pub fn shown(&self, source: usize) -> usize {
        let passed = self.0.iter().take_while(|swap| swap.at + swap.len <= source);
        let (gone, added) = passed.fold((0, 0), |sum, swap| (sum.0 + swap.len, sum.1 + swap.shown));
        source + added - gone
    }

    pub fn source(&self, shown: usize) -> usize {
        let (mut gone, mut added) = (0, 0);
        for swap in &self.0 {
            let start = swap.at + added - gone;
            if shown <= start {
                break;
            }
            if shown < start + swap.shown {
                return if (shown - start) * 2 > swap.shown { swap.at + swap.len } else { swap.at };
            }
            gone += swap.len;
            added += swap.shown;
        }
        shown + gone - added
    }

    pub fn range(&self, source: Range<usize>) -> Range<usize> {
        self.shown(source.start)..self.shown(source.end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_label_in_front_and_a_field_inside_map_both_ways() {
        let mut swaps = Swaps::default();
        swaps.add(Swap { at: 0, len: 0, shown: 3 });
        swaps.add(Swap { at: 4, len: 3, shown: 10 });
        assert_eq!([0, 4, 7, 9].map(|at| swaps.shown(at)), [3, 7, 17, 19]);
        assert_eq!([0, 2, 3, 7, 9, 15, 17, 19].map(|at| swaps.source(at)), [0, 0, 0, 4, 4, 7, 7, 9]);
    }
}
