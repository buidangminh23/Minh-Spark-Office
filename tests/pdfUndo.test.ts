import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import type { PdfContent } from '../src/lib/storage';

const require = createRequire(import.meta.url);
type Node = { type?: any; props?: Record<string, any> };

const PREFIX = 'data:application/pdf;base64,';
const encode = (pages: string[]) => PREFIX + Buffer.from(JSON.stringify(pages)).toString('base64');
const decode = (url: string): string[] => JSON.parse(Buffer.from(url.slice(PREFIX.length), 'base64').toString());
const bytesOf = (pages: string[]) => new Uint8Array(Buffer.from(JSON.stringify(pages)));
const pagesOf = (bytes: Uint8Array): string[] => JSON.parse(Buffer.from(bytes).toString());

function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  const node = tree as Node;
  return [node, ...nodes(node.props?.children)];
}

function load(path: string, modules: (name: string) => unknown, globals: object = {}) {
  const module = { exports: {} as Record<string, any> };
  runInNewContext(transformSync(readFileSync(resolve(path), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic', supported: { 'dynamic-import': false } }).code, {
    module, exports: module.exports, console, Date, Promise, Uint8Array, clearTimeout() {}, setTimeout: () => 0, ...globals,
    require: (name: string) => modules(name),
  });
  return module.exports;
}

const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
const runtime = { jsx, jsxs: jsx, Fragment: 'Fragment' };
const icons = new Proxy({}, { get: (_, key) => key });

const tools = {
  insertBlankPage: async (bytes: Uint8Array, after: number) => {
    const pages = pagesOf(bytes);
    pages.splice(after + 1, 0, 'blank');
    return { bytes: bytesOf(pages), pageNumber: after + 2, pageCount: pages.length };
  },
  deletePages: async (bytes: Uint8Array, indexes: number[]) => {
    const pages = pagesOf(bytes).filter((_, index) => !indexes.includes(index));
    return { bytes: bytesOf(pages), removed: indexes.length, pageCount: pages.length };
  },
  parsePageRanges: (text: string) => [{ label: text, pages: [Number(text) - 1] }],
  isPdfToolError: () => false,
};

function createEditor(pages: string[]) {
  let index = 0;
  const values: any[] = [];
  let effects: (() => unknown)[] = [];
  let content: PdfContent = { kind: 'pdf', pdfDataUrl: encode(pages), pageCount: pages.length, comments: [] } as unknown as PdfContent;
  const listeners = new Map<string, (event: any) => void>();
  const hooks = {
    useState(initial: any) {
      const slot = index++;
      if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial;
      return [values[slot], (next: any) => { values[slot] = typeof next === 'function' ? next(values[slot]) : next; }];
    },
    useRef(initial: any) {
      const slot = index++;
      if (!(slot in values)) values[slot] = { current: initial };
      return values[slot];
    },
    useEffect(fn: () => unknown) { effects.push(fn); }, useCallback: (fn: any) => fn, useMemo: (fn: any) => fn(), useId: () => 'id',
  };
  const documents = new Map<string, object>();
  const usePdfDocument = (url: string) => {
    if (!documents.has(url)) documents.set(url, { status: 'ready', doc: { numPages: decode(url).length }, sizes: decode(url).map(() => ({ width: 100, height: 100 })) });
    return documents.get(url);
  };
  const editor = load('src/editors/pdf/PdfEditor.tsx', (name) => {
    if (name === 'react') return hooks;
    if (name === 'react/jsx-runtime') return runtime;
    if (name === 'lucide-react') return icons;
    if (name.endsWith('.css')) return {};
    if (name.endsWith('/Authentication')) return { useAccount: () => ({ user: { uid: 'account' }, login: async () => null }) };
    if (name.endsWith('/storage')) return { useWorkspace: () => ({ listVersions: async () => [], deleteVersion: async () => {} }) };
    if (name.endsWith('/ui')) return { useUi: () => ({ toast() {}, showBusy() {}, confirm: async () => true }) };
    if (name.endsWith('/documentCloser')) return { useDocumentCloser() {} };
    if (name.endsWith('/externalRename')) return { useExternalRename() {} };
    if (name.endsWith('/currentAuthor')) return { currentAuthorName: () => 'Author' };
    if (name.endsWith('/appSettings')) return { getSettings: () => ({ autoSave: false }) };
    if (/\/(editTracker|editHistory|undoShortcut)$/.test(name)) return require(resolve('src/lib', name.split('/').pop()!));
    if (name === './pdfTools') return tools;
    if (name === './pdfBytes') return { pdfDataUrlToBytes: (url: string) => bytesOf(decode(url)), pdfBytesToDataUrl: async (bytes: Uint8Array) => encode(pagesOf(bytes)), pdfBaseName: () => 'file' };
    if (name === './usePdfDocument') return { usePdfDocument, usePdfPageText: () => '', usePageCanvas: () => ({}) };
    if (name === './usePageNavigation') return { usePageNavigation: ({ setCurrentPage }: any) => ({ register() {}, goToPage: setCurrentPage, restorePage: setCurrentPage }) };
    if (name === './PdfDialog') return { PdfDialog: 'PdfDialog', PdfPlayLayer: 'PdfPlayLayer' };
    if (name === './PdfPageScroller') return { PdfPageScroller: 'PdfPageScroller', PdfThumb: 'PdfThumb', typicalWidth: () => 100 };
    if (name.endsWith('/pdfOcrDocument')) return { readEditablePdfPages: async () => [] };
    if (name.endsWith('/teamShare')) return { isShareableFileId: () => false };
    return new Proxy({}, { get: (_, key) => key === '__esModule' ? true : key });
  }, { window: { addEventListener: (name: string, fn: () => void) => { listeners.set(name, fn); }, removeEventListener() {} }, document: { addEventListener() {}, removeEventListener() {} } });
  const props = {
    meta: { id: 'pdf', name: 'file.pdf', size: 1 }, content,
    onSave: async (_meta: unknown, value: PdfContent) => { content = value; return true; }, onBack() {}, onRename() {}, onOpenFile() {},
  };
  const render = (): Node => { index = 0; effects = []; return editor.default(props); };
  const settle = async () => {
    for (let round = 0; round < 6; round += 1) {
      render();
      for (const effect of effects) effect();
      await new Promise((done) => setImmediate(done));
    }
    return render();
  };
  const find = (test: (node: Node) => boolean) => {
    const found = nodes(render()).find(test);
    assert.ok(found);
    return found.props!;
  };
  return {
    settle,
    tab: (name: string) => find((node) => node.type === 'button' && String(node.props?.onClick).includes(`"${name}"`)).onClick(),
    click: async (title: string) => { find((node) => node.type === 'button' && String(node.props?.title).startsWith(title)).onClick(); await settle(); },
    find,
    page: () => String(find((node) => node.type === 'span' && Array.isArray(node.props?.children) && node.props.children[1] === ' / ').children.join('')),
    press: async (key: string, options: object = {}) => {
      await settle();
      let prevented = false;
      listeners.get('keydown')!({ key, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, target: { tagName: 'BODY' }, preventDefault: () => { prevented = true; }, ...options });
      await settle();
      return prevented;
    },
    saved: async () => {
      await find((node) => node.type === 'button' && node.props?.title === 'Lưu chính thức').onClick();
      return { pages: decode(content.pdfDataUrl!), pageCount: content.pageCount, comments: Array.from(content.comments ?? [], (comment) => comment.text) };
    },
  };
}

test('page operations and notes undo and redo in the order they were made, with the page count and current page', async () => {
  const editor = createEditor(['a', 'b', 'c']);
  await editor.settle();
  assert.equal(editor.find((node) => node.props?.title === 'Hoàn tác (Ctrl+Z)').disabled, true);
  await editor.click('Trang sau');
  await editor.click('Trang sau');
  assert.equal(editor.page(), '3 / 3');
  editor.tab('tools');
  await editor.click('Xoá các trang');
  editor.find((node) => node.type === 'button' && node.props?.children === 'Xoá trang').onClick();
  await editor.settle();
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b'], pageCount: 2, comments: [] });
  assert.equal(editor.page(), '2 / 2');

  await editor.click('Bình luận');
  editor.find((node) => node.type === 'textarea').onChange({ target: { value: 'Note' } });
  editor.find((node) => node.type === 'button' && node.props?.children === 'Thêm ghi chú').onClick();
  await editor.click('Chèn một trang trống');
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b', 'blank'], pageCount: 3, comments: ['Note'] });

  assert.equal(await editor.press('z', { target: { tagName: 'TEXTAREA' } }), false);
  assert.equal(await editor.press('z'), true);
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b'], pageCount: 2, comments: ['Note'] });
  await editor.press('z');
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b'], pageCount: 2, comments: [] });
  await editor.press('z');
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b', 'c'], pageCount: 3, comments: [] });
  assert.equal(editor.page(), '3 / 3');

  await editor.press('y');
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b'], pageCount: 2, comments: [] });
  await editor.press('Z', { shiftKey: true });
  await editor.press('y');
  assert.deepEqual(await editor.saved(), { pages: ['a', 'b', 'blank'], pageCount: 3, comments: ['Note'] });
  assert.equal(editor.find((node) => node.props?.title === 'Làm lại (Ctrl+Y)').disabled, true);
});

test('every PDF dialog goes through the shared frame, which closes on Escape and never sets its own width limit', () => {
  const source = readFileSync(resolve('src/editors/pdf/PdfEditor.tsx'), 'utf8');
  assert.doesNotMatch(source, /className="dialog(-backdrop)?[ "]/);
  assert.equal(source.match(/<PdfDialog /g)?.length, 13);
  let closed = 0;
  const keys = { ref: { current: null }, tabIndex: -1, onKeyDown: () => { closed += 1; } };
  let onClose: unknown;
  const { PdfDialog } = load('src/editors/pdf/PdfDialog.tsx', (name) => {
    if (name === 'react') return { useId: () => 'title' };
    if (name === 'react/jsx-runtime') return runtime;
    if (name === 'lucide-react') return icons;
    return { useDialogKeys: (close: unknown) => { onClose = close; return keys; } };
  });
  const close = () => undefined;
  const dialog = nodes(PdfDialog({ title: 'Title', width: 640, onClose: close, children: null })).find((node) => node.props?.role === 'dialog')!;
  assert.equal(onClose, close);
  assert.equal(dialog.props!['aria-modal'], 'true');
  assert.equal(dialog.props!['aria-labelledby'], 'title');
  assert.equal('maxWidth' in dialog.props!.style, false);
  dialog.props!.onKeyDown();
  assert.equal(closed, 1);
});

