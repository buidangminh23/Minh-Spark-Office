use crate::math_parse::{parse, Class, Face, Mark, Node};

const NAMESPACE: &str = "http://www.w3.org/1998/Math/MathML";
const RULE: &str = "1px solid";
const BAR: &str = "\u{203e}";
const LOW_BAR: &str = "_";
const BRACE_ABOVE: &str = "\u{23de}";
const BRACE_BELOW: &str = "\u{23df}";
const ARROW: &str = "\u{2192}";

fn escaped(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn symbol(text: &str, class: Class, face: Face) -> String {
    let tag = match class {
        _ if !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit() || byte == b'.') => "mn",
        Class::Word => "mtext",
        Class::Letter | Class::Plain => "mi",
        _ => "mo",
    };
    let look = match (tag, face) {
        (_, Face::Bold) => " style=\"font-weight:bold\"",
        ("mi", Face::Upright) => " mathvariant=\"normal\"",
        ("mo", _) if matches!(class, Class::Open | Class::Close) => " stretchy=\"false\"",
        _ => "",
    };
    format!("<{tag}{look}>{}</{tag}>", escaped(text))
}

fn attached(tags: [&str; 3], base: &Node, (below, above): (Option<&Node>, Option<&Node>)) -> String {
    let [low, high, both] = tags;
    let base = write(base);
    match (below, above) {
        (Some(below), Some(above)) => format!("<{both}>{base}{}{}</{both}>", write(below), write(above)),
        (Some(below), None) => format!("<{low}>{base}{}</{low}>", write(below)),
        (None, Some(above)) => format!("<{high}>{base}{}</{high}>", write(above)),
        (None, None) => base,
    }
}

fn grid(rows: &[Vec<Node>], is_left: bool, bars: &[usize]) -> String {
    let align = if is_left { "text-align:left;" } else { "" };
    let cell = |(column, cell): (usize, &Node)| {
        let bar = if bars.contains(&column) { format!("border-left:{RULE};") } else { String::new() };
        let look = if align.is_empty() && bar.is_empty() { String::new() } else { format!(" style=\"{align}{bar}\"") };
        format!("<mtd{look}>{}</mtd>", write(cell))
    };
    let rows: String = rows.iter().map(|row| format!("<mtr>{}</mtr>", row.iter().enumerate().map(cell).collect::<String>())).collect();
    format!("<mtable>{rows}</mtable>")
}

fn marked(body: &Node, mark: Mark) -> String {
    let body = write(body);
    let struck = |notation: &str| format!("<menclose notation=\"{notation}\">{body}</menclose>");
    match mark {
        Mark::Frame => format!("<mrow style=\"border:{RULE};padding:0.2em\">{body}</mrow>"),
        Mark::Rising => struck("updiagonalstrike"),
        Mark::Falling => struck("downdiagonalstrike"),
        Mark::Cross => struck("updiagonalstrike downdiagonalstrike"),
        Mark::Arrow => format!("<mover>{body}<mo stretchy=\"true\">{ARROW}</mo></mover>"),
        Mark::BraceAbove => format!("<mover>{body}<mo stretchy=\"true\">{BRACE_ABOVE}</mo></mover>"),
        Mark::BraceBelow => format!("<munder>{body}<mo stretchy=\"true\">{BRACE_BELOW}</mo></munder>"),
    }
}

fn fence(sign: &str) -> String {
    if sign.is_empty() || sign == "." {
        return String::new();
    }
    format!("<mo fence=\"true\" stretchy=\"true\">{}</mo>", escaped(sign))
}

fn write(node: &Node) -> String {
    match node {
        Node::Row(nodes) => format!("<mrow>{}</mrow>", nodes.iter().map(write).collect::<String>()),
        Node::Symbol { text, class, face } => symbol(text, *class, *face),
        Node::Large { text, is_word: true, .. } => format!("<mi>{}</mi>", escaped(text)),
        Node::Large { text, .. } => format!("<mo largeop=\"true\">{}</mo>", escaped(text)),
        Node::Fraction { top, bottom, has_rule } => {
            let rule = if *has_rule { "" } else { " linethickness=\"0\"" };
            format!("<mfrac{rule}>{}{}</mfrac>", write(top), write(bottom))
        }
        Node::Root { body, index: Some(index) } => format!("<mroot>{}{}</mroot>", write(body), write(index)),
        Node::Root { body, index: None } => format!("<msqrt>{}</msqrt>", write(body)),
        Node::Script { base, below, above } => {
            let tags = if matches!(**base, Node::Large { has_limits: true, .. }) { ["munder", "mover", "munderover"] } else { ["msub", "msup", "msubsup"] };
            attached(tags, base, (below.as_deref(), above.as_deref()))
        }
        Node::Stack { base, below, above } => attached(["munder", "mover", "munderover"], base, (below.as_deref(), above.as_deref())),
        Node::Accent { body, sign } => format!("<mover accent=\"true\">{}<mo>{}</mo></mover>", write(body), escaped(sign)),
        Node::Line { body, is_above: true } => format!("<mover>{}<mo stretchy=\"true\">{BAR}</mo></mover>", write(body)),
        Node::Line { body, is_above: false } => format!("<munder>{}<mo stretchy=\"true\">{LOW_BAR}</mo></munder>", write(body)),
        Node::Fence { left, right, body } => format!("<mrow>{}{}{}</mrow>", fence(left), write(body), fence(right)),
        Node::Grid { rows, is_left, bars } => grid(rows, *is_left, bars),
        Node::Marked { body, mark } => marked(body, *mark),
        Node::Space(width) => format!("<mspace width=\"{width}em\"/>"),
    }
}

pub fn mathml(latex: &str, display: bool) -> Option<String> {
    let layout = if display { "block" } else { "inline" };
    Some(format!("<math xmlns=\"{NAMESPACE}\" display=\"{layout}\">{}</math>", write(&parse(latex)?)))
}

#[cfg(test)]
mod tests {
    use super::mathml;

    #[test]
    fn formulas_become_markup() {
        let made = mathml("\\frac{a}{2}+\\sqrt[3]{x^2}", true).unwrap();
        assert!(made.starts_with("<math xmlns=\"http://www.w3.org/1998/Math/MathML\" display=\"block\">"), "{made}");
        for wanted in ["<mfrac>", "<mn>2</mn>", "<mroot>", "<msup>", "<mo>+</mo>"] {
            assert!(made.contains(wanted), "{wanted} in {made}");
        }
    }

    #[test]
    fn limits_and_grids_keep_their_parts() {
        let made = mathml("\\sum_{i=1}^{n} \\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}", false).unwrap();
        assert!(made.contains("<munderover>") && made.matches("<mtd").count() == 4, "{made}");
    }

    #[test]
    fn text_never_becomes_markup() {
        let made = mathml("\\text{<script>}<1", false).unwrap();
        assert!(!made.contains("<script"), "{made}");
        assert!(mathml("\\write18{rm}", false).is_none());
    }
}
