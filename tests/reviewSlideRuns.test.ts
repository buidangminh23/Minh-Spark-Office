import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import test from 'node:test';
import JSZip from 'jszip';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RichTextLines, textDecorationOf } from '../src/editors/slide/SlideElementExtras.tsx';
import { withDraftText, withPendingText } from '../src/editors/slide/slideDraftText.ts';
import { replaceFontInSlides } from '../src/editors/slide/slidePaneLogic.ts';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import { applyPatch } from '../src/lib/slideArrange.ts';
import { replaceInSlides, resetSlideElements } from '../src/lib/slideEditOps.ts';
import { buildAnimationTimeline, dimPlayedElements } from '../src/lib/slideEffects.ts';
import { textMarkup } from '../src/lib/slideHtmlElements.ts';
import { buildStandaloneHtml } from '../src/lib/slideHtmlExport.ts';
import { buildMergedSlides } from '../src/lib/slideMailMerge.ts';
import { lineFormats, updateTextMarks } from '../src/lib/slideTextMarks.ts';
import { clearTextFormatting } from '../src/lib/slideTextOps.ts';
import { remapElementTheme } from '../src/lib/slideThemeOps.ts';
import { SLIDE_THEMES } from '../src/lib/slideThemes.ts';
import type { PresentationData, SlideData, SlideElement } from '../src/lib/slideTypes.ts';

Object.assign(globalThis, { React });
const SLIDE = 'ppt/slides/slide1.xml';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const presentation = (elements: SlideElement[]) => ({
  title: 'T', aspectRatio: '16:9', themeId: 'office', slides: [{ id: 's1', layout: 'blank', background: { type: 'solid', value: '#ffffff' }, notes: '', transition: { type: 'none', duration: 0 }, elements }],
}) as unknown as PresentationData;
const text = (extra: Partial<SlideElement>): SlideElement => ({ id: 'e1', type: 'text', x: 10, y: 10, width: 60, height: 40, zIndex: 10, text: '', ...extra });
const opened = async (bytes: Uint8Array) => (await importFromPptx(bytes.slice().buffer as ArrayBuffer, 'x')).slides[0].elements;
const part = async (bytes: Uint8Array, path = SLIDE) => (await JSZip.loadAsync(bytes)).file(path)!.async('string');
const saved = async (...elements: SlideElement[]) => part(await buildPptxFile(presentation(elements)));
const run = (value: string, attributes = '', inner = '') => `<a:r><a:rPr lang="en-US"${attributes}>${inner}</a:rPr><a:t>${value}</a:t></a:r>`;
const solid = (hex: string) => `<a:solidFill><a:srgbClr val="${hex}"/></a:solidFill>`;
const box = (body: string, { properties = '<p:nvPr/>', txBox = ' txBox="1"', spPr = '', list = '' } = {}) => `<p:sp><p:nvSpPr><p:cNvPr id="5" name="S5"/><p:cNvSpPr${txBox}/>${properties}</p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6048000" cy="2914400"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${spPr}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle>${list}</a:lstStyle>${body}</p:txBody></p:sp>`;

async function deck(shapes: string, relationships = '', change: Record<string, (xml: string) => string> = {}) {
  const zip = await JSZip.loadAsync(await buildPptxFile(presentation([])));
  const edit = async (path: string, update: (xml: string) => string) => zip.file(path, update(await zip.file(path)!.async('string')));
  await edit(SLIDE, (xml) => xml.replace('</p:spTree>', () => `${shapes}</p:spTree>`));
  await edit('ppt/slides/_rels/slide1.xml.rels', (xml) => xml.replace('</Relationships>', () => `${relationships}</Relationships>`));
  for (const [path, update] of Object.entries(change)) await edit(path, update);
  return zip.generateAsync({ type: 'uint8array' });
}

