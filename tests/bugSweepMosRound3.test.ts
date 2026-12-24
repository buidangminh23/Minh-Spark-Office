import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mathShortcuts } from '../src/editors/doc/mathliveLoader.ts';
import { closeTopPopover, trackPopover } from '../src/lib/popoverEscape.ts';
import { equationText } from '../src/lib/mos/equationText.ts';
import { ALL_MOS_PROJECTS } from '../src/lib/mos/grader.ts';
import { taskRibbonPathEn } from '../src/lib/mos/englishContent.ts';
import { solutionForTask } from '../src/lib/mos/solutions.ts';
import { WORD_SCENARIO_SEEDS } from '../src/lib/mos/wordExamBank.ts';
import { hasEquation } from '../src/lib/mos/wordHelpers.ts';
import type { DocContent } from '../src/lib/types.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');

const withEquation = (latex: string) => ({ json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'equation', attrs: { latex } }] }] } }) as unknown as DocContent;

const VISUAL_EDITOR_OUTPUT: Record<string, string> = {
  'E = P \\cdot t \\cdot \\eta': 'E=P\\cdot t\\cdot\\eta',
  'BMI = \\frac{m}{h^2}': 'BMI=\\frac{m}{h^{2}}',
  'Q = m \\cdot c \\cdot \\Delta T': 'Q=mc\\Delta T',
  'R = P \\times I': 'R=P\\cdot I',
  '\\mu = \\frac{1}{n}\\sum x_i': '\\mu=\\frac1n\\sum_{{}}^{{}}x_{i}',
  'q = k \\cdot v': 'q=kv',
  'C = A \\times R': 'C=A\\times R',
  'Y = \\frac{M_{clean}}{M_{raw}}': 'Y=\\frac{M_{clean}}{\\left(M_{raw}\\right)}',
  'A = \\frac{MTBF}{MTBF + MTTR}': 'A=\\frac{MTBF}{MTBF+MTTR}',
  'KPI = 0.6 \\cdot Q + 0.4 \\cdot P': 'KPI=0,6Q+0,4P',
  'P = \\sqrt{3} \\cdot U \\cdot I \\cdot \\cos\\varphi': 'P=\\sqrt3\\cdot U\\cdot I\\cdot\\cos\\phi',
  'RSD = \\frac{s}{\\bar{x}} \\times 100\\%': 'RSD=\\frac{s}{\\bar x}\\times100\\%',
};

test('every graded equation accepts what the visual editor stores', () => {
  assert.deepEqual(new Set(WORD_SCENARIO_SEEDS.map((seed) => seed.equationLatex)), new Set(Object.keys(VISUAL_EDITOR_OUTPUT)));
  for (const [expected, typed] of Object.entries(VISUAL_EDITOR_OUTPUT)) assert.equal(hasEquation(withEquation(typed), expected), true, typed);
});

test('a different equation is still rejected', () => {
  const wrong: [string, string][] = [
    ['P=\\sqrt2\\cdot U\\cdot I\\cdot\\cos\\phi', 'P = \\sqrt{3} \\cdot U \\cdot I \\cdot \\cos\\varphi'],
    ['P=\\sqrt{3UI}\\cos\\phi', 'P = \\sqrt{3} \\cdot U \\cdot I \\cdot \\cos\\varphi'],
    ['P=\\sqrt3UI\\sin\\phi', 'P = \\sqrt{3} \\cdot U \\cdot I \\cdot \\cos\\varphi'],
    ['BMI=\\frac{h^2}{m}', 'BMI = \\frac{m}{h^2}'],
    ['BMI=\\frac{m}{h_2}', 'BMI = \\frac{m}{h^2}'],
    ['A=\\frac{MTBF}{MTBF}+MTTR', 'A = \\frac{MTBF}{MTBF + MTTR}'],
    ['KPI=0.6Q-0.4P', 'KPI = 0.6 \\cdot Q + 0.4 \\cdot P'],
    ['q=k+v', 'q = k \\cdot v'],
  ];
  for (const [typed, expected] of wrong) assert.equal(hasEquation(withEquation(typed), expected), false, typed);
  assert.notEqual(equationText('2\\cdot3'), equationText('23'));
  assert.notEqual(equationText('h^{12}'), equationText('h^12'));
  assert.equal(equationText('$ $'), '');
  assert.doesNotThrow(() => ['{', '}', '\\frac{', 'x^', '\\sqrt[3', '\\'].forEach(equationText));
});

