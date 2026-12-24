import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { deflateSync } from 'node:zlib';
import { transformSync } from 'esbuild';
import * as lib from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import * as cropMath from '../src/editors/image/cropMath';
import { buildMediaTextResult, readPdfLines } from '../src/lib/mediaConversion';
import { decodeImageFrames } from '../src/lib/mediaConversionFrames';
import * as media from '../src/lib/mediaConversionImage';
import { dibAsBitmap } from '../src/lib/mediaConversionRaster';
import { flattenBackground, rotateGray, uprightAngle, type GrayImage } from '../src/lib/ocr/pagePrep';
import { boxesFromProbability } from '../src/lib/ocr/textBoxes';

const require = createRequire(import.meta.url);
const utf16 = (text: string) => `FEFF${[...text].map((character) => character.charCodeAt(0).toString(16).padStart(4, '0')).join('')}`;
const show = (text: string, x: number, y = 200) => `BT /F1 12 Tf ${x} ${y} Td (${text}) Tj ET`;
const span = (painted: string, actual: string, extra = '') => `/Span <</ActualText<${utf16(actual)}>${extra}>> BDC ${painted} EMC`;

async function readContent(content: string) {
  const pdf = await lib.PDFDocument.create();
  const page = pdf.addPage([400, 300]);
  const font = await pdf.embedFont('Helvetica');
  page.node.setFontDictionary(lib.PDFName.of('F1'), font.ref);
  page.node.set(lib.PDFName.of('Contents'), pdf.context.register(pdf.context.stream(Buffer.from(content, 'latin1'))));
  const doc = await getDocument({ data: await pdf.save(), verbosity: 0 }).promise;
  try { return await readPdfLines(doc, 1, false, false); }
  finally { await doc.loadingTask.destroy(); }
}
const texts = async (content: string) => (await readContent(content)).lines.map((line) => line.text);

test('ActualText survives inline images whose data ends without a space or contains the end marker', async () => {
  const image = (keys: string, data: string) => ` q 10 0 0 10 50 50 cm BI ${keys} /BPC 8 /CS /G ID ${data}EI Q `;
  const images = {
    spaced: image('/W 2 /H 2', 'abcd\n'),
    hex: image('/W 2 /H 2 /F /AHx', '00ff00ff>'),
    tight: image('/W 2 /H 2', 'abcd'),
    marker: image('/W 4 /H 4', 'a EI \x80(\x01\xff(<<[d\n'),
    key: image('/GRID 3 /W 2 /H 2', 'abcd\n'),
  };
  for (const [name, source] of Object.entries(images)) {
    assert.deepEqual(await texts(span(show('Dien', 20), 'Điện') + source + span(show('sau', 120), 'sầu')), ['Điện', 'sầu'], name);
    assert.deepEqual(await texts(`${span(show('Dien', 20) + source, 'Điện')} ${span(show('sau', 120), 'sầu')}`), ['Điện', 'sầu'], `${name} inside the span`);
  }
});

test('ActualText is found among nested dictionaries and next to tags with escaped names', async () => {
  assert.deepEqual(await texts(span(show('Dien', 20), 'Điện', '/X <</A <</B [1 <</C (>>)>>]>> >>')), ['Điện']);
  assert.deepEqual(await texts(`/Span <</X <</ActualText (no)>>/ActualText<${utf16('Điện')}>>> BDC ${show('Dien', 20)} EMC`), ['Điện']);
  assert.deepEqual(await texts(`/Normal#20Text <</MCID 0>> BDC ${show('x', 200)} EMC ${span(show('Dien', 20), 'Điện')}`), ['x', 'Điện']);
});

test('ActualText stored as UTF-8 is not garbled', async () => {
  assert.deepEqual(await texts(`/Span <</ActualText<EFBBBF${Buffer.from('Điện').toString('hex')}>>> BDC ${show('Dien', 20)} EMC`), ['Điện']);
});

