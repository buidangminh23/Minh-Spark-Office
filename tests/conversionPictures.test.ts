import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { applyPictureLooks, lostPicturesWarning, paintPicture, pictureGeometry, type PictureLook } from '../src/lib/conversionPictures.ts';
import { picturePainter } from '../src/lib/conversionMetafiles.ts';
import { readSlideOutline } from '../src/lib/slideConversionOutline.ts';
import { readSheetObjects } from '../src/lib/formButtons.ts';

Object.assign(globalThis, { DOMParser, XMLSerializer });

const SPACES = 'xmlns:a="urn:a" xmlns:pic="urn:pic" xmlns:xdr="urn:xdr" xmlns:p="urn:p" xmlns:v="urn:v" xmlns:r="urn:r"';
const picture = (prefix: string, crop: string, frame: string) => `<${prefix}:pic><${prefix}:blipFill><a:blip r:embed="rId1"><a:extLst><a:ext r:embed="rId9"/></a:extLst></a:blip>${crop}</${prefix}:blipFill><${prefix}:spPr><a:xfrm ${frame}><a:ext cx="400" cy="200"/></a:xfrm></${prefix}:spPr></${prefix}:pic>`;

function packageOf(part: string, body: string) {
  const zip = new JSZip();
  zip.file(part, `<root ${SPACES}>${body}</root>`);
  zip.file(part.replace(/([^/]+)$/, '_rels/$1.rels'), '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="x/image" Target="../media/image1.png"/></Relationships>');
  zip.file(`${part.split('/')[0]}/media/image1.png`, 'FULL');
  return zip;
}

const recorder = () => {
  const looks: PictureLook[] = [];
  return { looks, paint: async (_: unknown, look: PictureLook) => { looks.push(look); return { bytes: new TextEncoder().encode('CUT'), mime: 'image/png' }; } };
};
const plain = { left: 0, top: 0, right: 0, bottom: 0, rotate: 0, flipH: false, flipV: false };

test('cropped, turned and flipped drawings are redrawn before reading', async () => {
  const zip = packageOf('word/x/document.xml', picture('pic', '<a:srcRect l="50000" b="-2000"/>', 'rot="5400000" flipH="1"') + picture('pic', '<a:srcRect/>', 'rot="0"') + picture('pic', '<a:srcRect l="50000" b="-2000"/>', 'rot="5400000" flipH="1"'));
  const { looks, paint } = recorder();
  assert.deepEqual(await applyPictureLooks(zip, 'word/x/document.xml', paint), { changed: true, lost: 0 });
  assert.deepEqual(looks, [{ ...plain, left: 0.5, rotate: 90, flipH: true, aspect: 0.5 }]);
  const xml = await zip.file('word/x/document.xml')!.async('string');
  assert.deepEqual([...xml.matchAll(/<a:blip r:embed="([^"]+)"/g)].map(([, id]) => id), ['office23Picture1', 'rId1', 'office23Picture1']);
  assert.doesNotMatch(xml, /srcRect l=|rot="5400000"|flipH/);
  const target = /Id="office23Picture1"[^>]*Target="\/([^"]+)"/.exec(await zip.file('word/x/_rels/document.xml.rels')!.async('string'))![1];
  assert.equal(await zip.file(target)!.async('string'), 'CUT');
});

