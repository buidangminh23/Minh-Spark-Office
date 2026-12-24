import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';
import type { FileMeta, FileVersion, ImageContent } from '../src/lib/storage';

const require = createRequire(import.meta.url);
const editorPath = resolve('src/editors/image/ImageEditor.tsx');
const fixture: ImageContent = {
  kind: 'image', imageDataUrl: 'data:image/png;base64,fixture', mimeType: 'image/png',
  width: 200, height: 100, filter: 'grayscale(100%) brightness(150%)',
  rotation: 90, flipX: true, flipY: true, zoom: 150,
  comments: [{ id: 'note', author: 'Author', text: 'Original note', createdAt: 1, resolved: false }],
};

type Node = { type?: unknown; props?: Record<string, any> };

function createEditor(content: ImageContent, versions: FileVersion[] = [], name = 'image.png') {
  let index = 0;
  const values: any[] = [];
  let close: () => Promise<boolean>;
  let saved: ImageContent | undefined;
  let savedMeta: FileMeta | undefined;
  let savedExplicitly = false;
  let snapshot: ImageContent | undefined;
  let saves = 0;
  const listeners = new Map<string, (event?: any) => void>();
  let effects: (() => unknown)[] = [];
  const timers: { run: () => void; delay: number }[] = [];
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
    useEffect(fn: () => unknown) { effects.push(fn); }, useLayoutEffect() {}, useCallback: (fn: any) => fn, useMemo: (fn: any) => fn(),
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const module = { exports: {} as { default: (props: any) => Node } };
  const compiled = transformSync(readFileSync(editorPath, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code;
  runInNewContext(compiled, {
    module, exports: module.exports, Date, console,
    setTimeout: (run: () => void, delay: number) => timers.push({ run, delay }),
    clearTimeout() {},
    window: { addEventListener: (name: string, fn: () => void) => { listeners.set(name, fn); }, removeEventListener() {} },
    document: { addEventListener() {}, removeEventListener() {}, createElement: () => fakeCanvas().canvas, querySelector: () => null },
    Image: class { src = ''; naturalWidth = 200; naturalHeight = 100; decode = async () => {}; },
    require(name: string) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'lucide-react') return new Proxy({}, { get: (_, key) => key });
      if (name.endsWith('/Authentication')) return { useAccount: () => ({ user: { uid: 'test-account' }, login: async () => ({ uid: 'test-account' }) }) };
      if (name.endsWith('/storage')) return { useWorkspace: () => ({ listVersions: async () => versions, deleteVersion: async () => {} }) };
      if (name.endsWith('/ui')) return { useUi: () => ({ toast() {}, showBusy() {} }) };
      if (name.endsWith('/documentCloser')) return { useDocumentCloser: (fn: typeof close) => { close = fn; } };
      if (name.endsWith('/externalRename')) return { useExternalRename: () => {} };
      if (name.endsWith('/accountSnapshots')) return { saveAccountSnapshot: async ({ content: value }: { content: ImageContent }) => { snapshot = value; return { version: { id: 'snapshot', content: value } }; } };
      if (name.endsWith('/imageFormats')) return { formatFileSize: () => '1 KB', formatResolution: () => '', formatAspectRatio: () => '', readImageFile: async () => ({ dataUrl: 'data:image/png;base64,other', mimeType: 'image/png', width: 50, height: 40 }) };
      if (name.endsWith('.css')) return {};
      if (name.endsWith('/SuiteLogo')) return { SuiteLogo: 'SuiteLogo' };
      if (name === './ImagePrintDialog') return { ImagePrintDialog: 'ImagePrintDialog' };
      return require(resolve('src/editors/image', name));
    },
  });
  const opened: unknown[] = [];
  const props = {
    meta: { id: 'image', name, size: 1024 }, content,
    onSave: async (meta: FileMeta, value: ImageContent, explicit = false) => { saved = value; savedMeta = meta; savedExplicitly = explicit; saves += 1; return true; }, onRename() {}, onBack() {}, onOpenFile: (file: unknown) => { opened.push(file); },
  };
  const render = () => { index = 0; effects = []; return module.exports.default(props); };
  const runEffects = () => { timers.length = 0; for (const effect of effects) effect(); return timers.filter((timer) => timer.delay === 800); };
  return { render, runEffects, close: () => close(), saved: () => saved!, savedMeta: () => savedMeta!, savedExplicitly: () => savedExplicitly, snapshot: () => snapshot!, saves: () => saves, opened, listeners };
}

