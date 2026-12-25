use std::collections::VecDeque;

const BLOCKS: [&str; 20] = ["paragraph", "blockquote", "bulletList", "codeBlock", "heading", "horizontalRule", "orderedList", "table", "taskList", "pageBreak", "tableOfContents", "figureList", "bibliography", "docIndex", "endnoteList", "textBox", "shapeGroup", "columnSection", "videoEmbed", "authorityList"];
const LEAVES: [&str; 9] = ["horizontalRule", "pageBreak", "tableOfContents", "figureList", "bibliography", "docIndex", "endnoteList", "videoEmbed", "authorityList"];
const INLINES: [&str; 16] = ["text", "hardBreak", "image", "footnote", "mergeField", "mergeBlock", "equation", "smartChip", "citation", "bookmark", "crossRef", "indexEntry", "authorityEntry", "docField", "fileObject", "esignField"];
const RANKS: [&str; 14] = ["link", "textStyle", "bold", "code", "italic", "strike", "underline", "highlight", "subscript", "superscript", "comment", "insertion", "deletion", "formatChange"];
const CHANGES: [&str; 2] = ["insertion", "deletion"];

pub(super) fn is_inline(name: &str) -> bool {
    INLINES.contains(&name)
}

pub(super) fn is_text_block(name: &str) -> bool {
    matches!(name, "paragraph" | "heading" | "codeBlock")
}

pub(super) fn is_leaf(name: &str) -> bool {
    is_inline(name) || LEAVES.contains(&name)
}

fn is_block(name: &str) -> bool {
    BLOCKS.contains(&name)
}

pub(super) fn accepts(parent: &str, started: bool, child: &str) -> bool {
    match parent {
        "paragraph" | "heading" => is_inline(child),
        "codeBlock" => child == "text",
        "bulletList" | "orderedList" => child == "listItem",
        "taskList" => child == "taskItem",
        "listItem" | "taskItem" => if started { is_block(child) } else { child == "paragraph" },
        "table" => child == "tableRow",
        "tableRow" => matches!(child, "tableCell" | "tableHeader"),
        "shapeGroup" => child == "textBox",
        _ => is_block(child),
    }
}

fn inner(parent: &str, started: bool) -> Vec<&'static str> {
    const OTHERS: [&str; 5] = ["listItem", "taskItem", "tableRow", "tableCell", "tableHeader"];
    BLOCKS.iter().chain(&OTHERS).copied().filter(|name| !is_leaf(name) && accepts(parent, started, name)).collect()
}

pub(super) fn wrapping(parent: &str, started: bool, child: &str) -> Option<Vec<&'static str>> {
    if accepts(parent, started, child) {
        return Some(Vec::new());
    }
    let mut seen: Vec<&str> = Vec::new();
    let mut waiting: VecDeque<Vec<&'static str>> = inner(parent, started).into_iter().map(|name| vec![name]).collect();
    while let Some(route) = waiting.pop_front() {
        let last = route[route.len() - 1];
        if seen.contains(&last) {
            continue;
        }
        seen.push(last);
        if accepts(last, false, child) {
            return Some(route);
        }
        waiting.extend(inner(last, false).into_iter().map(|name| [route.as_slice(), &[name]].concat()));
    }
    None
}

pub(super) fn filler(parent: &str) -> Option<&'static str> {
    match parent {
        "paragraph" | "heading" | "codeBlock" | "tableRow" | "shapeGroup" => None,
        "bulletList" | "orderedList" => Some("listItem"),
        "taskList" => Some("taskItem"),
        "table" => Some("tableRow"),
        _ => Some("paragraph"),
    }
}

pub(super) fn rank(mark: &str) -> usize {
    RANKS.iter().position(|name| *name == mark).unwrap_or(RANKS.len())
}

pub(super) fn excludes(mark: &str, other: &str) -> bool {
    match mark {
        "code" => true,
        "comment" => false,
        _ if CHANGES.contains(&mark) => CHANGES.contains(&other),
        _ => mark == other,
    }
}
