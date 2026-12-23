const table = (entries: string) => new Map(entries.split(' ').map((entry) => [parseInt(entry.slice(0, 2), 16), entry.slice(2)]));

const GREEK = table('41Α 42Β 43Χ 44Δ 45Ε 46Φ 47Γ 48Η 49Ι 4Aϑ 4BΚ 4CΛ 4DΜ 4EΝ 4FΟ 50Π 51Θ 52Ρ 53Σ 54Τ 55Υ 56ς 57Ω 58Ξ 59Ψ 5AΖ 61α 62β 63χ 64δ 65ε 66φ 67γ 68η 69ι 6Aϕ 6Bκ 6Cλ 6Dμ 6Eν 6Fο 70π 71θ 72ρ 73σ 74τ 75υ 76ϖ 77ω 78ξ 79ψ 7Aζ 22∀ 24∃ 27∋ 2D− 40≅ 5C∴ 5E⊥ A3≤ A5∞ AB↔ AC← AD↑ AE→ AF↓ B0° B1± B3≥ B4× B5∝ B6∂ B7• B8÷ B9≠ BA≡ BB≈ BC… C4⊗ C5⊕ C6∅ C7∩ C8∪ C9⊃ CA⊇ CB⊄ CC⊂ CD⊆ CE∈ CF∉ D0∠ D1∇ D2® D3© D4™ D5∏ D6√ D7⋅ D8¬ D9∧ DA∨ DB⇔ DC⇐ DD⇑ DE⇒ DF⇓ E5∑ F2∫');
const WINGDINGS = table('28☎ 2A✉ 4A☺ 4C☹ 6C● 6E■ 6F□ 71❑ 72❒ 75◆ 76❖ 9F• A1○ A7▪ A8◻ AB★ D8➢ DF← E0→ E1↑ E2↓ E8➔ EF⇦ F0⇨ F1⇧ F2⇩ FB✗ FC✓ FD☒ FE☑');

export function symbolText(font: string | null, code: string | null): string {
  const value = parseInt(code ?? '', 16);
  if (!Number.isFinite(value) || value < 0x20 || value > 0xffff || (value >= 0xd800 && value < 0xe000)) return '';
  const legacy = value >= 0xf000 && value <= 0xf0ff ? value - 0xf000 : value;
  const symbols = /^symbol$/i.test(font ?? '') ? GREEK : /^wingdings$/i.test(font ?? '') ? WINGDINGS : null;
  return symbols?.get(legacy) ?? String.fromCodePoint(symbols === WINGDINGS ? value : legacy);
}

export const symbolFromXml = (xml: string) => symbolText(/\bw:font="([^"]*)"/.exec(xml)?.[1] ?? null, /\bw:char="([^"]*)"/.exec(xml)?.[1] ?? null);