test('words with ActualText stay in their own table columns', async () => {
  const row = (y: number, words: [string, string][]) => words.map(([plain, actual], index) => span(show(plain, 20 + index * 120, y), actual)).join(' ');
  const page = await readContent(`${row(200, [['Ten', 'Tên'], ['So', 'Số'], ['Gia', 'Giá']])} ${row(180, [['Dien', 'Điện'], ['5', '5'], ['7', '7']])}`);
  assert.deepEqual(page.lines.slice(0, 3).map((line) => Math.round(line.x)), [20, 140, 260]);
  const { files } = await buildMediaTextResult([page], 'csv', 't');
  assert.equal((await files[0].blob.text()).replace(/^\ufeff/, '').trim(), 'Tên,Số,Giá\r\nĐiện,5,7');
});

function tiff(tags: [number, number, number[]][], blocks: Uint8Array[], offsetTag: number, lengthTag: number): ArrayBuffer {
  const sizes = [0, 1, 1, 2, 4];
  const entries = [...tags, [offsetTag, 4, blocks.map(() => 0)], [lengthTag, 4, blocks.map((block) => block.length)]].sort((a, b) => (a[0] as number) - (b[0] as number)) as [number, number, number[]][];
  let at = 8 + 2 + entries.length * 12 + 4;
  const extra = entries.map(([, type, values]) => { const size = sizes[type] * values.length; if (size <= 4) return 0; const start = at; at += size + size % 2; return start; });
  const starts = blocks.map((block) => { const start = at; at += block.length + block.length % 2; return start; });
  const bytes = new Uint8Array(at);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 0x4949); view.setUint16(2, 42, true); view.setUint32(4, 8, true); view.setUint16(8, entries.length, true);
  for (const [index, [tag, type, listed]] of entries.entries()) {
    const values = tag === offsetTag ? starts : listed;
    const position = 10 + index * 12;
    view.setUint16(position, tag, true); view.setUint16(position + 2, type, true); view.setUint32(position + 4, values.length, true);
    if (extra[index]) view.setUint32(position + 8, extra[index], true);
    for (const [order, value] of values.entries()) {
      const target = (extra[index] || position + 8) + order * sizes[type];
      if (type === 3) view.setUint16(target, value, true); else view.setUint32(target, value, true);
    }
  }
  for (const [index, block] of blocks.entries()) bytes.set(block, starts[index]);
  return bytes.buffer;
}

async function decoded(buffer: ArrayBuffer) {
  const [frame] = await Array.fromAsync(decodeImageFrames(buffer, 'tiff'));
  return frame;
}

test('tiled TIFF images saved with a predictor keep their colours', async () => {
  const width = 40, height = 20, tile = 16;
  const colour = (x: number, y: number) => [x * 6, y * 12, (x + y) * 4];
  const blocks: Uint8Array[] = [];
  for (let top = 0; top < height; top += tile) for (let left = 0; left < width; left += tile) {
    const block = new Uint8Array(tile * tile * 3);
    for (let y = 0; y < tile; y++) for (let x = 0; x < tile; x++) for (let c = 0; c < 3; c++) {
      const previous = x ? colour(left + x - 1, top + y)[c] : 0;
      block[(y * tile + x) * 3 + c] = colour(left + x, top + y)[c] - previous;
    }
    blocks.push(deflateSync(block));
  }
  const frame = await decoded(tiff([[256, 4, [width]], [257, 4, [height]], [258, 3, [8, 8, 8]], [259, 3, [8]], [262, 3, [2]], [277, 3, [3]], [317, 3, [2]], [322, 4, [tile]], [323, 4, [tile]]], blocks, 324, 325));
  assert.deepEqual([frame.width, frame.height], [width, height]);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) assert.deepEqual([...frame.data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4)], [...colour(x, y), 255], `${x},${y}`);
});