const slices = (el: SlideElement) => (el.textMarks ?? []).map((mark) => {
  const { start, text: value, ...format } = mark;
  assert.equal(el.text!.slice(start, start + value.length), value);
  return [value, format];
});
const paragraphs = (el: SlideElement) => (el.textParagraphs ?? []).map(({ start, text: value, ...format }) => {
  assert.equal(el.text!.slice(start, start + value.length), value);
  return [value, format];
});
const runOf = (xml: string, value: string) => new RegExp(`<a:r><a:rPr\\b((?:(?!</a:r>).)*)<a:t>${value}</a:t>`).exec(xml)?.[1] ?? '';
const paragraphOf = (xml: string, value: string) => [...xml.matchAll(/<a:p>[\s\S]*?<\/a:p>/g)].map((match) => match[0]).find((item) => item.includes(`<a:t>${value}</a:t>`)) ?? '';
const shown = (el: SlideElement) => renderToStaticMarkup(createElement(RichTextLines, { el, slideIndex: 0 }));

const RED = { start: 4, text: 'red', color: '#FF0000' };
const word = (extra: Partial<SlideElement> = {}) => text({ text: 'one red word', color: '#000000', textMarks: [RED], ...extra });
const patched = (el: SlideElement, changes: Partial<SlideElement>) => applyPatch([el], { [el.id]: changes })[0];

test('runs of one text box keep font, size, colour, highlight and emphasis after an edit', async () => {
  const body = `<a:p>${run('plain ', ' sz="2000"', solid('112233'))}${run('red', ' sz="2000" b="1"', solid('FF0000'))}${run(' big', ' sz="4000" i="1" u="sng"', `${solid('112233')}<a:latin typeface="Georgia"/>`)}${run(' cut', ' sz="2000" strike="sngStrike"', `${solid('112233')}<a:highlight><a:srgbClr val="FFFF00"/></a:highlight>`)}</a:p>`;
  const [first] = await opened(await deck(box(body)));
  assert.equal(first.color, '#112233');
  assert.deepEqual(slices(first), [
    ['red', { color: '#FF0000', bold: true }],
    [' big', { fontFamily: "'Georgia', 'Segoe UI', sans-serif", fontSize: 40, italic: true, underline: true }],
    [' cut', { highlight: '#FFFF00', strike: true }],
  ]);
  const edited = patched(first, { text: `Now ${first.text}` });
  const bytes = await buildPptxFile(presentation([edited]));
  const xml = await part(bytes);
  assert.match(runOf(xml, 'red'), /b="1"[\s\S]*FF0000/);
  assert.doesNotMatch(runOf(xml, 'Now plain '), /b="1"|u="sng"|strike=/);
  assert.match(runOf(xml, ' big'), /sz="4000"[\s\S]*i="1"[\s\S]*u="sng"[\s\S]*typeface="Georgia"/);
  assert.match(runOf(xml, ' cut'), /strike="sngStrike"[\s\S]*<a:highlight><a:srgbClr val="FFFF00"/);
  assert.deepEqual((await opened(bytes))[0].textMarks, edited.textMarks);
});

test('a run can switch off what the box has', async () => {
  const body = `<a:p>${run('all', ' b="1" i="1" u="sng" strike="sngStrike"', '<a:highlight><a:srgbClr val="FFFF00"/></a:highlight>')}${run(' none')}</a:p>`;
  const [first] = await opened(await deck(box(body)));
  assert.deepEqual(slices(first), [[' none', { highlight: 'none', bold: false, italic: false, underline: false, strike: false }]]);
  assert.equal(textDecorationOf(first), 'none');
  const html = shown(first);
  assert.match(html, /<span style="[^"]*text-decoration:underline line-through[^"]*">all/);
  assert.doesNotMatch(/<span style="([^"]*)"> none/.exec(html)![1], /underline|line-through|#FFFF00/);
  const bytes = await buildPptxFile(presentation([first]));
  const xml = await part(bytes);
  assert.match(runOf(xml, 'all'), /b="1"[\s\S]*i="1"[\s\S]*strike="sngStrike"[\s\S]*u="sng"[\s\S]*FFFF00/);
  assert.doesNotMatch(runOf(xml, ' none'), /b="1"|i="1"|sngStrike|u="sng"|highlight/);
  assert.deepEqual((await opened(bytes))[0].textMarks, first.textMarks);
  const plain = buildStandaloneHtml(presentation([first]));
  assert.match(plain, /"textDecoration":"none"/);
});

