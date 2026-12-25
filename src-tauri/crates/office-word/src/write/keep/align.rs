use std::collections::HashMap;
use std::ops::Range;

type Pair = (usize, usize);

fn rising(pairs: &[Pair]) -> Vec<Pair> {
    let mut tails: Vec<usize> = Vec::new();
    let mut before: Vec<Option<usize>> = Vec::with_capacity(pairs.len());
    for (index, pair) in pairs.iter().enumerate() {
        let at = tails.partition_point(|tail| pairs[*tail].1 < pair.1);
        before.push(at.checked_sub(1).map(|last| tails[last]));
        match tails.get_mut(at) {
            Some(tail) => *tail = index,
            None => tails.push(index),
        }
    }
    let mut out: Vec<Pair> = std::iter::successors(tails.last().copied(), |at| before[*at]).map(|at| pairs[at]).collect();
    out.reverse();
    out
}

fn anchors(old: &[u64], new: &[u64], spans: &(Range<usize>, Range<usize>)) -> Vec<Pair> {
    let mut seen: HashMap<u64, (usize, usize, Pair)> = HashMap::new();
    for at in spans.0.clone() {
        let entry = seen.entry(old[at]).or_default();
        entry.0 += 1;
        entry.2 .0 = at;
    }
    for at in spans.1.clone() {
        if let Some(entry) = seen.get_mut(&new[at]) {
            entry.1 += 1;
            entry.2 .1 = at;
        }
    }
    let mut pairs: Vec<Pair> = seen.into_values().filter(|entry| entry.0 == 1 && entry.1 == 1).map(|entry| entry.2).collect();
    pairs.sort_unstable();
    rising(&pairs)
}

pub fn aligned(old: &[u64], new: &[u64]) -> Vec<Option<usize>> {
    let mut out = vec![None; old.len()];
    let mut work = vec![(0..old.len(), 0..new.len())];
    while let Some((mut left, mut right)) = work.pop() {
        while !left.is_empty() && !right.is_empty() && old[left.start] == new[right.start] {
            out[left.start] = Some(right.start);
            left.start += 1;
            right.start += 1;
        }
        while !left.is_empty() && !right.is_empty() && old[left.end - 1] == new[right.end - 1] {
            left.end -= 1;
            right.end -= 1;
            out[left.end] = Some(right.end);
        }
        let spans = (left, right);
        let found = anchors(old, new, &spans);
        let mut from = (spans.0.start, spans.1.start);
        for pair in &found {
            out[pair.0] = Some(pair.1);
            work.push((from.0..pair.0, from.1..pair.1));
            from = (pair.0 + 1, pair.1 + 1);
        }
        if !found.is_empty() {
            work.push((from.0..spans.0.end, from.1..spans.1.end));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::aligned;

    #[test]
    fn follows_insertions_removals_and_moves_in_order() {
        assert_eq!(aligned(&[1, 2, 3, 4], &[1, 9, 2, 4]), [Some(0), Some(2), None, Some(3)]);
        assert_eq!(aligned(&[1, 2, 3], &[3, 1, 2]), [Some(1), Some(2), None]);
        assert_eq!(aligned(&[5, 5, 1, 5], &[5, 7, 1, 5, 5]), [Some(0), None, Some(2), Some(4)]);
        assert!(aligned(&[], &[1]).is_empty());
    }
}
