import assert from 'node:assert/strict';
import { test } from 'node:test';
import 'fake-indexeddb/auto';
import JSZip from 'jszip';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import { flattenPresentation, unflattenPresentation } from '../src/lib/live/slideSync.ts';
import { saveSourceFile } from '../src/lib/sourceFiles.ts';
import { buildPptxKeepingSource, presentationStamp } from '../src/lib/sourceExport.ts';
import type { PresentationData, SlideComment } from '../src/lib/slideTypes.ts';

const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const P188 = 'xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MODERN = 'http://schemas.microsoft.com/office/2018/10/relationships';
const MODERN_TYPE = 'application/vnd.ms-powerpoint.comments+xml';
const LEGACY_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.comments+xml';

const comment = (patch: Partial<SlideComment> = {}): SlideComment => ({ id: 'cm-1', author: 'Nguyễn Văn A', text: 'Xem lại số liệu', createdAt: Date.UTC(2026, 4, 6, 7, 8, 9, 120), ...patch });

function sample(): PresentationData {
  return {
    aspectRatio: '16:9', themeId: 'office-classic', title: 'Deck',
    slides: ['one', 'two', 'three'].map((id, index) => ({
      id, layout: 'title-content', background: { type: 'solid', value: '#FFFFFF' }, transition: { type: 'none', duration: 0.5 }, notes: '',
      elements: [{ id: `${id}-text`, type: 'text', text: `Trang ${index + 1}`, x: 10, y: 20, width: 50, height: 10 }],
    })),
  } as PresentationData;
}

const reopen = (bytes: Uint8Array) => importFromPptx(Uint8Array.from(bytes).buffer, 'Deck.pptx');
const facts = (list: SlideComment[] | undefined) => (list ?? []).map((item) => ({ author: item.author, text: item.text, createdAt: item.createdAt, resolved: Boolean(item.resolved), position: item.position && [Math.round(item.position.x), Math.round(item.position.y)], replies: (item.replies ?? []).map(({ author, text, createdAt }) => ({ author, text, createdAt })) }));

async function assertPackage(bytes: Uint8Array): Promise<JSZip> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.values(zip.files).filter((file) => !file.dir).map((file) => file.name);
  const types = await zip.file('[Content_Types].xml')!.async('string');
  const overrides = [...types.matchAll(/PartName="\/([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(overrides).size, overrides.length, 'one override per part');
  const targets = new Set<string>();
  for (const name of names.filter((item) => item.endsWith('.rels'))) {
    const owner = name.replace(/_rels\/([^/]*)\.rels$/, '$1');
    const xml = await zip.file(name)!.async('string');
    const ids = [...xml.matchAll(/\bId="([^"]+)"/g)].map((match) => match[1]);
    assert.equal(new Set(ids).size, ids.length, `unique relationship ids in ${name}`);
    for (const [tag] of xml.matchAll(/<Relationship\b[^>]*>/g)) {
      if (tag.includes('TargetMode="External"')) continue;
      const target = /\bTarget="([^"]+)"/.exec(tag)![1];
      const path = new URL(target, `https://package.invalid/${owner}`).pathname.slice(1);
      assert.ok(zip.file(path), `${name} -> ${path}`);
      targets.add(path);
    }
  }
  const commentParts = names.filter((name) => /^ppt\/(comments\/|authors|commentAuthors)/.test(name) && !name.includes('_rels'));
  for (const name of commentParts) {
    assert.ok(targets.has(name), `${name} is referenced`);
    assert.ok(overrides.includes(name), `${name} has a content type`);
  }
  for (const name of overrides) assert.ok(zip.file(name), `${name} exists`);
  return zip;
}

type CommentParts = { authors: [path: string, type: string, rel: string, xml: string]; part: [path: string, type: string, rel: string, xml: string] };

async function withParts(parts: CommentParts, deck = sample()): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await buildPptxFile(deck));
  let types = await zip.file('[Content_Types].xml')!.async('string');
  for (const [path, type, , xml] of [parts.authors, parts.part]) {
    zip.file(path, xml);
    types = types.replace('</Types>', `<Override PartName="/${path}" ContentType="${type}"/></Types>`);
  }
  zip.file('[Content_Types].xml', types);
  const link = async (path: string, rel: string, target: string) => zip.file(path, (await zip.file(path)!.async('string')).replace('</Relationships>', `<Relationship Id="rId900" Type="${rel}" Target="${target}"/></Relationships>`));
  await link('ppt/_rels/presentation.xml.rels', parts.authors[2], parts.authors[0].replace('ppt/', ''));
  await link('ppt/slides/_rels/slide1.xml.rels', parts.part[2], parts.part[0].replace('ppt/', '../'));
  return zip.generateAsync({ type: 'uint8array' });
}

