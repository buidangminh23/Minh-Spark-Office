use crate::fields::Fields;
use crate::inline::Picture;
use crate::marks::MarkKind;
use crate::node::Kind;
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Missing {
    Html,
    Structure,
    TextBox,
    Shape,
    Columns,
    SectionBreak,
    Equation,
    SmartChip,
    Reference,
    GeneratedList,
    Note,
    MergeField,
    Video,
    Attachment,
    Signature,
    TrackedChanges,
    Comments,
    Protection,
    Ink,
    Watermark,
    LineNumbers,
    Hyphenation,
    VerticalAlignment,
    HeadingNumbers,
    Background,
    PageEffect,
    DropCap,
    VerticalText,
    FloatingImage,
    EditedImage,
    Drawing,
    LinkedImage,
    AutomaticTable,
    ListNumbering,
    TextEffect,
    Unknown,
}

pub type Found = BTreeSet<Missing>;

pub(crate) const PICTURE_TYPES: [&str; 4] = ["data:image/png;base64,", "data:image/jpeg;base64,", "data:image/jpg;base64,", "data:image/webp;base64,"];

pub fn unknown_node(name: &str) -> Missing {
    match name {
        "textBox" => Missing::TextBox,
        "shapeGroup" => Missing::Shape,
        "columnSection" => Missing::Columns,
        "equation" => Missing::Equation,
        "smartChip" => Missing::SmartChip,
        "citation" | "bookmark" | "crossRef" | "indexEntry" | "authorityEntry" => Missing::Reference,
        "tableOfContents" | "figureList" | "bibliography" | "docIndex" | "endnoteList" | "authorityList" => Missing::GeneratedList,
        "footnote" => Missing::Note,
        "mergeField" | "mergeBlock" | "docField" => Missing::MergeField,
        "videoEmbed" => Missing::Video,
        "fileObject" => Missing::Attachment,
        "esignField" => Missing::Signature,
        _ => Missing::Unknown,
    }
}

pub fn unknown_mark(name: &str) -> Missing {
    match name {
        "comment" => Missing::Comments,
        "insertion" | "deletion" | "formatChange" => Missing::TrackedChanges,
        _ => Missing::Unknown,
    }
}

fn is_not(attrs: &Fields, key: &str, plain: &[&str]) -> bool {
    attrs.has(key) && attrs.text(key).is_none_or(|value| !plain.contains(&value.as_str()))
}

fn note(found: &mut Found, checks: &[(bool, Missing)]) {
    found.extend(checks.iter().filter(|check| check.0).map(|check| check.1));
}

const LABELLED_STYLE: &str = "label:";

fn is_numbered_by_label(attrs: &Fields) -> bool {
    ["levelIndent", "numberLabel", "series"].iter().any(|key| attrs.has(key)) || attrs.text("listStyle").is_some_and(|style| style.starts_with(LABELLED_STYLE))
}

pub fn check_block(kind: Kind, attrs: &Fields, found: &mut Found) {
    note(found, &[
        (attrs.has("insertedBreak") || attrs.has("deletedBreak"), Missing::TrackedChanges),
        (attrs.has("locked"), Missing::Protection),
        (attrs.has("dropCap"), Missing::DropCap),
        (kind == Kind::PageBreak && is_not(attrs, "kind", &["page"]), Missing::SectionBreak),
        (kind.is_cell() && attrs.has("textDirection"), Missing::VerticalText),
        (is_numbered_by_label(attrs), Missing::ListNumbering),
        (kind == Kind::Table && is_not(attrs, "autofit", &["window", "fixed"]), Missing::AutomaticTable),
    ]);
}

pub fn check_mark(kind: MarkKind, attrs: &Fields, found: &mut Found) {
    let styled = kind == MarkKind::TextStyle;
    let effect = attrs.has("textShadow") || is_not(attrs, "fontVariant", &["normal"]) || is_not(attrs, "letterSpacing", &["normal", "0px", "0pt"]) || attrs.has("underlineStyle") || attrs.has("underlineColor") || is_not(attrs, "textTransform", &["uppercase", "none"]);
    note(found, &[(styled && effect, Missing::TextEffect)]);
}

pub fn check_picture(picture: &Picture, found: &mut Found) {
    let attrs = &picture.attrs;
    let turned = ["flipH", "flipV", "rotate", "hidden"].iter().any(|key| attrs.has(key));
    let floats = matches!(attrs.text("align").as_deref(), Some("left" | "right"));
    let readable = picture.source().is_some_and(|source| PICTURE_TYPES.iter().any(|kind| source.starts_with(kind)));
    note(found, &[
        (turned || is_not(attrs, "frame", &["none"]) || attrs.has("groupItems"), Missing::EditedImage),
        (attrs.has("meta"), Missing::Drawing),
        (attrs.has("wrap") || floats, Missing::FloatingImage),
        (!readable, Missing::LinkedImage),
    ]);
}

pub fn check_page(page: &Fields, found: &mut Found) {
    note(found, &[
        (page.number("columns").is_some_and(|columns| columns > 1.0), Missing::Columns),
        (page.has("ink"), Missing::Ink),
        (page.has("protectHash") || page.has("protectMode") || page.has("trackLock"), Missing::Protection),
        (page.has("watermark"), Missing::Watermark),
        (page.has("lineNumbers"), Missing::LineNumbers),
        (page.has("hyphenate") || is_not(page, "hyphenMode", &["none", "manual"]), Missing::Hyphenation),
        (is_not(page, "verticalAlign", &["top"]), Missing::VerticalAlignment),
        (is_not(page, "headingNumbers", &["none"]), Missing::HeadingNumbers),
        (page.has("background"), Missing::Background),
        (is_not(page, "effect", &["none"]), Missing::PageEffect),
    ]);
}
