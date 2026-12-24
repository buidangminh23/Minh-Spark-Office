const children = (element: Element | undefined) => (element ? Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1) : []);
const child = (element: Element | undefined, name: string) => children(element).find((node) => node.localName === name);
const value = (element: Element | undefined) => (element ? Array.from(element.attributes).find((attribute) => attribute.localName === 'val')?.value ?? '' : undefined);
const enabled = (element: Element | undefined) => !!element && !['0', 'false', 'off'].includes(value(element) ?? '');

const ROOTS: Record<string, string> = { 3: '∛', 4: '∜' };
const ATOM = /^(?:\d+(?:[.,]\d+)*|\p{L}\p{M}*)$/u;
const WORD = /^[\p{L}\p{M}\p{N}.,]+$/u;

function enclosed(text: string) {
  if (!/^\(.*\)$/s.test(text)) return false;
  let depth = 0;
  for (let index = 0; index < text.length - 1; index++) {
    if (text[index] === '(') depth += 1;
    if (text[index] === ')') depth -= 1;
    if (!depth) return false;
  }
  return true;
}

const grouped = (text: string, simple: RegExp) => (!text || simple.test(text) || enclosed(text) ? text : `(${text})`);
const scripts = (sub: string, sup: string) => `${sub && `_${grouped(sub, WORD)}`}${sup && `^${grouped(sup, ATOM)}`}`;

export function ommlToText(element: Element | undefined): string {
  if (!element) return '';
  const part = (name: string) => ommlToText(child(element, name));
  const property = (group: string, name: string) => value(child(child(element, group), name));
  const entries = (parent: Element, name = 'e') => children(parent).filter((node) => node.localName === name);
  switch (element.localName) {
    case 'r':
      if (children(element).some((node) => node.localName === 'rPr' && enabled(child(node, 'vanish')))) return '';
      return entries(element, 't').map((node) => node.textContent ?? '').join('');
    case 'f': {
      if (property('fPr', 'type') === 'noBar') return `${part('num')}¦${part('den')}`;
      return `${grouped(part('num'), WORD)}/${grouped(part('den'), ATOM)}`;
    }
    case 'rad': {
      const degree = part('deg').trim();
      return `${degree && degree !== '2' ? ROOTS[degree] ?? `${grouped(degree, ATOM)}√` : '√'}${grouped(part('e'), ATOM)}`;
    }
    case 'sSup':
    case 'sSub':
    case 'sSubSup': return grouped(part('e'), element.localName === 'sSub' ? WORD : ATOM) + scripts(part('sub'), part('sup'));
    case 'sPre': return `${scripts(part('sub'), part('sup'))} ${part('e')}`;
    case 'nary': return `${property('naryPr', 'chr') ?? '∫'}${scripts(part('sub'), part('sup'))} ${part('e')}`;
    case 'limLow': return `${part('e')}_${grouped(part('lim'), WORD)}`;
    case 'limUpp': return `${part('e')}^${grouped(part('lim'), ATOM)}`;
    case 'func': return `${part('fName')} ${part('e')}`;
    case 'd': return `${property('dPr', 'begChr') ?? '('}${entries(element).map(ommlToText).join(property('dPr', 'sepChr') ?? '|')}${property('dPr', 'endChr') ?? ')'}`;
    case 'acc':
    case 'bar': {
      const text = part('e');
      const mark = element.localName === 'acc' ? property('accPr', 'chr') ?? '\u0302' : property('barPr', 'pos') === 'top' ? '\u0304' : '\u0332';
      return ATOM.test(text) ? text + mark : text;
    }
    case 'm': return entries(element, 'mr').map((row) => entries(row).map(ommlToText).join(', ')).join('; ');
    case 'eqArr': return entries(element).map((row) => ommlToText(row).replace(/&/g, '')).join('; ');
    case 'del':
    case 'moveFrom': return '';
    default: return /Pr$/.test(element.localName) ? '' : children(element).map(ommlToText).join('');
  }
}
