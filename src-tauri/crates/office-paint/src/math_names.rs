use crate::math_parse::{Class, Mark};

pub(crate) const SYMBOLS: &[(Class, &[(&str, &str)])] = &[
    (Class::Letter, &[
        ("alpha", "α"), ("beta", "β"), ("gamma", "γ"), ("delta", "δ"), ("epsilon", "ϵ"), ("varepsilon", "ε"), ("zeta", "ζ"), ("eta", "η"), ("theta", "θ"), ("vartheta", "ϑ"), ("iota", "ι"), ("kappa", "κ"), ("lambda", "λ"), ("mu", "μ"),
        ("nu", "ν"), ("xi", "ξ"), ("pi", "π"), ("varpi", "ϖ"), ("rho", "ρ"), ("varrho", "ϱ"), ("sigma", "σ"), ("varsigma", "ς"), ("tau", "τ"), ("upsilon", "υ"), ("phi", "ϕ"), ("varphi", "φ"), ("chi", "χ"), ("psi", "ψ"), ("omega", "ω"),
        ("ell", "ℓ"), ("imath", "ı"), ("jmath", "ȷ"),
    ]),
    (Class::Plain, &[
        ("Gamma", "Γ"), ("Delta", "Δ"), ("Theta", "Θ"), ("Lambda", "Λ"), ("Xi", "Ξ"), ("Pi", "Π"), ("Sigma", "Σ"), ("Upsilon", "Υ"), ("Phi", "Φ"), ("Psi", "Ψ"), ("Omega", "Ω"), ("infty", "∞"), ("partial", "∂"), ("nabla", "∇"), ("hbar", "ℏ"),
        ("Re", "ℜ"), ("Im", "ℑ"), ("aleph", "ℵ"), ("forall", "∀"), ("exists", "∃"), ("nexists", "∄"), ("emptyset", "∅"), ("varnothing", "∅"), ("neg", "¬"), ("lnot", "¬"), ("angle", "∠"), ("triangle", "△"), ("measuredangle", "∡"), ("square", "□"), ("frown", "⌢"), ("sharp", "♯"), ("flat", "♭"), ("checkmark", "✓"), ("degree", "°"), ("prime", "′"),
        ("ldots", "…"), ("dots", "…"), ("cdots", "⋯"), ("vdots", "⋮"), ("ddots", "⋱"), ("{", "{"), ("}", "}"), ("%", "%"), ("$", "$"), ("#", "#"), ("&", "&"), ("_", "_"), ("|", "‖"), ("vert", "|"), ("Vert", "‖"), ("top", "⊤"), ("bot", "⊥"),
    ]),
    (Class::Operator, &[
        ("pm", "±"), ("mp", "∓"), ("times", "×"), ("div", "÷"), ("cdot", "⋅"), ("ast", "∗"), ("star", "⋆"), ("circ", "∘"), ("bullet", "∙"), ("cap", "∩"), ("cup", "∪"), ("setminus", "∖"), ("wedge", "∧"), ("land", "∧"), ("vee", "∨"), ("lor", "∨"),
        ("oplus", "⊕"), ("ominus", "⊖"), ("bmod", "mod"), ("otimes", "⊗"), ("odot", "⊙"), ("dagger", "†"),
    ]),
    (Class::Relation, &[
        ("leq", "≤"), ("le", "≤"), ("geq", "≥"), ("ge", "≥"), ("neq", "≠"), ("ne", "≠"), ("approx", "≈"), ("equiv", "≡"), ("sim", "∼"), ("simeq", "≃"), ("cong", "≅"), ("propto", "∝"), ("ll", "≪"), ("gg", "≫"), ("in", "∈"), ("notin", "∉"),
        ("ni", "∋"), ("subset", "⊂"), ("supset", "⊃"), ("subseteq", "⊆"), ("supseteq", "⊇"), ("mid", "∣"), ("parallel", "∥"), ("perp", "⊥"), ("to", "→"), ("rightarrow", "→"), ("leftarrow", "←"), ("gets", "←"), ("leftrightarrow", "↔"),
        ("Rightarrow", "⇒"), ("implies", "⟹"), ("Leftarrow", "⇐"), ("Leftrightarrow", "⇔"), ("iff", "⟺"), ("mapsto", "↦"), ("uparrow", "↑"), ("downarrow", "↓"), ("longrightarrow", "⟶"), ("rightleftharpoons", "⇌"), ("models", "⊨"), ("vdash", "⊢"),
        ("leqslant", "⩽"), ("geqslant", "⩾"), ("prec", "≺"), ("succ", "≻"), ("nmid", "∤"), ("Uparrow", "⇑"), ("Downarrow", "⇓"), ("nearrow", "↗"), ("searrow", "↘"), ("Longrightarrow", "⟹"), ("longleftarrow", "⟵"), ("therefore", "∴"), ("because", "∵"),
    ]),
    (Class::Open, &[("langle", "⟨"), ("lfloor", "⌊"), ("lceil", "⌈"), ("lbrace", "{"), ("lbrack", "[")]),
    (Class::Close, &[("rangle", "⟩"), ("rfloor", "⌋"), ("rceil", "⌉"), ("rbrace", "}"), ("rbrack", "]")]),
];