test('a TIFF holding JPEG data in RGB is not recoloured', async () => {
  const source = 'SUkqADoAAAD/2P/AABEIABAAEANSEQBHEQBCEQD/2gAMA1IARwBCAAA/APSK8nrzuiiiiiiiiiv/2QsAAAEDAAEAAAAQAAAAAQEDAAEAAAAQAAAAAgEDAAMAAADEAAAAAwEDAAEAAAAHAAAABgEDAAEAAAACAAAAEQEEAAEAAAAIAAAAFQEDAAEAAAADAAAAFgEDAAEAAAAQAAAAFwEEAAEAAAAyAAAAHAEDAAEAAAABAAAAWwEHACEBAADKAAAAAAAAAAgACAAIAP/Y/9sAQwAIBgYHBgUIBwcHCQkICgwUDQwLCwwZEhMPFB0aHx4dGhwcICQuJyAiLCMcHCg3KSwwMTQ0NB8nOT04MjwuMzQy/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9k=';
  const frame = await decoded(new Uint8Array(Buffer.from(source, 'base64')).buffer);
  for (const [index, expected] of [200, 40, 60, 255].entries()) assert.ok(Math.abs(frame.data[index] - expected) <= 4, [...frame.data.subarray(0, 4)].join());
});

test('a palette TIFF with an eight bit colour map is not black', async () => {
  const map = Array.from({ length: 768 }, () => 0);
  map[1] = 200; map[256 + 1] = 100; map[512 + 1] = 50;
  const frame = await decoded(tiff([[256, 4, [2]], [257, 4, [1]], [258, 3, [8]], [259, 3, [1]], [262, 3, [3]], [277, 3, [1]], [320, 3, map]], [Uint8Array.of(1, 0)], 273, 279));
  assert.deepEqual([...frame.data], [200, 100, 50, 255, 0, 0, 0, 255]);
});

test('a truncated DIB is reported as an invalid file', () => {
  for (const size of [0, 3, 13]) assert.throws(() => dibAsBitmap(new ArrayBuffer(size)), /Đầu tệp DIB không hợp lệ/);
});

async function drawnSize(source: string, natural: [number, number]) {
  const saved = { Image: globalThis.Image, document: globalThis.document };
  const drawn: number[][] = [];
  Object.assign(globalThis, {
    Image: class { onload?: () => void; naturalWidth = natural[0]; naturalHeight = natural[1]; set src(value: string) { if (value) queueMicrotask(() => this.onload?.()); } },
    document: { createElement: () => ({ getContext: () => ({ drawImage: (_: unknown, ...area: number[]) => drawn.push(area) }) }) },
  });
  try {
    const { value } = await media.sourceImages(new File([source], 'logo.svg'), {}, false, []).next();
    return { width: value!.canvas.width, height: value!.canvas.height, scale: value!.scale, drawn: drawn[0] };
  } finally { Object.assign(globalThis, saved); }
}

test('an SVG sized only by its view box is converted at that size', async () => {
  assert.deepEqual(await drawnSize('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 500"/>', [300, 150]), { width: 1000, height: 500, scale: 1, drawn: [0, 0, 1000, 500] });
  assert.deepEqual(media.svgPixelSize("<svg width='100%' height='100%' viewBox='0,0,1000,500'>", 300, 150), { width: 1000, height: 500 });
  assert.deepEqual(media.svgPixelSize('<svg viewBox="0 0 24 24">', 150, 150), { width: 150, height: 150 });
  assert.deepEqual(media.svgPixelSize('<svg width="40" height="20" viewBox="0 0 1000 500" stroke-width="2">', 40, 20), { width: 40, height: 20 });
  assert.deepEqual(media.svgPixelSize('<svg viewBox="0 0 24 24">', 0, 0), { width: 24, height: 24 });
});

