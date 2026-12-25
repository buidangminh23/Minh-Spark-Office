const GREEK: &str = "41Α 42Β 43Χ 44Δ 45Ε 46Φ 47Γ 48Η 49Ι 4Aϑ 4BΚ 4CΛ 4DΜ 4EΝ 4FΟ 50Π 51Θ 52Ρ 53Σ 54Τ 55Υ 56ς 57Ω 58Ξ 59Ψ 5AΖ 61α 62β 63χ 64δ 65ε 66φ 67γ 68η 69ι 6Aϕ 6Bκ 6Cλ 6Dμ 6Eν 6Fο 70π 71θ 72ρ 73σ 74τ 75υ 76ϖ 77ω 78ξ 79ψ 7Aζ 22∀ 24∃ 27∋ 2D− 40≅ 5C∴ 5E⊥ A3≤ A5∞ AB↔ AC← AD↑ AE→ AF↓ B0° B1± B3≥ B4× B5∝ B6∂ B7• B8÷ B9≠ BA≡ BB≈ BC… C4⊗ C5⊕ C6∅ C7∩ C8∪ C9⊃ CA⊇ CB⊄ CC⊂ CD⊆ CE∈ CF∉ D0∠ D1∇ D2® D3© D4™ D5∏ D6√ D7⋅ D8¬ D9∧ DA∨ DB⇔ DC⇐ DD⇑ DE⇒ DF⇓ E5∑ F2∫";
const WINGDINGS: &str = "28☎ 2A✉ 4A☺ 4C☹ 6C● 6E■ 6F□ 71❑ 72❒ 75◆ 76❖ 9F• A1○ A7▪ A8◻ AB★ D8➢ DF← E0→ E1↑ E2↓ E8➔ EF⇦ F0⇨ F1⇧ F2⇩ FB✗ FC✓ FD☒ FE☑";
const FIRST_PRINTABLE: u32 = 0x20;
const LAST_CODE: u32 = 0xffff;
const PRIVATE_BASE: u32 = 0xf000;
const PRIVATE_LAST: u32 = 0xf0ff;

fn look_up(table: &str, code: u32) -> Option<char> {
    let key = format!("{code:02X}");
    table.split(' ').find_map(|entry| entry.strip_prefix(key.as_str())?.chars().next())
}

pub fn symbol(font: &str, code: u32) -> Option<char> {
    if !(FIRST_PRINTABLE..=LAST_CODE).contains(&code) {
        return None;
    }
    let legacy = if (PRIVATE_BASE..=PRIVATE_LAST).contains(&code) { code - PRIVATE_BASE } else { code };
    let wingdings = font.eq_ignore_ascii_case("wingdings");
    let table = if wingdings { Some(WINGDINGS) } else { font.eq_ignore_ascii_case("symbol").then_some(GREEK) };
    let known = table.filter(|_| legacy <= 0xff).and_then(|table| look_up(table, legacy));
    known.or_else(|| char::from_u32(if wingdings { code } else { legacy }))
}

pub fn symbol_from_hex(font: &str, code: &str) -> Option<char> {
    symbol(font, u32::from_str_radix(code, 16).ok()?)
}