const legacyDeck = () => withParts({
  authors: ['ppt/commentAuthors.xml', 'application/vnd.openxmlformats-officedocument.presentationml.commentAuthors+xml', `${OFFICE}/commentAuthors`,
    `<p:cmAuthorLst ${P}><p:cmAuthor id="0" name="Trần &amp; B" initials="TB" lastIdx="2" clrIdx="0"/><p:cmAuthor id="1" name="Lê C" initials="LC" lastIdx="1" clrIdx="1"/></p:cmAuthorLst>`],
  part: ['ppt/comments/comment1.xml', LEGACY_TYPE, `${OFFICE}/comments`,
    `<p:cmLst ${P}><p:cm authorId="0" dt="2024-03-01T08:00:00.000" idx="1"><p:pos x="2880" y="1620"/><p:text>Dòng 1
Dòng 2</p:text><p:extLst><p:ext uri="{C676402C-5697-4E1C-873F-D02D1690AC5C}"><p15:threadingInfo xmlns:p15="http://schemas.microsoft.com/office/powerpoint/2012/main" timeZoneBias="-420"/></p:ext></p:extLst></p:cm><p:cm authorId="1" dt="2024-03-01T09:00:00.000" idx="1"><p:pos x="2880" y="1620"/><p:text>Đã rõ</p:text><p:extLst><p:ext uri="{C676402C-5697-4E1C-873F-D02D1690AC5C}"><p15:threadingInfo xmlns:p15="http://schemas.microsoft.com/office/powerpoint/2012/main" timeZoneBias="-420"><p15:parentCm authorId="0" idx="1"/></p15:threadingInfo></p:ext></p:extLst></p:cm></p:cmLst>`],
});

const CM = '{11111111-1111-4111-8111-111111111111}';
const AUTHOR = '{22222222-2222-4222-8222-222222222222}';
const modernDeck = async () => {
  const slide = await (await JSZip.loadAsync(await buildPptxFile(sample()))).file('ppt/slides/slide1.xml')!.async('string');
  const shapeId = /<p:sp>[\s\S]*?<p:cNvPr id="(\d+)"/.exec(slide)![1];
  return withParts({
    authors: ['ppt/authors.xml', 'application/vnd.ms-powerpoint.authors+xml', `${MODERN}/authors`, `<p188:authorLst ${P188}><p188:author id="${AUTHOR}" name="Phạm D" initials="PD" userId="S::d@example.com" providerId="AD"/></p188:authorLst>`],
    part: ['ppt/comments/modernComment_100_0.xml', MODERN_TYPE, `${MODERN}/comments`,
      `<p188:cmLst ${P188}><p188:cm id="${CM}" authorId="${AUTHOR}" status="resolved" created="2025-01-02T03:04:05.678"><ac:deMkLst xmlns:ac="http://schemas.microsoft.com/office/drawing/2013/main/command" xmlns:pc="http://schemas.microsoft.com/office/powerpoint/2013/main/command"><pc:docMk/><pc:sldMk cId="0" sldId="256"/><ac:spMk id="${shapeId}" creationId="{00000000-0000-0000-0000-000000000000}"/></ac:deMkLst><p188:pos x="1219200" y="685800"/><p188:replyLst><p188:reply id="{33333333-3333-4333-8333-333333333333}" authorId="${AUTHOR}" created="2025-01-03T00:00:00.000"><p188:txBody><a:bodyPr/><a:p><a:r><a:t>Trả </a:t></a:r><a:r><a:t>lời</a:t></a:r></a:p></p188:txBody></p188:reply></p188:replyLst><p188:txBody><a:bodyPr/><a:p><a:r><a:t>Đoạn 1</a:t></a:r></a:p><a:p><a:r><a:t>Đoạn 2</a:t></a:r></a:p></p188:txBody></p188:cm></p188:cmLst>`],
  });
};