test('a very large SVG is shrunk like other large images instead of being refused', async () => {
  const { width, height, scale } = await drawnSize('<svg xmlns="http://www.w3.org/2000/svg" width="12000" height="6000"/>', [12000, 6000]);
  assert.ok(width * height <= 16_000_000 && width > 5000 && Math.abs(width / height - 2) < 0.01 && Math.abs(scale - width / 12000) < 0.001, `${width} ${height} ${scale}`);
});

function textPage(width: number, height: number, paper: number, ink: number): GrayImage {
  const data = new Uint8ClampedArray(width * height).fill(paper);
  for (let y = 80; y < height - 80; y += 26) for (let x = 60; x < width - 60 - (y * 7) % 200; x++) {
    if (x % 60 < 48) for (let row = 0; row < 11; row++) if ((x * 7 + row * 3) % 5 < 3) data[(y + row) * width + x] = ink;
  }
  return { width, height, data };
}

test('light text on a dark page is not turned sideways before OCR', () => {
  for (const isDark of [false, true]) for (const angle of [0, 5, -9, 90, 180]) {
    const page = rotateGray(textPage(620, 877, 245, 30), angle).image;
    const turned = uprightAngle(flattenBackground(isDark ? { ...page, data: page.data.map((value) => 255 - value) } : page));
    const rest = (((angle + turned) % 180) + 180) % 180;
    assert.ok(Math.min(rest, 180 - rest) < 0.5, `dark ${isDark} angle ${angle}: ${turned}`);
  }
});

test('light text on a dark page is handed to OCR as dark text on a light page', () => {
  const page = textPage(620, 877, 20, 240);
  const cleaned = flattenBackground(page);
  assert.ok(cleaned.data.every((value, index) => page.data[index] === 20 ? value > 200 : value < 60));
  const dim = flattenBackground(textPage(620, 877, 90, 20));
  assert.ok(dim.data[0] > 200 && dim.data.some((value) => value < 60));
});

test('a page with thousands of text boxes keeps the ones at the bottom', () => {
  const width = 2400, height = 1200;
  const map = new Float32Array(width * height);
  let count = 0;
  for (let top = 8; top + 10 < height; top += 24) for (let left = 8; left + 20 < width; left += 48) {
    count++;
    for (let y = 0; y < 10; y++) map.fill(0.9, (top + y) * width + left, (top + y) * width + left + 20);
  }
  assert.ok(count > 1500);
  assert.equal(boxesFromProbability(map, width, height, width, height).length, count);
});

type Node = { type?: unknown; props?: Record<string, any> };
type Setup = { rotation?: number; fails?: boolean; flattened?: string };