test('styles inherited from the layout and the master differ per level and only the difference is stored', async () => {
  const layout = `<p:sp><p:nvSpPr><p:cNvPr id="9" name="B"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="6048000" cy="2914400"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle><a:lvl2pPr algn="r"><a:spcBef><a:spcPts val="600"/></a:spcBef><a:defRPr sz="1600" i="1">${solid('00AA00')}</a:defRPr></a:lvl2pPr></a:lstStyle><a:p/></p:txBody></p:sp>`;
  const master = '<p:bodyStyle><a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="2800"/></a:lvl1pPr><a:lvl2pPr algn="l"><a:buChar char="–"/><a:defRPr sz="2400"/></a:lvl2pPr></p:bodyStyle>';
  const shape = `<p:sp><p:nvSpPr><p:cNvPr id="5" name="B"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${run('Top')}</a:p><a:p><a:pPr lvl="1"/>${run('Sub')}${run(' own', ' i="0" sz="1000"')}</a:p></p:txBody></p:sp>`;
  const source = await deck(shape, '', {
    'ppt/slideLayouts/slideLayout1.xml': (xml) => xml.replace('</p:spTree>', () => `${layout}</p:spTree>`),
    'ppt/slideMasters/slideMaster1.xml': (xml) => xml.replace(/<p:bodyStyle>[\s\S]*?<\/p:bodyStyle>/, master),
  });
  const [first] = await opened(source);
  assert.equal(first.text, 'Top\n  • Sub own');
  assert.equal(first.fontSize, 28);
  assert.deepEqual(slices(first), [['  • Sub', { fontSize: 16, color: '#00AA00', italic: true }], [' own', { fontSize: 10, color: '#00AA00' }]]);
  assert.deepEqual(paragraphs(first), [['  • Sub own', { textAlign: 'right', spaceBefore: 6, bullet: '–' }]]);
  const bytes = await buildPptxFile(presentation([first]));
  assert.match(paragraphOf(await part(bytes), 'Sub'), /algn="r"[^>]*lvl="1"[\s\S]*<a:spcPts val="600"\/>[\s\S]*<a:buChar char="(–|&#x2013;)"/);
  const [again] = await opened(bytes);
  assert.deepEqual([again.text, again.textMarks, again.textParagraphs], [first.text, first.textMarks, first.textParagraphs]);
});