function fakeCanvas() {
  const drawn: string[] = [];
  const context = new Proxy({}, {
    get: (_, key) => key === 'clearRect' ? () => { drawn.length = 0; } : (...args: unknown[]) => { drawn.push(`${String(key)}:${args.filter((arg) => typeof arg === 'number').join(',')}`); },
    set: () => true,
  });
  return {
    drawn,
    canvas: {
      width: 200, height: 100, getContext: () => context,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }),
      toDataURL: (type = 'image/png') => `data:${type};base64,flattened`,
    },
  };
}

function attachMarkup(tree: Node) {
  const fake = fakeCanvas();
  nodes(tree).find((node) => node.type === 'canvas')!.props!.ref.current = fake.canvas;
  return fake.drawn;
}

const onPicture = { closest: () => null };
const onControl = { closest: () => ({}) };
const pointer = (target: object, clientX: number, clientY: number, buttons = 1) => ({ target, clientX, clientY, button: 0, buttons, pointerId: 1 });
const stage = (tree: Node) => nodes(tree).find((node) => node.type === 'main')!.props!;

function chooseTool(editor: ReturnType<typeof createEditor>, name: string) {
  nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.toString().includes('"markup"'))!.props!.onClick();
  button(editor.render(), name).onClick();
}

function draw(editor: ReturnType<typeof createEditor>, over: object = onPicture) {
  stage(editor.render()).onPointerDown(pointer(onPicture, 10, 10));
  stage(editor.render()).onPointerMove(pointer(over, 40, 30));
  stage(editor.render()).onPointerUp(pointer(over, 60, 40, 0));
  return editor.render();
}

function press(editor: ReturnType<typeof createEditor>, key: string, options: object = {}) {
  let prevented = false;
  editor.render();
  editor.runEffects();
  editor.listeners.get('keydown')!({ key, ctrlKey: true, metaKey: false, shiftKey: false, altKey: false, target: { tagName: 'BODY' }, preventDefault: () => { prevented = true; }, ...options });
  return prevented;
}

async function crop(editor: ReturnType<typeof createEditor>, percent = 25) {
  nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.toString().includes('"crop"'))!.props!.onClick();
  const slider = nodes(editor.render()).find((node) => node.type === 'input' && node.props?.type === 'range' && node.props?.max === 45);
  slider!.props!.onChange({ target: { value: String(percent) } });
  await handler(editor.render(), 'handleApplyCrop')();
  return editor.render();
}

const settle = () => new Promise((done) => setImmediate(done));

const handler = (tree: Node, name: string) => {
  const found = nodes(tree).flatMap((node) => Object.values(node.props ?? {})).find((value) => typeof value === 'function' && value.name === name);
  assert.ok(found, `Missing handler ${name}`);
  return found;
};

function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  const node = tree as Node;
  return [node, ...nodes(node.props?.children)];
}

function button(tree: Node, text: string) {
  const found = nodes(tree).find((node) => node.type === 'button' && nodes(node).some((child) => child.props?.children === text));
  assert.ok(found, `Missing button ${text}`);
  return found.props!;
}