function openEditor({ rotation = 0, fails = false, flattened = 'data:image/png;base64,baked' }: Setup = {}) {
  let index = 0;
  const values: any[] = [];
  const toasts: string[] = [];
  const opened: string[] = [];
  let effects: (() => unknown)[] = [];
  const slot = (create: () => unknown) => { const at = index++; if (!(at in values)) values[at] = create(); return at; };
  const hooks = {
    useState(initial: any) { const at = slot(() => typeof initial === 'function' ? initial() : initial); return [values[at], (next: any) => { values[at] = typeof next === 'function' ? next(values[at]) : next; }]; },
    useRef(initial: any) { return values[slot(() => ({ current: initial }))]; },
    useEffect(run: () => unknown) { effects.push(run); }, useLayoutEffect() {}, useCallback: (run: any) => run, useMemo: (run: any) => run(),
  };
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props });
  const fail = async () => { throw new Error('offline'); };
  const version = { id: 'v', label: 'Bản cũ', timestamp: 1, content: { kind: 'text' } };
  const context = new Proxy({}, { get: () => () => undefined, set: () => true });
  const module = { exports: {} as { default: (props: any) => Node } };
  const path = resolve('src/editors/image/ImageEditor.tsx');
  runInNewContext(transformSync(readFileSync(path, 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code, {
    module, exports: module.exports, Date, console, setTimeout() {}, clearTimeout() {},
    window: { addEventListener() {}, removeEventListener() {} },
    document: { addEventListener() {}, removeEventListener() {}, createElement: () => ({ getContext: () => context, toDataURL: () => flattened }) },
    Image: class { naturalWidth = 200; naturalHeight = 100; decode = async () => {}; },
    require(name: string) {
      if (name === 'react') return hooks;
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'lucide-react') return new Proxy({}, { get: (_, key) => key });
      if (name.endsWith('/Authentication')) return { useAccount: () => ({ user: null, login: async () => null }) };
      if (name.endsWith('/storage')) return { useWorkspace: () => ({ listVersions: async () => fails && values.includes('refuse') ? fail() : [version], deleteVersion: fails ? fail : async () => {} }) };
      if (name.endsWith('/ui')) return { useUi: () => ({ toast: (message: string) => { toasts.push(message); }, showBusy() {} }) };
      if (name.endsWith('/documentCloser')) return { useDocumentCloser() {} };
      if (name.endsWith('/externalRename')) return { useExternalRename() {} };
      if (name.endsWith('/accountSnapshots')) return {};
      if (name.endsWith('/imageFormats')) return { formatFileSize: () => '', formatResolution: () => '', formatAspectRatio: () => '' };
      if (name.endsWith('.css')) return {};
      if (name.endsWith('/SuiteLogo')) return { SuiteLogo: 'SuiteLogo' };
      if (name === './ImagePrintDialog') return { ImagePrintDialog: 'ImagePrintDialog' };
      return require(resolve('src/editors/image', name));
    },
  });
  const content = { kind: 'image', imageDataUrl: 'data:image/png;base64,fixture', mimeType: 'image/png', width: 200, height: 100, rotation, zoom: 150 };
  const props = { meta: { id: 'image', name: 'a.png', size: 1 }, content, onSave: async () => true, onRename() {}, onBack() {}, onOpenFile() {}, onOpenInDoc: (url: string) => { opened.push(url); } };
  const render = () => { index = 0; effects = []; return module.exports.default(props); };
  return { render, toasts, opened, values, runEffects: () => { for (const effect of effects) effect(); } };
}

function nodes(tree: unknown): Node[] {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  const node = tree as Node;
  return [node, ...nodes(node.props?.children)];
}
const titled = (tree: Node, title: string) => nodes(tree).find((node) => node.props?.title === title)!.props!;
const labelled = (tree: Node, text: string) => nodes(tree).find((node) => node.type === 'button' && nodes(node).some((child) => child.props?.children === text))!.props!;
const wrapper = (tree: Node) => nodes(tree).find((node) => node.props?.className === 'image-canvas-wrapper')!.props!.style.transform as string;

test('flipping a turned picture mirrors it the way the button says', () => {
  for (const rotation of [0, 90, 180, 270]) for (const direction of ['horizontal', 'vertical'] as const) {
    const editor = openEditor({ rotation });
    const title = direction === 'horizontal' ? 'Lật ngang' : 'Lật dọc';
    titled(editor.render(), title).onClick();
    const tree = editor.render();
    const [, turn, scaleX, scaleY] = /rotate\((\d+)deg\) scaleX\((-?1)\) scaleY\((-?1)\)/.exec(wrapper(tree))!.map(Number);
    const cos = Math.round(Math.cos(turn * Math.PI / 180)), sin = Math.round(Math.sin(turn * Math.PI / 180));
    const unturned = [cos * cos * scaleX + sin * sin * scaleY, sin * sin * scaleX + cos * cos * scaleY];
    assert.deepEqual(unturned, direction === 'horizontal' ? [-1, 1] : [1, -1], `${rotation} ${direction}`);
    assert.match(titled(tree, title).className, /active/);
    assert.equal(cropMath.flipForView(direction, rotation), (scaleX < 0 ? 'flipX' : 'flipY'));
  }
});