pub(crate) const LARGE: &[(&str, &str, bool)] = &[
    ("sum", "∑", true), ("prod", "∏", true), ("coprod", "∐", true), ("bigcup", "⋃", true), ("bigcap", "⋂", true), ("bigvee", "⋁", true), ("bigwedge", "⋀", true), ("bigoplus", "⨁", true), ("bigotimes", "⨂", true),
    ("int", "∫", false), ("iint", "∬", false), ("iiint", "∭", false), ("oint", "∮", false), ("oiint", "∯", false),
];

pub(crate) const FUNCTIONS: &[&str] = &[
    "sin", "cos", "tan", "cot", "sec", "csc", "arcsin", "arccos", "arctan", "sinh", "cosh", "tanh", "log", "ln", "lg", "exp", "det", "dim", "ker", "deg", "gcd", "arg", "hom", "Pr",
];

pub(crate) const LIMITS: &[&str] = &["lim", "max", "min", "sup", "inf", "limsup", "liminf", "argmax", "argmin"];

pub(crate) const MARKS: &[(&str, Mark)] = &[
    ("boxed", Mark::Frame), ("cancel", Mark::Rising), ("bcancel", Mark::Falling), ("xcancel", Mark::Cross), ("overrightarrow", Mark::Arrow), ("overbrace", Mark::BraceAbove), ("underbrace", Mark::BraceBelow),
];

pub(crate) const SPACES: &[(&str, f32)] = &[(",", 0.167), (":", 0.222), (">", 0.222), (";", 0.278), ("!", -0.167), (" ", 0.25), ("quad", 1.0), ("qquad", 2.0)];

pub(crate) const ACCENTS: &[(&str, &str)] = &[("hat", "ˆ"), ("widehat", "ˆ"), ("tilde", "˜"), ("widetilde", "˜"), ("dot", "˙"), ("ddot", "¨"), ("check", "ˇ"), ("breve", "˘"), ("acute", "´"), ("grave", "`"), ("vec", "→")];

pub(crate) const FACES: &[(&str, crate::math_parse::Face)] = {
    use crate::math_parse::Face;
    &[
        ("text", Face::Upright), ("textrm", Face::Upright), ("mathrm", Face::Upright), ("operatorname", Face::Upright), ("mathsf", Face::Upright), ("mathtt", Face::Upright), ("textbf", Face::Bold), ("mathbf", Face::Bold), ("boldsymbol", Face::Bold), ("bm", Face::Bold),
        ("mathit", Face::Italic), ("textit", Face::Italic), ("mathbb", Face::Double), ("mathcal", Face::Script), ("mathscr", Face::Script),
    ]
};
