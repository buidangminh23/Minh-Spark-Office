export interface MathfieldLike extends HTMLElement {
  value: string;
  executeCommand: (command: unknown) => boolean;
  mathVirtualKeyboardPolicy: string;
  smartFence: boolean;
  inlineShortcuts: MathShortcuts;
}

type MathShortcuts = Record<string, string | { after?: string; value: string }>;

type MathfieldConstructor = new () => MathfieldLike;

const REMOVED_SHORTCUTS = new Set(['TT', 'of', 'th', 'sh', 'ch']);
const STANDALONE_SHORTCUTS = new Set(['AA', 'EE', 'NN', 'ZZ', 'QQ', 'RR', 'CC', 'and', 'or', 'not', 'sub', 'sup', 'del']);
const NOT_AFTER_LETTER = 'nothing+digit+function+frac+surd+binop+relop+punct+array+openfence+closefence+space+text';

export function mathShortcuts(defaults: Readonly<MathShortcuts>): MathShortcuts {
  return Object.fromEntries(Object.entries(defaults)
    .filter(([typed]) => !REMOVED_SHORTCUTS.has(typed))
    .map(([typed, shortcut]) => [typed, typeof shortcut === 'string' && STANDALONE_SHORTCUTS.has(typed) ? { after: NOT_AFTER_LETTER, value: shortcut } : shortcut]));
}

let loading: Promise<MathfieldConstructor> | null = null;

export function loadMathfield(): Promise<MathfieldConstructor> {
  loading ??= (async () => {
    const mod = await import('mathlive');
    await import('mathlive/fonts.css');
    mod.MathfieldElement.fontsDirectory = null;
    mod.MathfieldElement.soundsDirectory = null;
    return mod.MathfieldElement as unknown as MathfieldConstructor;
  })().catch((err) => {
    loading = null;
    throw err;
  });
  return loading;
}

export async function createMathfield(latex: string): Promise<MathfieldLike> {
  const Field = await loadMathfield();
  const field = new Field();
  field.smartFence = true;
  field.addEventListener('mount', () => {
    field.inlineShortcuts = mathShortcuts(field.inlineShortcuts);
  }, { once: true });
  field.value = latex;
  return field;
}