test('zooming with the wheel does not also zoom the browser page', () => {
  const editor = openEditor();
  const listeners: { run: (event: object) => void; options: { passive?: boolean } }[] = [];
  nodes(editor.render()).find((node) => node.type === 'main')!.props!.ref.current = { addEventListener: (name: string, run: any, options: object) => { if (name === 'wheel') listeners.push({ run, options }); }, removeEventListener() {} };
  editor.runEffects();
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0].options.passive, false);
  let prevented = 0;
  listeners[0].run({ target: { closest: () => null }, ctrlKey: true, deltaY: -1, deltaX: 0, preventDefault: () => { prevented += 1; } });
  assert.equal(prevented, 1);
  assert.match(wrapper(editor.render()), /scale\(1\.65\)/);
});

test('a second finger does not break the stroke being drawn', () => {
  const editor = openEditor();
  labelled(editor.render(), 'Vẽ & Che thông tin').onClick();
  labelled(editor.render(), 'Bút vẽ').onClick();
  const canvas = { width: 200, height: 100, getContext: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 100 }) };
  nodes(editor.render()).find((node) => node.type === 'canvas')!.props!.ref.current = canvas;
  const stage = () => nodes(editor.render()).find((node) => node.type === 'main')!.props!;
  const pointer = (clientX: number, isPrimary: boolean, buttons = 1) => ({ target: { closest: () => null }, clientX, clientY: 50, button: 0, buttons, pointerId: isPrimary ? 1 : 2, isPrimary });
  stage().onPointerDown(pointer(10, true));
  stage().onPointerDown(pointer(150, false));
  stage().onPointerMove(pointer(151, false));
  stage().onPointerMove(pointer(20, true));
  stage().onPointerUp(pointer(152, false, 0));
  stage().onPointerMove(pointer(30, true));
  stage().onPointerUp(pointer(30, true, 0));
  const shapes = editor.values.find((value) => Array.isArray(value) && value[0]?.tool === 'pen');
  assert.equal(shapes.length, 1);
  assert.equal(shapes[0].points.map((point: { x: number }) => Math.round(point.x)).join(), '40,47,53');
});

test('an unapplied crop is only previewed on the crop tab', () => {
  const editor = openEditor();
  const clip = () => nodes(editor.render()).find((node) => node.type === 'img')!.props!.style.clipPath;
  labelled(editor.render(), 'Cắt & Xoay').onClick();
  nodes(editor.render()).find((node) => node.type === 'input' && node.props?.max === 45)!.props!.onChange({ target: { value: '25' } });
  assert.match(clip(), /inset\(25%/);
  labelled(editor.render(), 'Xem & Thu phóng').onClick();
  assert.equal(clip(), undefined);
});

test('a version that cannot be listed or deleted is reported and stays listed', async () => {
  const editor = openEditor({ fails: true });
  await titled(editor.render(), 'Lịch sử phiên bản').onClick();
  await titled(editor.render(), 'Xoá bản chụp').onClick();
  assert.deepEqual(editor.toasts, ['Chưa xoá được phiên bản.']);
  assert.ok(titled(editor.render(), 'Xoá bản chụp'));
  editor.values.push('refuse');
  await titled(editor.render(), 'Lịch sử phiên bản').onClick();
  assert.equal(editor.toasts[1], 'Chưa tải được lịch sử phiên bản.');
});

test('a picture too large for the canvas is not sent on as an empty image', async () => {
  const editor = openEditor({ flattened: 'data:,' });
  labelled(editor.render(), 'Chuyển sang Office').onClick();
  await titled(editor.render(), 'Tạo tài liệu Word mới chứa ảnh này').onClick();
  assert.deepEqual(editor.opened, []);
  assert.deepEqual(editor.toasts, ['Không chuẩn bị được ảnh kèm nét vẽ']);
});
