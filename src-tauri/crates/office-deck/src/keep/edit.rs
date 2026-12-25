use std::collections::BTreeSet;
use std::ops::Range;

const SMALLEST_FONT: f64 = 100.0;

#[derive(Clone, Copy, PartialEq)]
enum Axis {
    Across,
    Down,
    Both,
}

const LINES: &[&str] = &["a:ln", "a:lnL", "a:lnR", "a:lnT", "a:lnB"];
const FONTS: &[&str] = &["a:rPr", "a:endParaRPr", "a:defRPr"];
const LEVELS: &[&str] = &["a:pPr", "a:lvl1pPr", "a:lvl2pPr", "a:lvl3pPr", "a:lvl4pPr", "a:lvl5pPr", "a:lvl6pPr", "a:lvl7pPr", "a:lvl8pPr", "a:lvl9pPr"];
type Rule = (&'static [&'static str], &'static [(&'static str, Axis)]);

const RULES: [Rule; 9] = [
    (&["a:off", "a:chOff"], &[("x", Axis::Across), ("y", Axis::Down)]),
    (&["a:ext", "a:chExt"], &[("cx", Axis::Across), ("cy", Axis::Down)]),
    (&["a:gridCol"], &[("w", Axis::Across)]),
    (&["a:tr"], &[("h", Axis::Down)]),
    (LINES, &[("w", Axis::Both)]),
    (LEVELS, &[("marL", Axis::Both), ("indent", Axis::Both)]),
    (&["a:spcPts"], &[("val", Axis::Both)]),
    (&["a:bodyPr", "a:tcPr"], &[("lIns", Axis::Both), ("tIns", Axis::Both), ("rIns", Axis::Both), ("bIns", Axis::Both), ("marL", Axis::Both), ("marR", Axis::Both), ("marT", Axis::Both), ("marB", Axis::Both)]),
    (&["a:outerShdw", "a:innerShdw"], &[("blurRad", Axis::Both), ("dist", Axis::Both)]),
];

pub fn tag_name(tag: &str) -> &str {
    let tag = tag.trim_start_matches(['<', '/']);
    tag.split([' ', '/', '>', '\n', '\r', '\t']).next().unwrap_or_default()
}

pub fn value_range(tag: &str, name: &str) -> Option<Range<usize>> {
    let start = tag.match_indices(name).map(|(at, _)| at).find(|at| {
        tag[..*at].ends_with(char::is_whitespace) && tag[at + name.len()..].starts_with(['=', ' '])
    })? + name.len();
    let quote = start + tag[start..].find(['"', '\''])?;
    let end = quote + 1 + tag[quote + 1..].find(&tag[quote..=quote])?;
    Some(quote + 1..end)
}

pub fn value<'t>(tag: &'t str, name: &str) -> Option<&'t str> {
    value_range(tag, name).map(|range| &tag[range])
}

pub fn each_tag(xml: &str, mut change: impl FnMut(&str) -> Option<String>) -> String {
    let (mut output, mut rest) = (String::with_capacity(xml.len()), xml);
    while let Some((start, end)) = next_tag(rest) {
        output.push_str(&rest[..start]);
        let tag = &rest[start..end];
        match change(tag) {
            Some(changed) => output.push_str(&changed),
            None => output.push_str(tag),
        }
        rest = &rest[end..];
    }
    output + rest
}

fn next_tag(text: &str) -> Option<(usize, usize)> {
    let start = text.find('<')?;
    Some((start, start + text[start..].find('>')? + 1))
}

pub fn element(xml: &str, name: &str) -> Option<Range<usize>> {
    let mut from = 0;
    while let Some((start, end)) = next_tag(&xml[from..]) {
        let (start, end) = (from + start, from + end);
        if tag_name(&xml[start..end]) == name && !xml[start..].starts_with("</") {
            if xml[start..end].ends_with("/>") {
                return Some(start..end);
            }
            let close = format!("</{name}>");
            return xml[end..].find(&close).map(|at| start..end + at + close.len());
        }
        from = end;
    }
    None
}

pub fn without_links(xml: &str, lost: &BTreeSet<String>) -> String {
    let (mut output, mut rest) = (String::with_capacity(xml.len()), xml);
    while let Some((start, end)) = next_tag(rest) {
        let tag = &rest[start..end];
        let name = tag_name(tag);
        let is_link = name.starts_with("a:hlink") || name == "p:sld";
        if !is_link || !value(tag, "r:id").is_some_and(|id| lost.contains(id)) {
            output.push_str(&rest[..end]);
            rest = &rest[end..];
            continue;
        }
        output.push_str(&rest[..start]);
        let close = format!("</{name}>");
        let after = if tag.ends_with("/>") { end } else { rest[end..].find(&close).map_or(end, |at| end + at + close.len()) };
        rest = &rest[after..];
    }
    output + rest
}

pub fn scaled(xml: &str, [fx, fy]: [f64; 2]) -> String {
    let even = fx.min(fy);
    each_tag(xml, |tag| {
        let name = tag_name(tag);
        if tag.starts_with("</") {
            return None;
        }
        let mut changed = tag.to_owned();
        let mut apply = |attribute: &str, factor: f64, least: f64| {
            let Some(range) = value_range(&changed, attribute) else { return };
            if let Ok(number) = changed[range.clone()].parse::<f64>() {
                changed.replace_range(range, &format!("{}", (number * factor).round().max(least)));
            }
        };
        if FONTS.contains(&name) {
            apply("sz", even, SMALLEST_FONT);
        }
        for (_, attributes) in RULES.iter().filter(|(names, _)| names.contains(&name)) {
            for (attribute, axis) in *attributes {
                apply(attribute, match axis { Axis::Across => fx, Axis::Down => fy, Axis::Both => even }, f64::MIN);
            }
        }
        Some(changed)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slides_are_scaled_tag_by_tag() {
        let xml = "<a:off x=\"100\" y=\"-50\"/><a:ext uri=\"{x}\"/><a:ln w=\"10\"><a:rPr lang=\"vi\" sz=\"1800\"/></a:ln>100";
        assert_eq!(scaled(xml, [0.5, 2.0]), "<a:off x=\"50\" y=\"-100\"/><a:ext uri=\"{x}\"/><a:ln w=\"5\"><a:rPr lang=\"vi\" sz=\"900\"/></a:ln>100");
    }

    #[test]
    fn only_lost_links_go() {
        let xml = "<a:rPr><a:hlinkClick r:id=\"rId2\" action=\"x\"><a:snd/></a:hlinkClick><a:hlinkHover r:id=\"rId3\"/></a:rPr>";
        assert_eq!(without_links(xml, &BTreeSet::from(["rId2".to_owned()])), "<a:rPr><a:hlinkHover r:id=\"rId3\"/></a:rPr>");
        assert_eq!(element("<a><b/><c x=\"1\">t</c></a>", "c"), Some(7..21));
    }
}