test('opening and saving an image retains stored filters and transformations', async () => {
  const editor = createEditor(fixture);
  const tree = editor.render();
  assert.equal(await editor.close(), true);
  assert.equal(editor.saved(), undefined);
  await handler(tree, 'handleSaveNow')();
  assert.equal(editor.saved().filter, fixture.filter);
  assert.equal(editor.saved().rotation, fixture.rotation);
  assert.equal(editor.saved().flipX, fixture.flipX);
  assert.equal(editor.saved().flipY, fixture.flipY);
});

test('image snapshot retains filters, transformations and comments', async () => {
  const editor = createEditor(fixture);
  const tree = editor.render();
  const historyButton = nodes(tree).find((node) => node.type === 'button' && node.props?.onClick?.name === 'handleOpenHistory');
  assert.ok(historyButton);
  await historyButton.props!.onClick();
  const snapshotButton = nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.name === 'handleCreateSnapshot');
  assert.ok(snapshotButton);
  await snapshotButton.props!.onClick();
  assert.equal(editor.snapshot().filter, fixture.filter);
  assert.equal(editor.snapshot().rotation, fixture.rotation);
  assert.equal(editor.snapshot().flipY, fixture.flipY);
  assert.deepEqual(editor.snapshot().comments, fixture.comments);
});

test('restoring an image snapshot replaces filters, transformations and comments', async () => {
  const original = { ...fixture, filter: 'none', rotation: 0, flipX: false, flipY: false, comments: [] };
  const version: FileVersion = { id: 'version', fileId: 'image', timestamp: 1, label: 'Earlier image', content: fixture };
  const editor = createEditor(original, [version]);
  const tree = editor.render();
  const historyButton = nodes(tree).find((node) => node.type === 'button' && node.props?.onClick?.name === 'handleOpenHistory');
  assert.ok(historyButton);
  await historyButton.props!.onClick();
  button(editor.render(), 'Khôi phục').onClick();
  editor.render();
  await editor.close();
  assert.equal(editor.saved().filter, fixture.filter);
  assert.equal(editor.saved().rotation, fixture.rotation);
  assert.equal(editor.saved().flipX, fixture.flipX);
  assert.equal(editor.saved().flipY, fixture.flipY);
  assert.deepEqual(editor.saved().comments, fixture.comments);
});

test('editing a restored brightness control replaces its old value without compounding it', async () => {
  const editor = createEditor(fixture);
  const initial = editor.render();
  const adjustTab = nodes(initial).find((node) => node.type === 'button' && node.props?.onClick?.toString().includes('"adjust"'));
  assert.ok(adjustTab);
  adjustTab.props!.onClick();
  const slider = nodes(editor.render()).find((node) => node.type === 'input' && node.props?.type === 'range' && node.props?.value === 150);
  assert.ok(slider);
  slider.props!.onChange({ target: { value: '175' } });
  editor.render();
  await editor.close();
  assert.equal(editor.saved().filter, 'grayscale(100%) brightness(175%)');
  const reopened = createEditor(editor.saved());
  await handler(reopened.render(), 'handleSaveNow')();
  assert.equal(reopened.saved().filter, editor.saved().filter);
});

test('restoring an old snapshot with no transforms resets current edits', async () => {
  const old: ImageContent = { kind: 'image', imageDataUrl: fixture.imageDataUrl, mimeType: fixture.mimeType, width: 200, height: 100 };
  const version: FileVersion = { id: 'old', fileId: 'image', timestamp: 1, label: 'Old image', content: old };
  const editor = createEditor(fixture, [version]);
  const historyButton = nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.name === 'handleOpenHistory');
  await historyButton!.props!.onClick();
  button(editor.render(), 'Khôi phục').onClick();
  editor.render();
  await editor.close();
  assert.equal(editor.saved().filter, 'none');
  assert.equal(editor.saved().rotation, 0);
  assert.equal(editor.saved().flipX, false);
  assert.equal(editor.saved().flipY, false);
  assert.equal(editor.saved().comments?.length, 0);
});