test('paragraphs keep alignment, line spacing, level, numbering and right to left', async () => {
  const body = `<a:p><a:pPr algn="l"/>${run('left')}</a:p>`
    + `<a:p><a:pPr algn="ctr"><a:lnSpc><a:spcPct val="150000"/></a:lnSpc><a:spcAft><a:spcPts val="1200"/></a:spcAft></a:pPr>${run('middle')}</a:p>`
    + `<a:p><a:pPr lvl="2"/>${run('deep')}</a:p>`
    + `<a:p><a:pPr><a:buAutoNum type="alphaLcParenR"/></a:pPr>${run('first')}</a:p><a:p><a:pPr><a:buAutoNum type="alphaLcParenR"/></a:pPr>${run('second')}</a:p>`
    + `<a:p><a:pPr algn="r" rtl="1"/>${run('مرحبا ')}${run('أحمر', '', solid('FF0000'))}</a:p>`;
  const [first] = await opened(await deck(box(body)));
  assert.equal(first.text, 'left\nmiddle\ndeep\na) first\nb) second\nمرحبا أحمر');
  assert.deepEqual(paragraphs(first), [
    ['middle', { textAlign: 'center', lineHeight: 1.8, spaceAfter: 12 }],
    ['deep', { indentLevel: 2 }],
    ['a) first', { number: { type: 'alphaLcParenR', start: 1 } }],
    ['b) second', { number: { type: 'alphaLcParenR', start: 1 } }],
    ['مرحبا أحمر', { textAlign: 'right', rtl: true }],
  ]);
  assert.deepEqual(slices(first), [['أحمر', { color: '#FF0000' }]]);
  const html = shown(first);
  assert.match(html, /<div[^>]*style="[^"]*text-align:center[^"]*line-height:1\.8[^"]*"[^>]*>middle/);
  assert.match(html, /<div[^>]*dir="rtl"[^>]*>مرحبا <span style="color:#FF0000">أحمر/);
  assert.match(textMarkup(first, 0, []), /<div[^>]*dir="rtl"[^>]*>/);
  const bytes = await buildPptxFile(presentation([first]));
  const xml = await part(bytes);
  assert.match(paragraphOf(xml, 'middle'), /algn="ctr"[\s\S]*<a:spcPct val="150000"\/>[\s\S]*<a:spcAft><a:spcPts val="1200"/);
  assert.match(paragraphOf(xml, 'deep'), /lvl="2"/);
  assert.doesNotMatch(paragraphOf(xml, 'deep'), /marL="0"/);
  assert.match(paragraphOf(xml, 'second'), /<a:buAutoNum type="alphaLcParenR" startAt="1"/);
  assert.match(paragraphOf(xml, 'مرحبا '), /rtl="1"[\s\S]*algn="r"[\s\S]*FF0000/);
  const [again] = await opened(bytes);
  assert.deepEqual([again.text, again.textMarks, again.textParagraphs], [first.text, first.textMarks, first.textParagraphs]);
});

test('line breaks, fields and links overlapping coloured runs stay on their own characters', async () => {
  const link = '<a:hlinkClick r:id="rIdL"/>';
  const body = `<a:p>${run('a ')}${run('red', '', solid('FF0000'))}<a:br/>${run('see ')}${run('li', '', solid('00AA00') + link)}${run('nk', ' b="1"', solid('0000FF') + link)} <a:fld id="{1}" type="slidenum"><a:rPr lang="en-US">${solid('FF00FF')}</a:rPr><a:t>9</a:t></a:fld></a:p>`;
  const [first] = await opened(await deck(box(body), `<Relationship Id="rIdL" Type="${REL}/hyperlink" Target="https://a.vn/" TargetMode="External"/>`));
  assert.equal(first.text, 'a red\nsee link1');
  assert.deepEqual(slices(first), [['red', { color: '#FF0000' }], ['nk', { bold: true }], ['1', { color: '#FF00FF' }]]);
  const xml = await saved(first);
  assert.match(runOf(xml, 'red'), /FF0000/);
  assert.match(runOf(xml, 'nk'), /b="1"[\s\S]*0000FF[\s\S]*hlinkClick/);
  assert.doesNotMatch(runOf(xml, 'li'), /b="1"/);
  const over = text({ text: 'go to red site', color: '#000000', textLinks: [{ start: 3, text: 'to red', url: 'https://a.vn/' }], textMarks: [{ start: 6, text: 'red site', color: '#FF0000', bold: true }] });
  const mixed = await saved(over);
  assert.match(runOf(mixed, 'red'), /b="1"[\s\S]*FF0000[\s\S]*hlinkClick/);
  assert.match(runOf(mixed, ' site'), /b="1"[\s\S]*FF0000/);
  assert.doesNotMatch(runOf(mixed, ' site'), /hlinkClick/);
  assert.match(shown(over), /<span style="[^"]*font-weight:bold[^"]*text-decoration:underline[^"]*">red<\/span>/);
});