test('legacy comments open with author, UTC time, position and threaded replies', async () => {
  const deck = await reopen(await legacyDeck());
  assert.deepEqual(facts(deck.slides[0].comments), [{ author: 'Trần & B', text: 'Dòng 1\nDòng 2', createdAt: Date.UTC(2024, 2, 1, 1), resolved: false, position: [38, 38].map((value, index) => (index ? Math.round(1620 / 576 / 7.5 * 100) : value)), replies: [{ author: 'Lê C', text: 'Đã rõ', createdAt: Date.UTC(2024, 2, 1, 2) }] }]);
  assert.equal(deck.slides[1].comments, undefined);
});

test('modern comments open with their shape, resolved state, replies and paragraphs', async () => {
  const deck = await reopen(await modernDeck());
  const [slide] = deck.slides;
  assert.deepEqual(facts(slide.comments), [{ author: 'Phạm D', text: 'Đoạn 1\nĐoạn 2', createdAt: Date.UTC(2025, 0, 2, 3, 4, 5, 678), resolved: true, position: [10, 10], replies: [{ author: 'Phạm D', text: 'Trả lời', createdAt: Date.UTC(2025, 0, 3) }] }]);
  assert.equal(slide.comments![0].elementId, slide.elements.find((item) => item.text === 'Trang 1')!.id);
});