test('leaving the page keeps an image edit once', async () => {
  const editor = createEditor(fixture);
  nodes(editor.render()).find((node) => node.type === 'input' && node.props?.className === 'image-title-input')!.props!.onChange({ target: { value: 'New name' } });
  for (let visit = 0; visit < 2; visit += 1) {
    editor.listeners.clear();
    editor.render();
    editor.runEffects();
    assert.ok(editor.listeners.has('pagehide'));
    editor.listeners.get('pagehide')!();
    await new Promise((done) => setImmediate(done));
    assert.equal(editor.saves(), 1);
  }
});

test('an edited image saves itself without discarding the strokes that can still be undone', async () => {
  const editor = createEditor(fixture);
  attachMarkup(editor.render());
  assert.equal(editor.runEffects().length, 0);
  chooseTool(editor, 'Bút vẽ');
  draw(editor);
  handler(editor.render(), 'handleClearMarkup')();
  handler(editor.render(), 'handleUndo')();
  editor.render();
  const [timer] = editor.runEffects();
  assert.ok(timer);
  timer.run();
  await settle();
  assert.equal(editor.saved().imageDataUrl, 'data:image/png;base64,flattened');
  assert.ok(nodes(editor.render()).some((node) => node.props?.className === 'save-pill unsaved'));
  assert.equal(editor.runEffects().length, 0);
  handler(editor.render(), 'handleUndo')();
  editor.render();
  await editor.close();
  assert.equal(editor.saved().imageDataUrl, fixture.imageDataUrl);
});

test('pressing a floating control never draws, and a stroke begun on the picture continues over it', async () => {
  const editor = createEditor(fixture);
  const drawn = attachMarkup(editor.render());
  chooseTool(editor, 'Bút vẽ');
  const before = nodes(editor.render()).filter((node) => node.props?.title === 'Hoàn tác (Ctrl+Z)')[0].props!;
  assert.equal(before.disabled, true);
  stage(editor.render()).onPointerDown(pointer(onControl, 10, 10));
  stage(editor.render()).onPointerUp(pointer(onControl, 10, 10, 0));
  assert.deepEqual(drawn, []);
  editor.render();
  await editor.close();
  assert.equal(editor.saves(), 0);
  draw(editor, onControl);
  assert.equal(drawn.filter((entry) => entry.startsWith('lineTo')).length, 1);
  await editor.close();
  assert.equal(editor.saved().imageDataUrl, 'data:image/png;base64,flattened');
});

test('crop, drawing, rotation, flips and filters undo and redo in the order they were made', async () => {
  const plain: ImageContent = { kind: 'image', imageDataUrl: fixture.imageDataUrl, mimeType: 'image/png', width: 200, height: 100 };
  const editor = createEditor(plain);
  attachMarkup(editor.render());
  const look = async () => {
    editor.render();
    await handler(editor.render(), 'handleSaveNow')();
    const { imageDataUrl, width, height, rotation, flipX, flipY, filter } = editor.saved();
    return JSON.stringify([imageDataUrl, width, height, rotation, flipX, flipY, filter]);
  };
  const looks = [await look()];
  chooseTool(editor, 'Bút vẽ');
  draw(editor);
  looks.push(await look());
  await crop(editor);
  looks.push(await look());
  assert.equal(editor.saved().height, 75);
  nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.toString().includes('"view"'))!.props!.onClick();
  button(editor.render(), 'Xoay phải').onClick();
  looks.push(await look());
  button(editor.render(), 'Lật ngang').onClick();
  looks.push(await look());
  nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.toString().includes('"adjust"'))!.props!.onClick();
  button(editor.render(), 'Trắng đen').onClick();
  looks.push(await look());
  assert.equal(new Set(looks).size, looks.length);
  for (let step = looks.length - 2; step >= 0; step -= 1) {
    assert.equal(press(editor, 'z'), true);
    assert.equal(await look(), looks[step], `undo to ${step}`);
  }
  for (let step = 1; step < looks.length; step += 1) {
    assert.equal(step % 2 ? press(editor, 'y') : press(editor, 'Z', { shiftKey: true }), true);
    assert.equal(await look(), looks[step], `redo to ${step}`);
  }
});