test('reloading the document after an operation keeps the reader on the same page', () => {
  let effects: (() => unknown)[] = [];
  const refs: { current: unknown }[] = [];
  let slot = 0;
  const { usePageNavigation: createNavigation } = load('src/editors/pdf/usePageNavigation.ts', () => ({
    useCallback: (fn: unknown) => fn,
    useEffect: (fn: () => unknown) => { effects.push(fn); },
    useLayoutEffect: (fn: () => unknown) => { effects.push(fn); },
    useRef: (initial: unknown) => (refs[slot++] ??= { current: initial }),
  }), { requestAnimationFrame: (fn: () => void) => { fn(); return 0; }, cancelAnimationFrame() {} });
  let scroll = () => {};
  const root = { scrollTop: 0, clientHeight: 100, getBoundingClientRect: () => ({ top: 0 }), addEventListener: (_: string, fn: () => void) => { scroll = fn; }, removeEventListener() {} };
  const visited: number[] = [];
  const render = (pageCount: number) => {
    slot = 0;
    effects = [];
    const nav = createNavigation({ root, enabled: true, pageCount, currentPage: 1, setCurrentPage: (page: number) => visited.push(page), layoutKey: 'ready' });
    return { nav, run: () => effects.forEach((effect) => effect()) };
  };
  const page = (number: number) => ({ offsetHeight: 100, getBoundingClientRect: () => ({ top: (number - 1) * 100 - root.scrollTop, height: 100 }) });
  const { nav, run } = render(5);
  for (let number = 1; number <= 5; number += 1) nav.register(number, page(number));
  run();
  nav.goToPage(5);
  for (let number = 1; number <= 5; number += 1) nav.register(number, null);
  root.scrollTop = 0;
  scroll();
  assert.deepEqual(visited, [5]);
  for (let number = 1; number <= 4; number += 1) nav.register(number, page(number));
  render(4).run();
  assert.equal(root.scrollTop, 284);
});