test('typing MTTR in the visual editor does not become a symbol', () => {
  const kept = mathShortcuts({ TT: '\\top', RR: '\\mathbb{R}', sqrt: '\\sqrt{#?}', eta: { after: 'nothing', value: '\\eta' } });
  assert.equal('TT' in kept, false);
  assert.equal(kept.sqrt, '\\sqrt{#?}');
  assert.deepEqual(kept.eta, { after: 'nothing', value: '\\eta' });
  assert.equal(typeof kept.RR === 'object' && !kept.RR.after?.split('+').includes('letter'), true);
});

test('exam ribbons define every Office chrome colour themselves', () => {
  const exam = read('src/components/mos/mos.css');
  const block = exam.match(/:root \.mos-runner\[data-mos-version\]\[data-mos-app\] :is\(\.editor-shell, \.ppt-editor\) \{([^}]*)\}/)?.[1] ?? '';
  const used = new Set([...read('src/components/officeChrome.css').matchAll(/var\((--oc-[a-z-]+)/g)].map((match) => match[1]));
  assert.ok(used.size > 30);
  assert.deepEqual([...used].filter((name) => !block.includes(`${name}:`)), []);
});

test('the closed answer drawer is inert and the stage cannot scroll', () => {
  assert.match(read('src/components/mos/MosExamRunner.tsx'), /inert=\{!solutionDrawerOpen\}/);
  const stage = read('src/components/mos/mos.css').match(/\n\.mos-runner-stage \{([^}]*)\}/)?.[1] ?? '';
  assert.match(stage, /overflow: clip;/);
});

test('the exam console bar wraps instead of overlapping', () => {
  const bar = read('src/components/mos/mos.css').match(/\n\.mos-compass-bar \{([^}]*)\}/)?.[1] ?? '';
  assert.match(bar, /flex-wrap: wrap;/);
  assert.doesNotMatch(bar, /grid-template-columns/);
});

test('the AutoSum hint only sends the learner to cells AutoSum can total', () => {
  const task = ALL_MOS_PROJECTS.flatMap((project) => project.tasks).find((item) => item.id === 'e1-t4');
  assert.ok(task);
  const steps = task.ribbonPath.split(' · ');
  assert.deepEqual(steps.filter((step) => step.includes('AutoSum')), ['Ô F9 → AutoSum']);
  assert.match(task.hint, /F11 nhập =AVERAGE\(F3:F8\)/);
  assert.match(taskRibbonPathEn(task, 'excel'), /^Cell F9 → AutoSum · Cell F11: =AVERAGE/);
  assert.match(solutionForTask(task).shortcut ?? '', /F9/);
});

test('Escape closes only the top popover and returns focus to what opened it', () => {
  const listeners = new Set<unknown>();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { addEventListener: (_: string, fn: unknown) => listeners.add(fn), removeEventListener: (_: string, fn: unknown) => listeners.delete(fn) } });
  try {
    const log: string[] = [];
    const opener = (name: string) => ({ isConnected: true, ownerDocument: {}, focus: () => log.push(`focus ${name}`) }) as unknown as Element;
    const stopLower = trackPopover({ close: () => log.push('close lower'), opener: opener('lower') });
    const stopUpper = trackPopover({ close: () => log.push('close upper'), opener: opener('upper') });
    const press = (key: string, target: unknown = null) => closeTopPopover({ key, isComposing: false, target: target as EventTarget, preventDefault: () => log.push('prevented'), stopPropagation: () => {} });
    assert.equal(press('a'), false);
    assert.equal(press('Escape', { closest: () => ({}) }), false);
    assert.equal(press('Escape'), true);
    assert.deepEqual(log, ['prevented', 'close upper', 'focus upper']);
    stopUpper();
    press('Escape');
    assert.deepEqual(log.slice(-2), ['close lower', 'focus lower']);
    stopLower();
    assert.equal(press('Escape'), false);
    assert.equal(listeners.size, 0);
  } finally {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('ribbon popovers in Sheets, Docs and Slides all close on Escape', () => {
  for (const path of ['src/editors/sheet/SheetEditor.tsx', 'src/editors/sheet/useSheetParity.tsx', 'src/editors/doc/ui/RibbonParts.tsx', 'src/editors/slide/ribbonParts.tsx', 'src/editors/slide/SlideRibbon.tsx', 'src/editors/slide/SlideThumbnails.tsx', 'src/editors/slide/SlideAnimationPane.tsx', 'src/editors/slide/SlideShapeGallery.tsx', 'src/components/FeatureMenu.tsx', 'src/components/ComboBox.tsx']) {
    assert.match(read(path), /usePopoverEscape\(/, path);
  }
});
