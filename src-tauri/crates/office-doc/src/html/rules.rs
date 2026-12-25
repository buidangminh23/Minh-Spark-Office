use super::attributes::{attr, leading_number, number, pixels, tag, whole, Attrs, Element, Rule, Take, BLOCK, CELL, HEADING, IMAGE, LIST, TABLE, TEXT_STYLE};
use super::style::declared;
use super::write::escaped;
use crate::fields::Fields;
use markup5ever_rcdom::Handle;
use serde_json::Value as Json;

const ALIGNMENTS: [&str; 4] = ["left", "center", "right", "justify"];
const PROTOCOLS: [&str; 10] = ["http", "https", "ftp", "ftps", "mailto", "tel", "callto", "sms", "cid", "xmpp"];
const LANGUAGE: &str = "language-";

pub(super) enum Meaning {
    Mark(&'static str, Attrs),
    Node(&'static str, Attrs),
    Skipped,
    Unknown,
}

struct Marked {
    tag: &'static str,
    marker: &'static str,
    node: &'static str,
    rules: &'static [Rule],
}

const fn marked(tag: &'static str, marker: &'static str, node: &'static str, rules: &'static [Rule]) -> Marked {
    Marked { tag, marker, node, rules }
}

const TITLED: [Rule; 5] = [("showTitle", "data-showtitle", Take::Yes), ("titleText", "data-titletext", Take::Text), ("leader", "data-leader", Take::Text), ("rightAlign", "data-rightalign", Take::Yes), ("columns", "data-columns", Take::Count)];

const ATOMS: [Marked; 25] = [
    marked("sup", "data-footnote", "footnote", &[("text", "data-footnote", Take::Text), ("kind", "data-kind", Take::Text)]),
    marked("a", "data-file-object", "fileObject", &[("name", "data-file-name", Take::Text), ("size", "data-file-size", Take::Number), ("mime", "data-file-mime", Take::Text), ("data", "data-file-object", Take::Text)]),
    marked("span", "data-merge-field", "mergeField", &[("name", "data-merge-field", Take::Text)]),
    marked("span", "data-merge-block", "mergeBlock", &[("kind", "data-merge-block", Take::Text), ("options", "data-merge-options", Take::Text)]),
    marked("span", "data-latex", "equation", &[("latex", "data-latex", Take::Text), ("display", "data-display", Take::Yes), ("numbered", "data-numbered", Take::Yes), ("align", "data-align", Take::Text), ("size", "data-size", Take::Count), ("color", "data-color", Take::Text), ("boxed", "data-boxed", Take::Yes)]),
    marked("span", "data-chip-kind", "smartChip", &[("kind", "data-chip-kind", Take::Text), ("value", "data-chip-value", Take::Text), ("options", "data-chip-options", Take::Text)]),
    marked("span", "data-citation", "citation", &[("sourceId", "data-citation", Take::Text)]),
    marked("span", "data-bookmark", "bookmark", &[("name", "data-bookmark", Take::Text)]),
    marked("span", "data-xref", "crossRef", &[("target", "data-xref", Take::Text), ("show", "data-xref-show", Take::Text)]),
    marked("span", "data-index-term", "indexEntry", &[("term", "data-index-term", Take::Text)]),
    marked("span", "data-toa-text", "authorityEntry", &[("text", "data-toa-text", Take::Text), ("short", "data-toa-short", Take::Text), ("category", "data-toa-category", Take::Text)]),
    marked("span", "data-field-kind", "docField", &[("kind", "data-field-kind", Take::Text), ("format", "data-field-format", Take::Text), ("fid", "data-field-id", Take::Text)]),
    marked("span", "data-esign-kind", "esignField", &[("kind", "data-esign-kind", Take::Text), ("signer", "data-esign-signer", Take::Text), ("value", "data-esign-value", Take::Text), ("image", "data-esign-image", Take::Text), ("signedAt", "data-esign-at", Take::Text)]),
    marked("div", "data-page-break", "pageBreak", &[("kind", "data-break-kind", Take::Text)]),
    marked("hr", "data-page-break", "pageBreak", &[("kind", "data-break-kind", Take::Text)]),
    marked("div", "data-toc", "tableOfContents", &[("levels", "data-levels", Take::Count), ("showPages", "data-showpages", Take::Yes)]),
    marked("div", "data-figure-list", "figureList", &[("captionKind", "data-captionkind", Take::Text), ("showPages", "data-showpages", Take::Yes)]),
    marked("div", "data-bibliography", "bibliography", &[("all", "data-all", Take::Yes)]),
    marked("div", "data-doc-index", "docIndex", &[("rightPages", "data-rightpages", Take::Yes)]),
    marked("div", "data-endnote-list", "endnoteList", &[]),
    marked("div", "data-authority-list", "authorityList", &[("category", "data-category", Take::Text), ("passim", "data-passim", Take::Yes)]),
    marked("div", "data-video-embed", "videoEmbed", &[("url", "data-url", Take::Text), ("width", "data-width", Take::Number)]),
    marked("div", "data-text-box", "textBox", &[("wordShape", "data-word-shape", Take::Text), ("align", "data-align", Take::Text), ("fill", "data-fill", Take::Text), ("stroke", "data-stroke", Take::Text), ("boxWidth", "data-boxwidth", Take::Text), ("hidden", "data-object-hidden", Take::Present), ("name", "data-object-name", Take::Text)]),
    marked("div", "data-shape-group", "shapeGroup", &[("wordShape", "data-word-shape", Take::Text), ("wordObjects", "data-word-objects", Take::Text), ("hidden", "data-object-hidden", Take::Present), ("name", "data-object-name", Take::Text)]),
    marked("div", "data-column-section", "columnSection", &[("count", "data-columns", Take::Number)]),
];

const LISTED: [&str; 6] = ["tableOfContents", "figureList", "bibliography", "docIndex", "endnoteList", "authorityList"];
const CHANGE: &[Rule] = &[("author", "data-author", Take::Text), ("date", "data-date", Take::Number), ("scope", "data-scope", Take::Text)];
const FORMAT_CHANGE: &[Rule] = &[("author", "data-author", Take::Text), ("date", "data-date", Take::Number), ("ops", "data-ops", Take::Text)];
const COMMENT: &[Rule] = &[("commentId", "data-comment-id", Take::Text)];
const LINK: &[Rule] = &[("href", "href", Take::Text), ("target", "target", Take::Text), ("rel", "rel", Take::Text), ("class", "class", Take::Text), ("title", "title", Take::Text)];

fn read(element: &Element, rules: &[Rule]) -> Attrs {
    let mut attrs = Attrs::new();
    element.read(rules, &mut attrs);
    attrs
}

fn is_allowed_address(address: &str) -> bool {
    let plain: String = address.chars().filter(|letter| *letter > ' ' && !letter.is_control()).collect();
    let scheme = plain.split_once(':').map(|parts| parts.0).filter(|scheme| scheme.starts_with(|letter: char| letter.is_ascii_alphabetic()) && scheme.chars().all(|letter| letter.is_ascii_alphanumeric() || "+.-".contains(letter)));
    !plain.is_empty() && scheme.is_none_or(|scheme| PROTOCOLS.contains(&scheme.to_lowercase().as_str()))
}

pub(super) fn text_style(element: &Element) -> Option<Attrs> {
    if element.tag != "span" || element.style.is_empty() && !element.has("style") {
        return None;
    }
    let mut attrs = read(element, TEXT_STYLE);
    if let Some(family) = declared(&element.style, "font-family") {
        attrs.insert("fontFamily".to_owned(), family.into());
    }
    Some(attrs)
}

fn mark_of(element: &Element) -> Option<Meaning> {
    let plain = |name| Some(Meaning::Mark(name, Attrs::new()));
    match element.tag {
        "ins" => Some(Meaning::Mark("insertion", read(element, CHANGE))),
        "del" if element.has("data-author") => Some(Meaning::Mark("deletion", read(element, CHANGE))),
        "a" if element.attr("href").is_some_and(|address| is_allowed_address(&address)) => Some(Meaning::Mark("link", read(element, LINK))),
        "strong" => plain("bold"),
        "b" if declared(&element.style, "font-weight") != Some("normal") => plain("bold"),
        "code" => plain("code"),
        "em" => plain("italic"),
        "i" if declared(&element.style, "font-style") != Some("normal") => plain("italic"),
        "s" | "del" | "strike" => plain("strike"),
        "u" => plain("underline"),
        "sub" => plain("subscript"),
        "sup" => plain("superscript"),
        "mark" => Some(highlight(element)),
        "span" if element.has("data-comment-id") => Some(Meaning::Mark("comment", read(element, COMMENT))),
        "span" if element.has("data-format-change") => Some(Meaning::Mark("formatChange", read(element, FORMAT_CHANGE))),
        _ => None,
    }
}

fn highlight(element: &Element) -> Meaning {
    let color = element.attr("data-color").filter(|color| !color.is_empty()).or_else(|| declared(&element.style, "background-color").map(str::to_owned));
    Meaning::Mark("highlight", color.map(|color| ("color".to_owned(), color.into())).into_iter().collect())
}

fn atom_of(element: &Element) -> Option<Meaning> {
    let found = ATOMS.iter().find(|atom| atom.tag == element.tag && element.has(atom.marker))?;
    let mut attrs = read(element, found.rules);
    if LISTED.contains(&found.node) {
        element.read(&TITLED, &mut attrs);
    }
    Some(Meaning::Node(found.node, attrs))
}

pub(super) fn dressed(name: &str, attrs: &Fields) -> Option<(&'static str, String)> {
    let found = ATOMS.iter().find(|atom| atom.node == name)?;
    let titled = if LISTED.contains(&name) { &TITLED[..] } else { &[] };
    let mut text = String::new();
    let mut marked = false;
    for (key, attribute, _) in found.rules.iter().chain(titled) {
        let Some(value) = attrs.json(key).filter(|value| !value.is_null()) else { continue };
        marked |= *attribute == found.marker;
        text += &format!(" {attribute}=\"{}\"", escaped(value.as_str().map_or_else(|| value.to_string(), str::to_owned).as_str()));
    }
    if !marked {
        text += &format!(" {}=\"true\"", found.marker);
    }
    Some((found.tag, text))
}

fn line_height(style: &str) -> Option<f64> {
    let value = declared(style, "line-height").filter(|value| !value.ends_with("px"))?;
    leading_number(value)
}

fn text_block(element: &Element) -> Attrs {
    let mut attrs = read(element, BLOCK);
    if let Some(line) = line_height(&element.style) {
        attrs.insert("lineHeight".to_owned(), whole(line));
    }
    if let Some(align) = declared(&element.style, "text-align").filter(|align| ALIGNMENTS.contains(align)) {
        attrs.insert("textAlign".to_owned(), align.into());
    }
    attrs
}

fn heading(element: &Element) -> Attrs {
    let mut attrs = text_block(element);
    attrs.insert("level".to_owned(), Json::from(element.tag.as_bytes()[1] - b'0'));
    element.read(HEADING, &mut attrs);
    attrs
}

fn number_type(style: &str) -> Option<&'static str> {
    Some(match declared(style, "list-style-type")?.to_lowercase().as_str() {
        "upper-roman" => "I",
        "lower-roman" => "i",
        "upper-alpha" | "upper-latin" => "A",
        "lower-alpha" | "lower-latin" => "a",
        _ => return None,
    })
}

fn ordered(element: &Element) -> Attrs {
    let mut attrs = read(element, LIST);
    let start = element.attr("start").and_then(|start| leading_number(&start)).unwrap_or(1.0);
    attrs.insert("start".to_owned(), whole(start.trunc()));
    let first = find_tag(element.node, "li").and_then(|item| attr(&item, "style")).unwrap_or_default();
    let named = element.attr("type").filter(|kind| !kind.is_empty());
    if let Some(kind) = named.or_else(|| number_type(&element.style).or_else(|| number_type(&first)).map(str::to_owned)) {
        attrs.insert("type".to_owned(), kind.into());
    }
    attrs
}

pub(super) fn find_tag(node: &Handle, wanted: &str) -> Option<Handle> {
    let mut waiting: Vec<Handle> = node.children.borrow().iter().rev().cloned().collect();
    while let Some(node) = waiting.pop() {
        if tag(&node) == Some(wanted) {
            return Some(node);
        }
        waiting.extend(node.children.borrow().iter().rev().cloned());
    }
    None
}

fn row(element: &Element) -> Attrs {
    let mut attrs = Attrs::new();
    let height = declared(&element.style, "height").map(str::to_owned).or_else(|| element.attr("data-row-height"));
    if let Some(height) = height.and_then(|height| leading_number(&height)).filter(|height| *height > 0.0) {
        attrs.insert("rowHeight".to_owned(), whole(height.round()));
    }
    if element.has("data-repeat-header") {
        attrs.insert("repeatHeader".to_owned(), true.into());
    }
    attrs
}

fn cell(element: &Element) -> Attrs {
    let mut attrs = read(element, CELL);
    for key in ["colspan", "rowspan"] {
        attrs.insert(key.to_owned(), element.attr(key).and_then(|span| number(&span)).map_or(Json::from(1), whole));
    }
    if let Some(widths) = element.attr("colwidth").filter(|widths| !widths.is_empty()) {
        attrs.insert("colwidth".to_owned(), widths.split(',').map(|width| leading_number(width).map_or(Json::Null, |width| whole(width.trunc()))).collect());
    }
    let fill = ["background-color", "background"].iter().find_map(|name| declared(&element.style, name)).map(str::to_owned).or_else(|| element.attr("data-background"));
    if let Some(fill) = fill.filter(|fill| !fill.is_empty()) {
        attrs.insert("backgroundColor".to_owned(), fill.into());
    }
    let align = declared(&element.style, "text-align").map(str::to_owned).or_else(|| element.attr("align")).map(|align| align.trim().to_lowercase());
    if let Some(align) = align.filter(|align| ALIGNMENTS[..3].contains(&align.as_str())) {
        attrs.insert("align".to_owned(), align.into());
    }
    attrs
}

fn image(element: &Element) -> Attrs {
    let mut attrs = read(element, IMAGE);
    attrs.insert("src".to_owned(), element.attr("src").unwrap_or_default().trim().into());
    let width = element.attr("width").or_else(|| declared(&element.style, "width").map(str::to_owned)).map(|width| width.trim().to_owned()).filter(|width| !width.is_empty());
    if let Some(width) = width {
        let sized = number(width.trim_end_matches("px")).filter(|_| !width.starts_with(['-', '+']));
        attrs.insert("width".to_owned(), sized.map_or_else(|| width.into(), whole));
    }
    if let Some(height) = element.attr("height") {
        attrs.insert("height".to_owned(), pixels(&height).or_else(|| number(&height)).map_or_else(|| height.into(), whole));
    }
    attrs
}

fn code(element: &Element) -> Attrs {
    let first = element.node.children.borrow().iter().find(|child| tag(child).is_some()).and_then(|child| attr(child, "class")).unwrap_or_default();
    let language = first.split_whitespace().find_map(|class| class.strip_prefix(LANGUAGE)).filter(|language| !language.is_empty());
    language.map(|language| ("language".to_owned(), language.into())).into_iter().collect()
}

fn list_or_item(element: &Element) -> Option<Meaning> {
    let kind = element.attr("data-type").unwrap_or_default();
    Some(match (element.tag, kind.as_str()) {
        ("ul", "taskList") => Meaning::Node("taskList", Attrs::new()),
        ("ul", _) => Meaning::Node("bulletList", read(element, LIST)),
        ("ol", _) => Meaning::Node("orderedList", ordered(element)),
        ("li", "taskItem") => {
            let checked = element.attr("data-checked").is_some_and(|checked| checked.is_empty() || checked == "true");
            Meaning::Node("taskItem", [("checked".to_owned(), checked.into())].into_iter().collect())
        }
        ("li", _) => Meaning::Node("listItem", Attrs::new()),
        _ => return None,
    })
}

fn table(element: &Element) -> Attrs {
    let mut attrs = read(element, TABLE);
    attrs.entry("tableStyle").or_insert_with(|| "grid".into());
    attrs
}

pub(super) fn meaning(element: &Element) -> Meaning {
    if let Some(found) = atom_of(element).or_else(|| mark_of(element)).or_else(|| list_or_item(element)) {
        return found;
    }
    let (name, attrs) = match element.tag {
        "p" => ("paragraph", text_block(element)),
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => ("heading", heading(element)),
        "blockquote" => ("blockquote", Attrs::new()),
        "pre" => ("codeBlock", code(element)),
        "hr" => ("horizontalRule", Attrs::new()),
        "br" => ("hardBreak", Attrs::new()),
        "table" => ("table", table(element)),
        "tr" => ("tableRow", row(element)),
        "td" => ("tableCell", cell(element)),
        "th" => ("tableHeader", cell(element)),
        "img" if element.has("src") => ("image", image(element)),
        "head" | "noscript" | "object" | "script" | "style" | "title" => return Meaning::Skipped,
        _ => return Meaning::Unknown,
    };
    Meaning::Node(name, attrs)
}