test('ranges follow typing, deleting and pasting the way PowerPoint does', () => {
  const at = (el: SlideElement, value: string) => slices(patched(el, { text: value }));
  const red = (value: string) => [[value, { color: '#FF0000' }]];
  assert.deepEqual(at(word(), 'one new red word'), red('red'));
  assert.deepEqual(at(word(), 'one reXd word'), red('reXd'));
  assert.deepEqual(at(word(), 'one redder word'), red('redder'));
  assert.deepEqual(at(word(), 'one r word'), red('r'));
  assert.deepEqual(at(word(), 'one  word'), []);
  assert.deepEqual(at(word(), 'one blue word'), red('blue'));
  assert.deepEqual(at(word(), 'Big one red word here'), red('red'));
  assert.deepEqual(at(word({ text: 'red word', textMarks: [{ ...RED, start: 0 }] }), 'Xred word'), red('Xred'));
  assert.deepEqual(at(word(), 'one re\nd word'), red('re\nd'));
  const centred = text({ text: 'a\nbb\nc', textParagraphs: [{ start: 2, text: 'bb', textAlign: 'center' }] });
  const lines = (value: string) => paragraphs(patched(centred, { text: value }));
  const center = { textAlign: 'center' };
  assert.deepEqual(lines('a\nXbb\nc'), [['Xbb', center]]);
  assert.deepEqual(lines('a\nb\nb\nc'), [['b', center], ['b', center]]);
  assert.deepEqual(lines('a\nbb\nnew\nc'), [['bb', center], ['new', center]]);
  assert.deepEqual(lines('abb\nc'), []);
  assert.deepEqual([...lineFormats({ ...centred, textParagraphs: [{ start: 2, text: 'bb\nc', textAlign: 'center' }] }).keys()], [2, 5]);
  const linked = [{ start: 4, text: 'red', url: 'https://a.vn/' }] as never;
  assert.deepEqual(updateTextMarks('one red word', 'one red and word', linked), linked);
  assert.equal(updateTextMarks('one red word', 'one rXed word', linked)[0].text, 'rXed');
  const emptied = patched(centred, { text: 'a\n\nc' });
  assert.deepEqual(paragraphs(patched(emptied, { text: 'a\nz\nc' })), [['z', center]]);
});

test('find and replace, mail merge and the draft text keep the ranges', () => {
  const slide = presentation([word()]).slides[0];
  assert.deepEqual(slices(replaceInSlides([slide], 'one', 'number one', false).slides[0].elements[0]), [['red', { color: '#FF0000' }]]);
  const both = word({ text: '{{a}} red {{b}}', textMarks: [{ ...RED, start: 6 }] });
  const merged = buildMergedSlides({ ...slide, elements: [both] }, { headers: ['a', 'b'], records: [{ a: 'Lan', b: 'Huế' }] } as never, 'x');
  assert.equal(merged[0].elements[0].text, 'Lan red Huế');
  assert.deepEqual(slices(merged[0].elements[0]), [['red', { color: '#FF0000' }]]);
  assert.deepEqual(slices(patched(word(), { text: '00ne red w00rd' })), [['red', { color: '#FF0000' }]]);
  const draft = withDraftText(slide, { elementId: 'e1', text: 'one very red word' }).elements[0];
  assert.deepEqual(slices(draft), [['red', { color: '#FF0000' }]]);
  const ranges = { textMarks: [{ start: 0, text: 'x', bold: true }] };
  assert.deepEqual(withPendingText(presentation([word()]), { elementId: 'e1', text: 'x', ranges }).slides[0].elements[0].textMarks, ranges.textMarks);
});