test('dragging one slider is a single undo step', () => {
  const editor = createEditor({ ...fixture, filter: 'none' });
  nodes(editor.render()).find((node) => node.type === 'button' && node.props?.onClick?.toString().includes('"adjust"'))!.props!.onClick();
  const slider = () => nodes(editor.render()).find((node) => node.type === 'input' && node.props?.type === 'range' && node.props?.max === 200)!.props!;
  for (const value of ['120', '140', '160']) slider().onChange({ target: { value } });
  assert.equal(slider().value, 160);
  handler(editor.render(), 'handleUndo')();
  assert.equal(slider().value, 100);
});

test('undo shortcuts leave typing alone and Ctrl+S saves the picture instead of the web page', async () => {
  const editor = createEditor(fixture);
  handler(editor.render(), 'handleSaveNow');
  assert.equal(press(editor, 'z', { target: { tagName: 'INPUT', type: 'text' } }), false);
  assert.equal(press(editor, 's'), true);
  await settle();
  assert.equal(editor.saves(), 1);
  assert.equal(editor.savedExplicitly(), true);
});

test('a cropped picture keeps its type, and its name and size describe what was stored', async () => {
  const cases = [
    { name: 'photo.jpg', mime: 'image/jpeg', storedMime: 'image/jpeg', storedName: 'photo.jpg' },
    { name: 'photo.webp', mime: 'image/webp', storedMime: 'image/webp', storedName: 'photo.webp' },
    { name: 'photo.gif', mime: 'image/gif', storedMime: 'image/png', storedName: 'photo.png' },
    { name: 'photo.heic', mime: 'image/png', storedMime: 'image/png', storedName: 'photo.png' },
  ];
  for (const { name, mime, storedMime, storedName } of cases) {
    const original = `data:${mime};base64,original`;
    const editor = createEditor({ ...fixture, imageDataUrl: original, mimeType: mime }, [], name);
    attachMarkup(editor.render());
    await crop(editor);
    await handler(editor.render(), 'handleSaveNow')();
    assert.equal(editor.saved().imageDataUrl, `data:${storedMime};base64,flattened`);
    assert.equal(editor.saved().mimeType, storedMime);
    assert.equal(editor.savedMeta().name, storedName);
    assert.equal(editor.savedMeta().size, 6);
    const badge = nodes(editor.render()).find((node) => node.props?.className === 'image-info-badge')!;
    assert.equal(badge.props!.children, storedName.split('.')[1].toUpperCase());
    if (mime !== 'image/gif') continue;
    handler(editor.render(), 'handleUndo')();
    const title = nodes(editor.render()).find((node) => node.props?.className === 'image-title-input')!;
    assert.equal(title.props!.value, 'photo.gif');
  }
});

test('opening another image leaves the current document alone', async () => {
  const editor = createEditor(fixture);
  attachMarkup(editor.render());
  const file = { name: 'other.png' };
  await handler(editor.render(), 'handleUploadAnother')({ target: { files: [file], value: '' } });
  assert.deepEqual(editor.opened, [file]);
  editor.render();
  assert.equal(editor.runEffects().length, 0);
});

test('opening an image in an empty document fills that document without old rotation, flips and filters', async () => {
  const editor = createEditor({ ...fixture, imageDataUrl: '' });
  await handler(editor.render(), 'handleUploadAnother')({ target: { files: [{ name: 'other.png' }], value: '' } });
  assert.deepEqual(editor.opened, []);
  editor.render();
  await editor.close();
  const saved = editor.saved();
  assert.equal(saved.imageDataUrl, 'data:image/png;base64,other');
  assert.deepEqual([saved.rotation, saved.flipX, saved.flipY, saved.filter], [0, false, false, 'none']);
});