test('comments written from scratch reopen unchanged in a valid package', async () => {
  const deck = sample();
  deck.slides[0].comments = [
    comment({ elementId: 'one-text', position: { x: 50, y: 0 }, resolved: true, replies: [{ id: 'rp-1', author: 'Lê <C> & "D"', text: 'Dòng 1\n\nDòng 3 \u0007', createdAt: Date.UTC(2026, 5, 1) }] }),
    comment({ id: 'cm-2', text: '<b>&</b>', position: { x: 25, y: 75 } }),
  ];
  deck.slides[2].comments = [comment()];
  const bytes = await buildPptxFile(deck);
  const zip = await assertPackage(bytes);
  assert.equal(zip.file(/^ppt\/comments\/modernComment_/).length, 2);
  const guids = (await Promise.all(zip.file(/^ppt\/comments\//).map((file) => file.async('string')))).flatMap((xml) => [...xml.matchAll(/<p188:(?:cm|reply) id="([^"]+)"/g)].map((match) => match[1]));
  assert.equal(new Set(guids).size, 4);
  const slideXml = await zip.file('ppt/slides/slide1.xml')!.async('string');
  const cId = /<p14:creationId\b[^>]*val="(\d+)"/.exec(slideXml)![1];
  const part = await zip.file(/^ppt\/comments\/modernComment_100_/)[0].async('string');
  assert.ok(part.includes(`cId="${cId}" sldId="256"`));
  const again = await reopen(bytes);
  assert.deepEqual(facts(again.slides[0].comments), facts(deck.slides[0].comments).map((item, index) => (index ? item : { ...item, replies: [{ ...item.replies[0], text: 'Dòng 1\n\nDòng 3 ' }] })));
  assert.equal(again.slides[0].comments![0].elementId, again.slides[0].elements[0].id);
  assert.equal(again.slides[0].comments![1].elementId, undefined);
  assert.deepEqual(facts(again.slides[2].comments), [{ ...facts([comment()])[0], position: [0, 0] }]);
});

test('a comment whose object was removed is saved on the slide', async () => {
  const deck = sample();
  deck.slides[0].comments = [comment({ elementId: 'gone', position: { x: 5, y: 6 } })];
  const again = await reopen(await buildPptxFile(deck));
  assert.deepEqual(facts(again.slides[0].comments)[0].position, [5, 6]);
});

async function opened(name: string, bytes: Uint8Array) {
  const deck = await reopen(bytes);
  await saveSourceFile(name, { name: 'Deck.pptx', bytes, ...presentationStamp(deck) });
  return deck;
}

for (const [kind, make, original] of [['legacy', legacyDeck, 'ppt/comments/comment1.xml'], ['modern', modernDeck, 'ppt/comments/modernComment_100_0.xml']] as const) {
  test(`${kind} source parts are kept, replaced or removed without duplicates`, async () => {
    const bytes = await make();
    const deck = await opened(kind, bytes);
    const save = (next: PresentationData) => buildPptxKeepingSource(kind, next, buildPptxFile);
    const change = (index: number, patch: Partial<PresentationData['slides'][number]>) => ({ ...deck, slides: deck.slides.map((slide, at) => (at === index ? { ...slide, ...patch } : slide)) });
    const [first] = deck.slides[0].comments!;

    const read = await save(change(0, { comments: [{ ...first, read: true }] }));
    assert.equal(Buffer.compare(Buffer.from(read), Buffer.from(bytes)), 0, 'reading a comment does not rewrite the file');

    const edited = await save(change(1, { notes: 'Ghi chú mới' }));
    const editedZip = await assertPackage(edited);
    assert.ok(editedZip.file(original), 'an untouched slide keeps its own comment part');
    assert.deepEqual(facts((await reopen(edited)).slides[0].comments), facts(deck.slides[0].comments));

    const replied = await save({ ...deck, slides: deck.slides.map((slide, at) => (at === 0 ? { ...slide, comments: [{ ...first, resolved: !first.resolved, text: 'Đã sửa' }] } : at === 1 ? { ...slide, comments: [comment({ elementId: slide.elements[0].id })] } : slide)) });
    const repliedZip = await assertPackage(replied);
    assert.equal(repliedZip.file(/^ppt\/comments\/[^/]+\.xml$/).length, 2);
    assert.equal(repliedZip.file('ppt/commentAuthors.xml'), null);
    const reread = await reopen(replied);
    assert.deepEqual(facts(reread.slides[0].comments), facts([{ ...first, resolved: !first.resolved, text: 'Đã sửa' }]));
    assert.equal(reread.slides[1].comments![0].elementId, reread.slides[1].elements[0].id);
    assert.equal(await repliedZip.file('ppt/slides/slide3.xml')!.async('string'), await (await JSZip.loadAsync(bytes)).file('ppt/slides/slide3.xml')!.async('string'));

    for (const cleared of [change(0, { comments: [] }), { ...deck, slides: deck.slides.slice(1) }]) {
      const zip = await assertPackage(await save(cleared));
      assert.equal(zip.file(/omment|authors/).length, 0);
      assert.doesNotMatch(await zip.file('[Content_Types].xml')!.async('string'), /omment|authors/);
    }

    const copy = { ...deck.slides[0], id: 'copy', elements: deck.slides[0].elements.map((item) => ({ ...item, id: `${item.id}-copy` })) };
    const duplicated = await save({ ...deck, slides: [deck.slides[2], copy, deck.slides[0], deck.slides[1]] });
    const duplicatedZip = await assertPackage(duplicated);
    const ids = (await Promise.all(duplicatedZip.file(/^ppt\/comments\//).map((file) => file.async('string')))).flatMap((xml) => [...xml.matchAll(/ id="(\{[^"]+\})" authorId/g)].map((match) => match[1]));
    assert.equal(new Set(ids).size, ids.length);
    const moved = await reopen(duplicated);
    assert.deepEqual(moved.slides.map((slide) => slide.comments?.length ?? 0), [0, 1, 1, 0]);
  });
}

test('files opened before comments were supported keep their original comments', async () => {
  const bytes = await legacyDeck();
  const deck = await reopen(bytes);
  const old = { ...deck, slides: deck.slides.map(({ comments: _comments, ...slide }) => slide) } as PresentationData;
  const stamp = presentationStamp(old);
  await saveSourceFile('old', { name: 'Deck.pptx', bytes, signature: stamp.signature, parts: stamp.parts!.slice(0, -1) });
  const next = { ...old, slides: old.slides.map((slide, index) => (index === 1 ? { ...slide, comments: [comment()] } : slide)) };
  const saved = await buildPptxKeepingSource('old', next, buildPptxFile);
  await assertPackage(saved);
  const again = await reopen(saved);
  assert.deepEqual(facts(again.slides[0].comments), facts(deck.slides[0].comments));
  assert.equal(again.slides[1].comments!.length, 1);
  const beside = { ...old, slides: old.slides.map((slide, index) => (index === 0 ? { ...slide, comments: [comment()] } : slide)) };
  const mixed = await reopen(await buildPptxKeepingSource('old', beside, buildPptxFile));
  assert.equal(mixed.slides[0].comments!.length, deck.slides[0].comments!.length + 1);
});

test('live editing carries comments and merged cells', () => {
  const deck = sample();
  deck.slides[0].comments = [comment({ position: { x: 1, y: 2 }, resolved: true, replies: [{ id: 'r', author: 'B', text: 'ok', createdAt: 1 }] })];
  deck.slides[0].elements.push({ id: 't', type: 'table', x: 0, y: 0, width: 10, height: 10, tableData: [['a', '']], tableMerges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 2 }] });
  assert.deepEqual(unflattenPresentation(flattenPresentation({ kind: 'slide', presentation: deck, comments: [] }))!.presentation, deck);
});