test('a style given to the whole box replaces it in every range and leaves the rest', () => {
  const el = word({ textMarks: [{ ...RED, bold: true, underline: true, fontSize: 30 }, { start: 8, text: 'word', baseline: 30 }], textParagraphs: [{ start: 0, text: 'one red word', textAlign: 'center', lineHeight: 2 }] });
  assert.deepEqual(slices(patched(el, { color: '#00FF00' }))[0], ['red', { bold: true, underline: true, fontSize: 30 }]);
  assert.deepEqual(slices(patched(el, { fontSize: 12, fontWeight: 'normal' }))[0], ['red', { color: '#FF0000', underline: true }]);
  assert.deepEqual(slices(patched(el, { textDecoration: 'none' }))[0], ['red', { color: '#FF0000', bold: true, fontSize: 30 }]);
  assert.deepEqual(paragraphs(patched(el, { textAlign: 'right' })), [['one red word', { lineHeight: 2 }]]);
  assert.deepEqual(patched(el, { x: 50 }).textMarks, el.textMarks);
  const cleared = patched(el, clearTextFormatting(el));
  assert.deepEqual(cleared.textMarks ?? [], []);
  assert.deepEqual(cleared.textParagraphs, el.textParagraphs);
  assert.deepEqual(slices(resetSlideElements([word()], [text({ color: '#333333', fontSize: 20 })])[0]), []);
  const [from, to] = Object.values(SLIDE_THEMES);
  const themed = remapElementTheme(word({ textMarks: [{ ...RED, color: from.primaryColor, fontFamily: from.bodyFont }] }), from, to);
  assert.deepEqual([themed.textMarks![0].color, themed.textMarks![0].fontFamily], [to.primaryColor, to.bodyFont]);
  const fonts = replaceFontInSlides([{ ...presentation([word({ fontFamily: 'Arial', textMarks: [{ ...RED, fontFamily: 'Georgia' }] })]).slides[0] }] as SlideData[], (family) => family ?? '', 'Georgia', 'Verdana');
  assert.deepEqual([fonts.count, fonts.slides[0].elements[0].fontFamily, fonts.slides[0].elements[0].textMarks![0].fontFamily], [1, 'Arial', "'Verdana', sans-serif"]);
  const dim = (id: string, order: number, extra = {}) => ({ id, type: 'fade', category: 'entrance', duration: 0.5, delay: 0, trigger: 'on-click', order, ...extra });
  const played = [word({ animations: [dim('a', 1, { afterAnimation: 'dim', dimColor: '#999999' })] as never }), text({ id: 'e2', text: 'b', animations: [dim('b', 2)] as never })];
  const [dimmed] = dimPlayedElements(played, buildAnimationTimeline(played), 2, true);
  assert.equal(dimmed.color, '#999999');
  assert.deepEqual(slices(dimmed), []);
});

test('old and damaged data opens and saves without ranges', async () => {
  const before = await saved(text({ text: 'a2', bulletStyle: 'disc' }));
  const damaged = text({ text: 'a2', bulletStyle: 'disc', textMarks: [{ start: 1, text: 'x', color: '#FF0000' }, null, { start: 0, text: 'a', fontSize: -4, color: 5, bold: 'yes', highlight: {} }] as never, textParagraphs: [null, { start: 0, text: 'stale', textAlign: 'center' }, { start: 0, text: 'a2', textAlign: 'x', lineHeight: 'a', number: 'b', bullet: '<x>', spaceBefore: -1 }] as never });
  assert.equal(await saved(damaged), before);
  assert.doesNotThrow(() => shown(damaged));
  assert.doesNotMatch(textMarkup(damaged, 0, []), /FF0000|center/);
});

test('a gradient box keeps the colour of its solid run', async () => {
  const xml = await saved(word({ textGradient: 'linear-gradient(90deg,#F97316,#7C3AED)' }));
  assert.match(runOf(xml, 'one '), /gradFill/);
  assert.match(runOf(xml, 'red'), /<a:solidFill><a:srgbClr val="FF0000"/);
  assert.doesNotMatch(runOf(xml, 'red'), /gradFill/);
});

test('shape text with mixed runs keeps its own default weight and centre', async () => {
  const body = `<a:p><a:pPr algn="ctr"/>${run('one ', '', solid('000000'))}${run('red', '', solid('FF0000'))}</a:p><a:p><a:pPr algn="r"/>${run('two', '', solid('000000'))}</a:p>`;
  const [first] = await opened(await deck(box(body, { txBox: '', spPr: solid('EEEEEE') })));
  assert.equal(first.type, 'shape');
  assert.deepEqual(slices(first), [['red', { color: '#FF0000' }]]);
  assert.deepEqual(paragraphs(first), [['two', { textAlign: 'right' }]]);
  const xml = await saved({ ...first, fontWeight: undefined });
  assert.match(runOf(xml, 'red'), /b="1"[\s\S]*FF0000/);
});