test('VML crops and turns are read in both notations', async () => {
  const zip = packageOf('word/document.xml', '<v:shape style="width:9pt;rotation:-90;flip:y"><v:imagedata r:id="rId1" cropleft="32768f" croptop=".25"/></v:shape>');
  const { looks, paint } = recorder();
  await zip.file('word/_rels/document.xml.rels', (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace('../media', 'media'));
  await applyPictureLooks(zip, 'word/document.xml', paint);
  assert.deepEqual(looks, [{ ...plain, left: 0.5, top: 0.25, rotate: 270, flipV: true }]);
  assert.match(await zip.file('word/document.xml')!.async('string'), /style="width:9pt;*"><v:imagedata r:id="office23Picture1"\/>/);
});

test('a picture that cannot be redrawn is left out and counted', async () => {
  const zip = packageOf('ppt/slides/slide1.xml', picture('p', '<a:srcRect r="10%"/>', ''));
  assert.deepEqual(await applyPictureLooks(zip, 'ppt/slides/slide1.xml', async () => { throw new Error('broken'); }), { changed: true, lost: 1 });
  assert.doesNotMatch(await zip.file('ppt/slides/slide1.xml')!.async('string'), /rId1/);
  assert.equal(lostPicturesWarning(1).length, 1);
});

test('turned worksheet pictures keep their displayed frame', async () => {
  const anchor = `<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="3810000" cy="1905000"/>${picture('xdr', '', 'rot="5400000"').replace('cx="400" cy="200"', 'cx="3810000" cy="1905000"')}</xdr:oneCellAnchor>`;
  const zip = packageOf('xl/drawings/drawing1.xml', anchor);
  await applyPictureLooks(zip, 'xl/drawings/drawing1.xml', recorder().paint);
  zip.file('xl/worksheets/_rels/sheet1.xml.rels', '<Relationships><Relationship Id="d" Type="x/drawing" Target="../drawings/drawing1.xml"/></Relationships>');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet><drawing r:id="d"/></worksheet>');
  const { objects, images } = await readSheetObjects(zip, ['xl/worksheets/sheet1.xml']);
  assert.deepEqual(objects[0].map(({ size }) => size), [{ width: 200, height: 400 }]);
  assert.equal(images[objects[0][0].image!], `data:image/png;base64,${btoa('CUT')}`);
});

test('the slide outline paints the crop and turn on the canvas', async () => {
  const zip = packageOf('ppt/slides/slide1.xml', `<p:cSld><p:spTree>${picture('p', '<a:srcRect l="50000"/>', 'rot="10800000"')}</p:spTree></p:cSld>`);
  zip.file('ppt/presentation.xml', '<p:presentation xmlns:p="urn:p" xmlns:r="urn:r"><p:sldIdLst><p:sldId r:id="a"/></p:sldIdLst></p:presentation>');
  zip.file('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/></Relationships>');
  const calls: unknown[][] = [];
  const context = { translate() {}, rotate: (angle: number) => calls.push(['rotate', angle]), scale() {}, drawImage: (_: unknown, ...area: number[]) => calls.push(area) };
  const saved = { document: Reflect.get(globalThis, 'document'), createImageBitmap: Reflect.get(globalThis, 'createImageBitmap') };
  Object.assign(globalThis, {
    createImageBitmap: async () => ({ width: 200, height: 100, close() {} }),
    document: { createElement: () => ({ width: 0, height: 0, getContext: () => context, toBlob: (done: (blob: Blob) => void) => done(new Blob(['CUT'])) }) },
  });
  try {
    const { content } = await readSlideOutline(zip, {});
    assert.deepEqual(content!.filter((node) => node.type === 'image').map((node) => node.attrs!.src), [`data:image/png;base64,${btoa('CUT')}`]);
    assert.deepEqual(calls, [['rotate', Math.PI], [100, 0, 100, 100, -50, -50, 100, 100]]);
  } finally { Object.assign(globalThis, saved); }
});

test('redrawn pictures stay within canvas limits and keep the displayed shape', () => {
  const turned = pictureGeometry(400, 200, { ...plain, rotate: 90 });
  assert.deepEqual([turned.width, turned.height], [200, 400]);
  const tilted = pictureGeometry(400, 400, { ...plain, rotate: 45, aspect: 0.5 });
  assert.deepEqual([tilted.width, tilted.height], [424, 424]);
  const huge = pictureGeometry(30_000, 20_000, { ...plain, left: 0.1 });
  assert.ok(huge.width <= 8_192 && huge.width * huge.height <= 40_100_000);
});

const grouped = (frame: string, inner: string) => `<p:grpSp><p:grpSpPr><a:xfrm ${frame}><a:ext cx="800" cy="200"/><a:chExt cx="400" cy="200"/></a:xfrm></p:grpSpPr>${inner}</p:grpSp>`;
const filled = (fill: string, frame = '', settings = '') => `<p:sp><p:spPr><a:xfrm ${frame}><a:ext cx="952500" cy="476250"/></a:xfrm><a:blipFill ${settings}><a:blip r:embed="rId1"/>${fill}</a:blipFill></p:spPr></p:sp>`;
const looksOf = async (body: string) => {
  const { looks, paint } = recorder();
  await applyPictureLooks(packageOf('ppt/slides/slide1.xml', body), 'ppt/slides/slide1.xml', paint);
  return looks;
};

test('the turn and flip of whole groups reach the pictures inside', async () => {
  assert.deepEqual(await looksOf(grouped('rot="5400000"', picture('p', '', ''))), [{ ...plain, rotate: 90, aspect: 0.25 }]);
  assert.deepEqual(await looksOf(grouped('rot="3600000" flipH="1"', picture('p', '', 'rot="1800000"'))), [{ ...plain, rotate: 30, flipH: true, aspect: 0.25 }]);
  assert.deepEqual(await looksOf(grouped('flipV="1"', grouped('rot="16200000"', picture('p', '', 'flipV="1"')))), [{ ...plain, rotate: 90, aspect: 0.125 }]);
  const vml = '<v:group style="rotation:90"><v:shape style="width:20pt;height:10pt;flip:x"><v:imagedata r:id="rId1"/></v:shape></v:group>';
  assert.deepEqual(await looksOf(vml), [{ ...plain, rotate: 90, flipH: true, aspect: 0.5 }]);
});

test('crops, offsets and turns of picture fills are applied', async () => {
  const stretch = (sides: string) => `<a:stretch><a:fillRect ${sides}/></a:stretch>`;
  assert.deepEqual(await looksOf(filled(`<a:srcRect r="25000"/>${stretch('')}`, 'rot="10800000"')), [{ ...plain, right: 0.25, rotate: 180, aspect: 0.5 }]);
  assert.deepEqual(await looksOf(filled(`<a:srcRect l="50000"/>${stretch('l="-100000" t="10000"')}`)), [{ ...plain, left: 0.75, aspect: 0.5 }]);
  assert.deepEqual(await looksOf(filled(`<a:srcRect b="50000"/>${stretch('')}`, 'rot="5400000"', 'rotWithShape="0"')), [{ ...plain, bottom: 0.5, aspect: 0.5 }]);
  assert.deepEqual(await looksOf(filled(stretch('l="10000"'))), []);
});

test('a tiled fill larger than its shape is left out', async () => {
  const [look] = await looksOf(filled('<a:tile sx="50000" sy="50000"/>'));
  assert.deepEqual(look, { ...plain, aspect: 0.5, tile: { width: 200, height: 100 } });
  const saved = Reflect.get(globalThis, 'createImageBitmap');
  Object.assign(globalThis, { createImageBitmap: async () => ({ width: 300, height: 100, close() {} }) });
  try { await assert.rejects(paintPicture({ bytes: new Uint8Array(1), mime: 'image/png' }, look), /only a part/); }
  finally { Object.assign(globalThis, { createImageBitmap: saved }); }
});

test('cropped metafiles go through the engine and never come out whole', async () => {
  const metafile = async () => {
    const zip = packageOf('word/document.xml', picture('pic', '<a:srcRect l="50000"/>', ''));
    zip.file('word/_rels/document.xml.rels', (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace('../media/image1.png', 'media/image1.emf'));
    zip.file('word/media/image1.emf', 'EMF');
    return zip;
  };
  const pages: string[] = [];
  const layoutSession = { close() {}, render: async (file: File) => { pages.push(`${file.name} ${await file.text()}`); throw new Error('stop'); } };
  for (const options of [{}, { layoutSession }]) {
    const zip = await metafile();
    assert.deepEqual(await applyPictureLooks(zip, 'word/document.xml', picturePainter(options)), { changed: true, lost: 1 });
    assert.doesNotMatch(await zip.file('word/document.xml')!.async('string'), /rId1/);
  }
  assert.equal(pages.length, 1);
  assert.match(pages[0], /^anh\.fodp .*fo:page-width="20cm" fo:page-height="5\.000cm".*<office:binary-data>RU1G</s);
});

test('a lost picture with a drawn fallback is announced once', async () => {
  const body = `<mc:AlternateContent xmlns:mc="urn:mc"><mc:Choice>${picture('pic', '<a:srcRect l="50000"/>', '')}</mc:Choice><mc:Fallback><v:shape><v:imagedata r:id="rId1" cropleft=".5"/></v:shape></mc:Fallback></mc:AlternateContent>`;
  assert.equal((await applyPictureLooks(packageOf('ppt/slides/slide1.xml', body), 'ppt/slides/slide1.xml', async () => { throw new Error('broken'); })).lost, 1);
});
