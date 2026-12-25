use crate::xml::Element;

pub const SYMBOLS: &[(&str, char)] = &[
    ("alpha", 'α'), ("beta", 'β'), ("gamma", 'γ'), ("delta", 'δ'), ("epsilon", 'ε'), ("zeta", 'ζ'), ("eta", 'η'), ("theta", 'θ'), ("iota", 'ι'), ("kappa", 'κ'),
    ("lambda", 'λ'), ("mu", 'μ'), ("nu", 'ν'), ("xi", 'ξ'), ("pi", 'π'), ("rho", 'ρ'), ("sigma", 'σ'), ("tau", 'τ'), ("upsilon", 'υ'), ("phi", 'φ'),
    ("chi", 'χ'), ("psi", 'ψ'), ("omega", 'ω'), ("Gamma", 'Γ'), ("Delta", 'Δ'), ("Theta", 'Θ'), ("Lambda", 'Λ'), ("Xi", 'Ξ'), ("Pi", 'Π'), ("Sigma", 'Σ'),
    ("Upsilon", 'Υ'), ("Phi", 'Φ'), ("Psi", 'Ψ'), ("Omega", 'Ω'), ("leq", '≤'), ("le", '≤'), ("geq", '≥'), ("ge", '≥'), ("neq", '≠'), ("ne", '≠'),
    ("approx", '≈'), ("equiv", '≡'), ("pm", '±'), ("mp", '∓'), ("times", '×'), ("cdot", '·'), ("div", '÷'), ("infty", '∞'), ("partial", '∂'), ("nabla", '∇'),
    ("to", '→'), ("rightarrow", '→'), ("leftarrow", '←'), ("Rightarrow", '⇒'), ("Leftrightarrow", '⇔'), ("in", '∈'), ("notin", '∉'), ("subset", '⊂'),
    ("subseteq", '⊆'), ("supset", '⊃'), ("supseteq", '⊇'), ("cup", '∪'), ("cap", '∩'), ("emptyset", '∅'), ("forall", '∀'), ("exists", '∃'), ("neg", '¬'),
    ("land", '∧'), ("lor", '∨'), ("implies", '⇒'), ("iff", '⇔'), ("sim", '∼'), ("cong", '≅'), ("propto", '∝'), ("perp", '⊥'), ("parallel", '∥'),
    ("angle", '∠'), ("degree", '°'), ("circ", '∘'), ("bullet", '•'), ("ldots", '…'), ("cdots", '⋯'), ("vdots", '⋮'), ("ddots", '⋱'),
];
pub const FUNCTIONS: &[&str] = &["sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "coth", "arcsin", "arccos", "arctan", "log", "ln", "lg", "exp", "det", "dim", "gcd", "deg", "ker", "arg", "lim", "max", "min", "sup", "inf", "limsup", "liminf"];
pub const LIMITS: &[&str] = &["lim", "max", "min", "sup", "inf", "limsup", "liminf"];
pub const ACCENTS: &[(char, &str)] = &[
    ('\u{302}', "hat"), ('\u{303}', "tilde"), ('\u{304}', "bar"), ('¯', "bar"), ('\u{307}', "dot"), ('\u{308}', "ddot"), ('\u{20d7}', "vec"), ('\u{30c}', "check"), ('\u{301}', "acute"), ('\u{300}', "grave"), ('\u{306}', "breve"),
];
pub const GROUPS: &[(char, &str)] = &[('⏟', "underbrace"), ('⏞', "overbrace"), ('→', "overrightarrow"), ('←', "overleftarrow")];
pub const DELIMITERS: &[(char, &str)] = &[
    ('{', "\\{"), ('}', "\\}"), ('‖', "\\|"), ('⟨', "\\langle "), ('〈', "\\langle "), ('⟩', "\\rangle "), ('〉', "\\rangle "), ('⌈', "\\lceil "), ('⌉', "\\rceil "), ('⌊', "\\lfloor "), ('⌋', "\\rfloor "),
];
pub const NARY: &[(char, &str)] = &[('∑', "\\sum"), ('∫', "\\int"), ('∏', "\\prod"), ('∮', "\\oint")];
const ESCAPES: &[(char, &str)] = &[('\\', "\\backslash "), ('{', "\\{"), ('}', "\\}"), ('%', "\\%"), ('&', "\\&"), ('#', "\\#"), ('_', "\\_"), ('$', "\\$"), ('^', "\\^{}"), ('~', "\\sim ")];
const TEXT_ESCAPES: &[(char, &str)] = &[('\\', "\\textbackslash{}"), ('^', "\\textasciicircum{}"), ('~', "\\textasciitilde{}")];
const TEXT_SPECIAL: &str = "{}%&#_$";

fn look(table: &[(char, &'static str)], letter: char) -> Option<&'static str> {
    table.iter().find(|entry| entry.0 == letter).map(|entry| entry.1)
}

fn named(table: &[(char, &'static str)], text: &str) -> Option<&'static str> {
    let mut letters = text.chars();
    let letter = letters.next()?;
    letters.next().is_none().then(|| look(table, letter)).flatten()
}

fn setting<'a>(element: &'a Element, holder: &str, name: &str) -> Option<&'a str> {
    element.child(holder).unwrap_or(element).child(name)?.get("m:val")
}

fn plain_name(text: &str) -> &str {
    let text = text.trim();
    let inner = text.strip_prefix("\\text{").and_then(|rest| rest.strip_suffix('}'));
    inner.filter(|inner| !inner.is_empty() && inner.bytes().all(|byte| byte.is_ascii_alphabetic())).unwrap_or(text)
}

fn is_command(text: &str) -> bool {
    let name = text.strip_prefix('\\').map(|rest| rest.strip_suffix(' ').unwrap_or(rest));
    name.is_some_and(|name| !name.is_empty() && name.bytes().all(|byte| byte.is_ascii_alphabetic()))
}

fn script_base(text: String) -> String {
    if text.chars().count() > 1 && !is_command(&text) { format!("{{{text}}}") } else { text }
}

fn is_stacked(element: &Element) -> bool {
    element.is("f") && setting(element, "fPr", "type") == Some("noBar")
}

fn run_text(element: &Element) -> String {
    let text: String = element.children("t").map(Element::text).collect();
    let normal = element.child("rPr").unwrap_or(element).child("nor").is_some_and(|normal| !matches!(normal.get("m:val"), Some("0" | "false" | "off")));
    if normal && text.chars().any(|letter| letter.is_whitespace() || letter.is_alphabetic()) {
        let escaped: String = text.chars().map(|letter| look(TEXT_ESCAPES, letter).map_or_else(|| if TEXT_SPECIAL.contains(letter) { format!("\\{letter}") } else { letter.to_string() }, str::to_owned)).collect();
        return format!("\\text{{{escaped}}}");
    }
    let symbol = |letter: char| SYMBOLS.iter().find(|entry| entry.1 == letter).map(|entry| format!("\\{} ", entry.0));
    text.chars().map(|letter| symbol(letter).or_else(|| look(ESCAPES, letter).map(str::to_owned)).unwrap_or_else(|| letter.to_string())).collect()
}

fn part(element: &Element, name: &str) -> String {
    element.child(name).map(to_latex).unwrap_or_default()
}

fn delimiter(value: &str) -> &str {
    if value.is_empty() { "." } else { named(DELIMITERS, value).unwrap_or(value) }
}

fn delimited(element: &Element) -> String {
    let (open, close) = (setting(element, "dPr", "begChr").unwrap_or("("), setting(element, "dPr", "endChr").unwrap_or(")"));
    let entries: Vec<&Element> = element.children("e").collect();
    let only: Vec<&Element> = entries.iter().flat_map(|entry| entry.elements()).filter(|child| !child.is("ctrlPr")).collect();
    if let (1, [stacked]) = (entries.len(), only.as_slice()) {
        if is_stacked(stacked) && (open, close) == ("(", ")") {
            return format!("\\binom{{{}}}{{{}}}", part(stacked, "num"), part(stacked, "den"));
        }
    }
    let between = match setting(element, "dPr", "sepChr").unwrap_or("|") {
        "|" => "\\middle|",
        "" => " ",
        other => named(DELIMITERS, other).unwrap_or(other),
    };
    let items: Vec<String> = entries.into_iter().map(to_latex).collect();
    format!("\\left{}{}\\right{}", delimiter(open), items.join(between), delimiter(close))
}

fn nary(element: &Element) -> String {
    let symbol = setting(element, "naryPr", "chr").unwrap_or("∫");
    let script = |mark: char, text: String| if text.is_empty() { text } else { format!("{mark}{{{text}}}") };
    format!("{}{}{} {}", named(NARY, symbol).unwrap_or(symbol), script('_', part(element, "sub")), script('^', part(element, "sup")), part(element, "e"))
}

fn limit(element: &Element, mark: char, stacked: &str) -> String {
    let base = part(element, "e");
    let name = plain_name(&base);
    let end = part(element, "lim");
    if LIMITS.contains(&name) { format!("\\{name}{mark}{{{end}}}") } else { format!("\\{stacked}{{{end}}}{{{name}}}") }
}

fn wrapped(element: &Element, command: Option<&str>) -> String {
    let inner = part(element, "e");
    command.map_or(inner.clone(), |command| format!("\\{command}{{{inner}}}"))
}

fn rows(element: &Element) -> String {
    let row = |row: &Element| row.children("e").map(to_latex).collect::<Vec<_>>().join(" & ");
    format!("\\begin{{matrix}}{}\\end{{matrix}}", element.children("mr").map(row).collect::<Vec<_>>().join(" \\\\ "))
}

fn aligned(element: &Element) -> String {
    let rows: Vec<String> = element.children("e").map(|row| to_latex(row).replace("\\&", "&")).collect();
    format!("\\begin{{aligned}}{}\\end{{aligned}}", rows.join(" \\\\ "))
}

fn function(element: &Element) -> String {
    let name = part(element, "fName");
    let name = plain_name(&name);
    let command = if FUNCTIONS.contains(&name) { "\\" } else { "" };
    format!("{command}{name} {}", part(element, "e"))
}

fn radical(element: &Element) -> String {
    let degree = part(element, "deg");
    let degree = if degree.is_empty() { degree } else { format!("[{degree}]") };
    format!("\\sqrt{degree}{{{}}}", part(element, "e"))
}

pub fn to_latex(element: &Element) -> String {
    let part = |name: &str| part(element, name);
    match element.local() {
        "r" => run_text(element),
        "f" if is_stacked(element) => format!("\\begin{{matrix}}{} \\\\ {}\\end{{matrix}}", part("num"), part("den")),
        "f" => format!("\\frac{{{}}}{{{}}}", part("num"), part("den")),
        "rad" => radical(element),
        "sSup" => format!("{}^{{{}}}", script_base(part("e")), part("sup")),
        "sSub" => format!("{}_{{{}}}", script_base(part("e")), part("sub")),
        "sSubSup" => format!("{}_{{{}}}^{{{}}}", script_base(part("e")), part("sub"), part("sup")),
        "sPre" => format!("{{}}_{{{}}}^{{{}}}{}", part("sub"), part("sup"), script_base(part("e"))),
        "nary" => nary(element),
        "d" => delimited(element),
        "limLow" => limit(element, '_', "underset"),
        "limUpp" => limit(element, '^', "overset"),
        "acc" => wrapped(element, named(ACCENTS, setting(element, "accPr", "chr").unwrap_or("\u{302}"))),
        "groupChr" => wrapped(element, named(GROUPS, setting(element, "groupChrPr", "chr").unwrap_or("⏟"))),
        "bar" => wrapped(element, Some(if setting(element, "barPr", "pos") == Some("top") { "overline" } else { "underline" })),
        "borderBox" => wrapped(element, Some("boxed")),
        "m" => rows(element),
        "eqArr" => aligned(element),
        "func" => function(element),
        name if name.ends_with("Pr") => String::new(),
        _ => element.elements().map(to_latex).collect(),
    }
}
