import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';

const require = createRequire(import.meta.url);
type Node = { type?: unknown; props?: Record<string, any> };

function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  const node = tree as Node;
  return [node, ...Object.values(node.props ?? {}).flatMap(nodes)];
}

const blank: any = new Proxy(function blank() {}, {
  get: (_, key) => key === Symbol.toPrimitive ? () => '' : key === Symbol.iterator ? function* () {} : key === 'then' ? undefined : blank,
  apply: () => blank,
});

function createEditor(path: string, content: object, options: { startUnsaved?: boolean; autoSave?: boolean; pages?: number } = {}) {
  let index = 0;
  let closer!: (close: boolean) => Promise<boolean>;
  const values: any[] = [];
  let effects: Array<() => unknown> = [];
  const state = { saved: 0, navigations: 0 };
  const listeners = new Map<string, () => void>();
  const settings = { autoSave: options.autoSave ?? false };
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
    useEffect(fn: () => unknown) { effects.push(fn); }, useLayoutEffect() {},
    useCallback: (fn: any) => fn, useMemo: (fn: any) => fn(), memo: (component: unknown) => component, forwardRef: (component: unknown) => component,
    createContext: () => ({ Provider: 'Provider' }), useContext: () => blank, useSyncExternalStore: () => blank, lazy: () => 'Lazy', Fragment: 'Fragment', Suspense: 'Suspense',
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const editor = { getJSON: () => ({ type: 'doc' }), getText: () => '', state: blank, view: blank, commands: blank, chain: blank, isActive: () => false, getAttributes: () => ({}), on() {}, off() {}, can: blank, storage: blank, extensionManager: blank };
  const pdf = options.pages ? { status: 'ready', doc: { numPages: options.pages }, sizes: [] } : { status: 'idle' };
  const module = { exports: {} as { default: (props: any) => Node } };
  runInNewContext(transformSync(readFileSync(resolve(path), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code, {
    module, exports: module.exports, console, Date, setTimeout: () => 0, clearTimeout() {}, localStorage: { getItem: () => null },
    window: new Proxy({}, { get: (_, key) => key === 'addEventListener' ? (name: string, fn: () => void) => listeners.set(name, fn) : blank }), document: blank, navigator: blank,
    require(name: string) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx, Fragment: 'Fragment' };
      if (name.endsWith('/editTracker')) return require(resolve('src/lib/editTracker'));
      if (name.endsWith('/appSettings')) return { getSettings: () => settings, useSetting: (key: string) => key === 'autoSave' ? settings.autoSave : false };
      if (name.endsWith('/documentCloser')) return { useDocumentCloser: (fn: typeof closer) => { closer = fn; } };
      if (name.endsWith('/Authentication')) return { useAccount: () => ({ user: { uid: 'account' }, login: async () => null }) };
      if (name.endsWith('/ui')) return { useUi: () => ({ toast() {} }) };
      if (name === '@tiptap/react') return { useEditor: () => editor, useEditorState: () => ({}), EditorContent: 'EditorContent' };
      return Object.create(new Proxy({}, { get: (target, key) => key === '__esModule' ? true : key === 'usePdfDocument' ? () => pdf : blank }));
    },
  });
  const props = {
    meta: { id: 'file', name: 'file', size: 1 }, content, startUnsaved: options.startUnsaved,
    onSave: async () => { state.saved += 1; return true; }, onBack: () => { state.navigations += 1; }, onRename() {}, onNewDocument() {}, onOpenFile() {}, onOpenSaved() {},
  };
  const render = () => { index = 0; effects = []; return module.exports.default(props); };
  render();
  return { state, render, close: (close: boolean) => closer(close), effects: () => effects, listeners };
}

const editors = [
  { path: 'src/editors/doc/DocEditor.tsx', content: { kind: 'doc', json: { type: 'doc' }, page: {}, comments: [] } },
  { path: 'src/editors/pdf/PdfEditor.tsx', content: { kind: 'pdf', pdfDataUrl: 'data:application/pdf;base64,AA', comments: [] } },
];

for (const { path, content } of editors) {
  const rename = (tree: Node) => {
    const input = nodes(tree).find((node) => node.type === 'input' && node.props?.className === 'editor-title-input');
    assert.ok(input);
    input.props!.onChange({ target: { value: 'New name' } });
  };

  test(`${path}: closing an untouched document writes nothing and an edit is saved once`, async () => {
    for (const autoSave of [false, true]) {
      const editor = createEditor(path, content, { autoSave });
      assert.equal(await editor.close(true), true);
      assert.deepEqual(editor.state, { saved: 0, navigations: 1 });
      rename(editor.render());
      const edited = editor.render();
      assert.ok(edited);
      assert.equal(await editor.close(false), true);
      assert.equal(editor.state.saved, 1);
      assert.equal(await editor.close(false), true);
      assert.equal(editor.state.saved, 1);
    }
  });

  test(`${path}: leaving the page keeps an edit once and writes nothing more until the next edit`, async () => {
    const editor = createEditor(path, content);
    const leave = async () => {
      editor.listeners.clear();
      editor.render();
      editor.effects().find((effect) => effect.toString().includes('beforeunload') === true)!();
      editor.listeners.get('pagehide')?.();
      await new Promise((done) => setImmediate(done));
    };
    rename(editor.render());
    await leave();
    assert.equal(editor.state.saved, 1);
    await leave();
    assert.ok(editor.listeners.has('pagehide'));
    assert.equal(editor.state.saved, 1);
    rename(editor.render());
    await leave();
    assert.equal(editor.state.saved, 2);
  });

  test(`${path}: changes kept only as a draft are shown as not saved`, async () => {
    const editor = createEditor(path, content);
    const shown = () => nodes(editor.render()).some((node) => node.props?.className === 'save-pill unsaved');
    assert.equal(shown(), false);
    rename(editor.render());
    editor.render();
    await editor.close(false);
    assert.equal(shown(), true);
  });

  test(`${path}: a restored draft is shown as not saved and reaches the file when auto save is on`, async () => {
    const kept = createEditor(path, content, { startUnsaved: true });
    assert.ok(nodes(kept.render()).some((node) => node.props?.className === 'save-pill unsaved'));
    await kept.close(true);
    assert.equal(kept.state.saved, 0);
    const automatic = createEditor(path, content, { startUnsaved: true, autoSave: true });
    await automatic.close(true);
    assert.equal(automatic.state.saved, 1);
  });
}

test('counting the pages of an opened PDF is not an edit', async () => {
  const editor = createEditor(editors[1].path, editors[1].content, { pages: 7 });
  editor.render();
  const count = editor.effects().find((effect) => effect.toString().includes('numPages'));
  assert.ok(count);
  count();
  editor.render();
  await editor.close(true);
  assert.equal(editor.state.saved, 0);
});
