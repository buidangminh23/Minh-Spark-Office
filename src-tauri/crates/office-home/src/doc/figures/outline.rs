const MOST_ITEMS: usize = 200;
const DEEPEST: usize = 12;

#[derive(Debug, PartialEq)]
pub(super) struct Item {
    pub text: String,
    pub children: Vec<Item>,
}

fn row(line: &str) -> Option<(usize, String)> {
    let text = line.trim();
    let text = text.strip_prefix(['-', '•', '*']).map_or(text, str::trim_start);
    let indent: usize = line.chars().map_while(|letter| match letter { ' ' => Some(1), '\t' => Some(2), _ => None }).sum();
    (!text.is_empty()).then(|| ((indent / 2).min(DEEPEST), text.to_owned()))
}

fn branch(rows: &[(usize, String)]) -> Vec<Item> {
    let (mut items, mut rest) = (Vec::new(), rows);
    while let Some(((level, text), after)) = rest.split_first() {
        let count = after.iter().take_while(|row| row.0 > *level).count();
        let (children, next) = after.split_at(count);
        items.push(Item { text: text.clone(), children: branch(children) });
        rest = next;
    }
    items
}

pub(super) fn items(text: &str) -> Vec<Item> {
    branch(&text.lines().filter_map(row).take(MOST_ITEMS).collect::<Vec<_>>())
}

impl Item {
    pub fn details(&self, between: &str) -> String {
        self.children.iter().map(|child| child.text.as_str()).collect::<Vec<_>>().join(between)
    }

    pub fn with_details(&self) -> String {
        if self.children.is_empty() { self.text.clone() } else { format!("{}: {}", self.text, self.details(", ")) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn indents_make_children() {
        let read = items("A\n  - b\n    c\n\td\nE\n\n");
        assert_eq!((read.len(), read[0].details("|"), read[0].children[0].children.len()), (2, "b|d".to_owned(), 1));
        assert!(items(&"  x\n".repeat(5000)).len() <= MOST_ITEMS);
    }
}
