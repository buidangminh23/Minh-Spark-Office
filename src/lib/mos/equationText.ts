const TOKEN = /\\[a-zA-Z]+\*?|\\.|\S/gu;
const SPACING = new Set(['\\,', '\\;', '\\:', '\\!', '\\>', '\\ ', '~', '\\quad', '\\qquad', '\\left', '\\right', '\\displaystyle', '\\textstyle', '\\limits', '\\nolimits']);
const UNWRAPPED = new Set(['\\mathrm', '\\mathit', '\\text', '\\textrm', '\\operatorname', '\\mathnormal']);
const ALIASES: Record<string, string> = {
  '\\varphi': '\\phi', '\\dfrac': '\\frac', '\\tfrac': '\\frac', '\\overline': '\\bar',
  '\\times': '\\cdot', '\\ast': '\\cdot', '*': '\\cdot', '×': '\\cdot', '·': '\\cdot', '⋅': '\\cdot',
  'φ': '\\phi', 'ϕ': '\\phi', 'μ': '\\mu', 'µ': '\\mu', 'η': '\\eta', 'Δ': '\\Delta', '∆': '\\Delta', '√': '\\sqrt', '∑': '\\sum', 'Σ': '\\sum',
  '\\lbrace': '\\{', '\\rbrace': '\\}',
};
const ARGUMENTS: Record<string, number> = { '\\frac': 2, '\\binom': 2, '\\sqrt': 1, '\\bar': 1, '\\hat': 1, '\\vec': 1, '\\dot': 1, '\\ddot': 1, '\\tilde': 1 };
const FUNCTIONS = new Set(['\\sin', '\\cos', '\\tan', '\\cot', '\\ln', '\\log', '\\exp']);
const PRODUCT = '\\cdot';
const isDigit = (token: string | undefined) => token !== undefined && /^\d$/.test(token);

function normaliseTokens(tokens: string[]): string[] {
  let at = 0;
  const skipSpacing = () => { while (SPACING.has(tokens[at])) at += 1; };
  const wrapped = (items: string[]) => items.length > 2 && items[0] === '(' && items.indexOf(')') === items.length - 1 ? items.slice(1, -1) : items;

  const argument = (): string[] => {
    skipSpacing();
    if (tokens[at] === '{') { at += 1; return wrapped(sequence('}')); }
    return at < tokens.length && tokens[at] !== '}' ? atom() : [];
  };

  const atom = (): string[] => {
    const token = ALIASES[tokens[at]] ?? tokens[at];
    at += 1;
    if (token === '{') return sequence('}');
    if (UNWRAPPED.has(token)) return argument();
    const count = ARGUMENTS[token];
    if (!count) return [token];
    const result = [token];
    skipSpacing();
    if (token === '\\sqrt' && tokens[at] === '[') { at += 1; result.push('[', ...sequence(']'), ']'); }
    for (let index = 0; index < count; index += 1) result.push('{', ...argument(), '}');
    return result;
  };

  const scripts = (): string[] => {
    const found: Record<string, string[]> = {};
    for (skipSpacing(); tokens[at] === '_' || tokens[at] === '^'; skipSpacing()) {
      const mark = tokens[at];
      at += 1;
      found[mark] = [...(found[mark] ?? []), ...argument()];
    }
    return ['_', '^'].flatMap((mark) => (found[mark]?.length ? [mark, '{', ...found[mark], '}'] : []));
  };

  const sequence = (closing?: string): string[] => {
    const items: string[] = [];
    while (at < tokens.length && tokens[at] !== closing) {
      if (SPACING.has(tokens[at])) { at += 1; continue; }
      if (tokens[at] === '_' || tokens[at] === '^') { items.push(...scripts()); continue; }
      const next = atom();
      const previous = items.at(-1);
      if (previous === PRODUCT && !(isDigit(items.at(-2)) && isDigit(next[0]))) items.pop();
      if (FUNCTIONS.has(items.at(-1) ?? '') && next[0] === '(' && tokens[at + 1] === ')') {
        items.push(...atom());
        at += 1;
        continue;
      }
      if (next[0] === ',' && isDigit(previous) && isDigit(tokens[at])) items.push('.');
      else items.push(...next);
      items.push(...scripts());
    }
    at += 1;
    if (items.at(-1) === PRODUCT) items.pop();
    return items;
  };

  return sequence();
}

export function equationText(value: unknown): string {
  const source = String(value ?? '').trim().replace(/^\$+|\$+$/g, '');
  return normaliseTokens(source.match(TOKEN)?.filter((token) => token.trim() !== '') ?? []).join(' ');
}
