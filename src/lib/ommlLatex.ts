export const SYMBOLS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  leq: '≤', le: '≤', geq: '≥', ge: '≥', neq: '≠', ne: '≠', approx: '≈', equiv: '≡', pm: '±', mp: '∓', times: '×', cdot: '·', div: '÷', infty: '∞', partial: '∂', nabla: '∇', to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔', in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', supseteq: '⊇', cup: '∪', cap: '∩', emptyset: '∅', forall: '∀', exists: '∃', neg: '¬', land: '∧', lor: '∨', implies: '⇒', iff: '⇔', sim: '∼', cong: '≅', propto: '∝', perp: '⊥', parallel: '∥', angle: '∠', degree: '°', circ: '∘', bullet: '•', ldots: '…', cdots: '⋯', vdots: '⋮', ddots: '⋱',
  lim: 'lim', sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', log: 'log', ln: 'ln', exp: 'exp', min: 'min', max: 'max',
};

const LATEX_OF_SYMBOL = new Map(Object.entries(SYMBOLS).reverse().filter(([, symbol]) => symbol.length === 1).map(([name, symbol]) => [symbol, `\\${name} `]));
const LATEX_ESCAPES: Record<string, string> = { '\\': '\\backslash ', '{': '\\{', '}': '\\}', '%': '\\%', '&': '\\&', '#': '\\#', _: '\\_', $: '\\$', '^': '\\^{}', '~': '\\sim ' };
const TEXT_ESCAPES: Record<string, string> = { '\\': '\\textbackslash{}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' };
const FUNCTIONS = new Set(['sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'sinh', 'cosh', 'tanh', 'coth', 'arcsin', 'arccos', 'arctan', 'log', 'ln', 'lg', 'exp', 'det', 'dim', 'gcd', 'deg', 'ker', 'arg', 'lim', 'max', 'min', 'sup', 'inf', 'limsup', 'liminf']);
const GROUP_ACCENTS: Record<string, string> = { '⏟': 'underbrace', '⏞': 'overbrace', '→': 'overrightarrow', '←': 'overleftarrow' };
const DELIMITERS: Record<string, string> = { '{': '\\{', '}': '\\}', '‖': '\\|', '⟨': '\\langle ', '〈': '\\langle ', '⟩': '\\rangle ', '〉': '\\rangle ', '⌈': '\\lceil ', '⌉': '\\rceil ', '⌊': '\\lfloor ', '⌋': '\\rfloor ' };
const ACCENTS: Record<string, string> = { '\u0302': 'hat', '\u0303': 'tilde', '\u0304': 'bar', '¯': 'bar', '\u0307': 'dot', '\u0308': 'ddot', '\u20d7': 'vec', '\u030c': 'check', '\u0301': 'acute', '\u0300': 'grave', '\u0306': 'breve' };
const LIMIT_FUNCTIONS = new Set(['lim', 'max', 'min', 'sup', 'inf', 'limsup', 'liminf']);
const NARY_COMMANDS: Record<string, string> = { '∑': '\\sum', '∫': '\\int', '∏': '\\prod', '∮': '\\oint' };

const mathChild = (el: Element, name: string) => Array.from(el.children).find((c) => c.localName === name) ?? null;
const mathValue = (el: Element | null) => el?.getAttribute('m:val') ?? null;
const plainName = (text: string) => text.trim().replace(/^\\text\{([A-Za-z]+)\}$/, '$1');
const isStacked = (el: Element) => el.localName === 'f' && mathValue(mathChild(mathChild(el, 'fPr') ?? el, 'type')) === 'noBar';
const scriptBase = (text: string) => (text.length > 1 && !/^\\[A-Za-z]+ ?$/.test(text) ? `{${text}}` : text);

export function ommlToLatex(el: Element | null): string {
  if (!el) return '';
  const part = (name: string) => ommlToLatex(mathChild(el, name));
  switch (el.localName) {
    case 'r': {
      const text = Array.from(el.children).filter((child) => child.localName === 't').map((child) => child.textContent ?? '').join('');
      const normal = mathChild(mathChild(el, 'rPr') ?? el, 'nor');
      if (normal && !/^(0|false|off)$/.test(mathValue(normal) ?? '') && /[\s\p{L}]/u.test(text)) return `\\text{${text.replace(/[\\{}%&#_$^~]/g, (char) => TEXT_ESCAPES[char] ?? `\\${char}`)}}`;
      return Array.from(text, (char) => LATEX_OF_SYMBOL.get(char) ?? LATEX_ESCAPES[char] ?? char).join('');
    }
    case 'f': return isStacked(el) ? `\\begin{matrix}${part('num')} \\\\ ${part('den')}\\end{matrix}` : `\\frac{${part('num')}}{${part('den')}}`;
    case 'rad': {
      const degree = part('deg');
      return degree ? `\\sqrt[${degree}]{${part('e')}}` : `\\sqrt{${part('e')}}`;
    }
    case 'sSup': return `${scriptBase(part('e'))}^{${part('sup')}}`;
    case 'sSub': return `${scriptBase(part('e'))}_{${part('sub')}}`;
    case 'sSubSup': return `${scriptBase(part('e'))}_{${part('sub')}}^{${part('sup')}}`;
    case 'nary': {
      const symbol = mathValue(mathChild(mathChild(el, 'naryPr') ?? el, 'chr')) ?? '∫';
      const sub = part('sub');
      const sup = part('sup');
      return `${NARY_COMMANDS[symbol] ?? symbol}${sub ? `_{${sub}}` : ''}${sup ? `^{${sup}}` : ''} ${part('e')}`;
    }
    case 'd': {
      const props = mathChild(el, 'dPr') ?? el;
      const delimiter = (value: string | null) => (value === '' ? '.' : DELIMITERS[value ?? ''] ?? value);
      const separator = mathValue(mathChild(props, 'sepChr')) ?? '|';
      const entries = Array.from(el.children).filter((child) => child.localName === 'e');
      const only = entries.length === 1 ? Array.from(entries[0].children).filter((child) => child.localName !== 'ctrlPr') : [];
      if (only.length === 1 && isStacked(only[0]) && (mathValue(mathChild(props, 'begChr')) ?? '(') === '(' && (mathValue(mathChild(props, 'endChr')) ?? ')') === ')') return `\\binom{${ommlToLatex(mathChild(only[0], 'num'))}}{${ommlToLatex(mathChild(only[0], 'den'))}}`;
      const items = entries.map(ommlToLatex);
      return `\\left${delimiter(mathValue(mathChild(props, 'begChr')) ?? '(')}${items.join(separator === '|' ? '\\middle|' : (DELIMITERS[separator] ?? separator) || ' ')}\\right${delimiter(mathValue(mathChild(props, 'endChr')) ?? ')')}`;
    }
    case 'limLow': {
      const base = plainName(part('e'));
      return LIMIT_FUNCTIONS.has(base) ? `\\${base}_{${part('lim')}}` : `\\underset{${part('lim')}}{${base}}`;
    }
    case 'limUpp': {
      const base = plainName(part('e'));
      return LIMIT_FUNCTIONS.has(base) ? `\\${base}^{${part('lim')}}` : `\\overset{${part('lim')}}{${base}}`;
    }
    case 'acc': {
      const accent = ACCENTS[mathValue(mathChild(mathChild(el, 'accPr') ?? el, 'chr')) ?? '\u0302'];
      return accent ? `\\${accent}{${part('e')}}` : part('e');
    }
    case 'm': {
      const rows = Array.from(el.children).filter((child) => child.localName === 'mr').map((row) => Array.from(row.children).filter((cell) => cell.localName === 'e').map(ommlToLatex).join(' & '));
      return `\\begin{matrix}${rows.join(' \\\\ ')}\\end{matrix}`;
    }
    case 'bar': return `\\${mathValue(mathChild(mathChild(el, 'barPr') ?? el, 'pos')) === 'top' ? 'overline' : 'underline'}{${part('e')}}`;
    case 'groupChr': {
      const command = GROUP_ACCENTS[mathValue(mathChild(mathChild(el, 'groupChrPr') ?? el, 'chr')) ?? '⏟'];
      return command ? `\\${command}{${part('e')}}` : part('e');
    }
    case 'borderBox': return `\\boxed{${part('e')}}`;
    case 'sPre': return `{}_{${part('sub')}}^{${part('sup')}}${scriptBase(part('e'))}`;
    case 'eqArr': return `\\begin{aligned}${Array.from(el.children).filter((child) => child.localName === 'e').map((row) => ommlToLatex(row).replace(/\\&/g, '&')).join(' \\\\ ')}\\end{aligned}`;
    case 'func': {
      const name = plainName(part('fName'));
      return `${FUNCTIONS.has(name) ? `\\${name}` : name} ${part('e')}`;
    }
    case 'rPr':
    case 'ctrlPr':
    case 'naryPr':
    case 'dPr':
    case 'fPr':
    case 'radPr':
    case 'sSupPr':
    case 'sSubPr':
    case 'sSubSupPr':
    case 'accPr':
    case 'mPr':
    case 'limLowPr':
    case 'limUppPr':
    case 'funcPr': return '';
    default: return Array.from(el.children).map(ommlToLatex).join('');
  }
}
