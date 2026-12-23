import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { importFromPptx } from '../src/lib/pptxImport.ts';
import { buildPptxFile } from '../src/lib/pptxExport.ts';
import type { SlideElement } from '../src/lib/slideTypes.ts';

const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"';
const EMU_W = 12192000;
const EMU_H = 6858000;

async function pptxWith(slideBody: string, options: { slideAttrs?: string; layoutAttrs?: string; layoutShapes?: string; slideTail?: string; extraParts?: Record<string, string>; slideRels?: string; layoutTail?: string } = {}) {
  const zip = new JSZip();
  const rels = (items: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/></Types>');
  zip.file('_rels/.rels', rels('<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>'));
  zip.file('ppt/presentation.xml', `<?xml version="1.0"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId2"/></p:sldIdLst><p:sldSz cx="${EMU_W}" cy="${EMU_H}"/></p:presentation>`);
  zip.file('ppt/_rels/presentation.xml.rels', rels('<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>'));
  zip.file('ppt/theme/theme1.xml', `<?xml version="1.0"?><a:theme ${NS}><a:themeElements><a:clrScheme name="t"><a:dk1><a:srgbClr val="111111"/></a:dk1><a:lt1><a:srgbClr val="FEFEFE"/></a:lt1><a:dk2><a:srgbClr val="222222"/></a:dk2><a:lt2><a:srgbClr val="EEEEEE"/></a:lt2><a:accent1><a:srgbClr val="FF0000"/></a:accent1></a:clrScheme><a:fontScheme name="f"><a:majorFont><a:latin typeface="Major"/></a:majorFont><a:minorFont><a:latin typeface="Minor"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`);
  zip.file('ppt/slideMasters/slideMaster1.xml', `<?xml version="1.0"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgPr><a:solidFill><a:schemeClr val="bg1"/></a:solidFill></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Logo"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000000" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="00FF00"/></a:solidFill></p:spPr></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent1" accent3="accent1" accent4="accent1" accent5="accent1" accent6="accent1" hlink="accent1" folHlink="accent1"/><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>`);
  zip.file('ppt/slideMasters/_rels/slideMaster1.xml.rels', rels('<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>'));
  zip.file('ppt/slideLayouts/slideLayout1.xml', `<?xml version="1.0"?><p:sldLayout ${NS} ${options.layoutAttrs ?? ''}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${options.layoutShapes ?? ''}</p:spTree></p:cSld>${options.layoutTail ?? ''}</p:sldLayout>`);
  zip.file('ppt/slideLayouts/_rels/slideLayout1.xml.rels', rels('<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>'));
  zip.file('ppt/slides/slide1.xml', `<?xml version="1.0"?><p:sld ${NS} ${options.slideAttrs ?? ''}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${slideBody}</p:spTree></p:cSld>${options.slideTail ?? ''}</p:sld>`);
  zip.file('ppt/slides/_rels/slide1.xml.rels', rels(`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${options.slideRels ?? ''}`));
  const png = Buffer.from(PIXEL.split(',')[1], 'base64');
  zip.file('ppt/media/image1.png', png);
  for (const [name, content] of Object.entries(options.extraParts ?? {})) zip.file(name, content);
  return zip.generateAsync({ type: 'arraybuffer' });
}

const near = (actual: number | undefined, expected: number, tolerance = 0.3) => {
  assert.ok(actual !== undefined && Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);
};

const picture = (xfrm: string, srcRect: string) => `<p:pic><p:nvPicPr><p:cNvPr id="5" name="Pic"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/>${srcRect}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
const IMAGE_REL = '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/>';
const xfrmAt = (x: number, y: number, cx: number, cy: number, attrs = '') => `<a:xfrm${attrs}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;

test('a cropped picture keeps the cropped part visible instead of stretching the whole image into the frame', async () => {
  const buffer = await pptxWith(picture(xfrmAt(EMU_W * 0.2, EMU_H * 0.2, EMU_W * 0.4, EMU_H * 0.3), '<a:srcRect l="25000" t="10000" r="25000" b="0"/>'), { slideRels: IMAGE_REL });
  const [image] = (await importFromPptx(buffer, 'crop.pptx')).slides[0].elements.filter((item) => item.type === 'image');
  assert.deepEqual(image.crop, { top: 10, right: 25, bottom: 0, left: 25 });
  near(image.width, 80);
  near(image.height, (30 / 0.9));
  near(image.x, 20 - 25 * 0.8);
  near(image.y, 20 - 10 * (30 / 0.9) / 100);
});

test('picture cropping survives import then export of the same slide', async () => {
  const buffer = await pptxWith(picture(xfrmAt(EMU_W * 0.2, EMU_H * 0.2, EMU_W * 0.4, EMU_H * 0.3), '<a:srcRect l="25000" t="10000" r="25000" b="0"/>'), { slideRels: IMAGE_REL });
  const imported = await importFromPptx(buffer, 'crop.pptx');
  const exported = await JSZip.loadAsync(await buildPptxFile(imported));
  const xml = await exported.file('ppt/slides/slide1.xml')!.async('string');
  const rect = /<a:srcRect l="(\d+)" r="(\d+)" t="(\d+)" b="(\d+)"\/>/.exec(xml)!;
  assert.deepEqual(rect.slice(1).map(Number), [25000, 25000, 10000, 0]);
  const frame = /<p:pic>[\s\S]*?<a:off x="(\d+)" y="(\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(xml)!;
  assert.ok(Math.abs(Number(frame[1]) - EMU_W * 0.2) < 20000);
  assert.ok(Math.abs(Number(frame[3]) - EMU_W * 0.4) < 20000);
  assert.ok(Math.abs(Number(frame[4]) - EMU_H * 0.3) < 20000);
});

test('a picture without a source rectangle is imported without a crop', async () => {
  const buffer = await pptxWith(picture(xfrmAt(1000000, 1000000, 2000000, 1000000), ''), { slideRels: IMAGE_REL });
  const [image] = (await importFromPptx(buffer, 'plain.pptx')).slides[0].elements.filter((item) => item.type === 'image');
  assert.equal(image.crop, undefined);
});


const layoutBadge = '<p:sp><p:nvSpPr><p:cNvPr id="9" name="Badge"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="100000" y="100000"/><a:ext cx="500000" cy="500000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></p:spPr></p:sp>';
const textBox = (color: string) => `<p:sp><p:nvSpPr><p:cNvPr id="4" name="T"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="3000000" cy="800000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"><a:solidFill><a:schemeClr val="${color}"/></a:solidFill></a:rPr><a:t>Hello</a:t></a:r></a:p></p:txBody></p:sp>`;

test('hiding background graphics on a slide removes the layout and master shapes', async () => {
  const shown = await importFromPptx(await pptxWith(textBox('tx1'), { layoutShapes: layoutBadge }), 'a.pptx');
  assert.equal(shown.slides[0].elements.length, 3);
  const hidden = await importFromPptx(await pptxWith(textBox('tx1'), { layoutShapes: layoutBadge, slideAttrs: 'showMasterSp="0"' }), 'a.pptx');
  assert.deepEqual(hidden.slides[0].elements.map((item) => item.type), ['text']);
});

test('layout and slide colour map overrides decide which theme colour a scheme colour resolves to', async () => {
  const override = '<p:clrMapOvr><a:overrideClrMapping bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent1" accent3="accent1" accent4="accent1" accent5="accent1" accent6="accent1" hlink="accent1" folHlink="accent1"/></p:clrMapOvr>';
  const plain = await importFromPptx(await pptxWith(textBox('tx1')), 'a.pptx');
  assert.equal(plain.slides[0].elements.find((item) => item.type === 'text')!.color, '#111111');
  const onLayout = await importFromPptx(await pptxWith(textBox('tx1'), { layoutTail: override, slideTail: '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>' }), 'a.pptx');
  assert.equal(onLayout.slides[0].elements.find((item) => item.type === 'text')!.color, '#FEFEFE');
  const onSlide = await importFromPptx(await pptxWith(textBox('tx1'), { slideTail: override }), 'a.pptx');
  assert.equal(onSlide.slides[0].elements.find((item) => item.type === 'text')!.color, '#FEFEFE');
});

test('chart points keep their positions when the cache leaves blank cells out', async () => {
  const chart = `<?xml version="1.0"?><c:chartSpace ${NS}><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:f>S!B1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Doanh thu</c:v></c:pt></c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:f>S!A2:A5</c:f><c:strCache><c:ptCount val="4"/><c:pt idx="0"><c:v>Q1</c:v></c:pt><c:pt idx="1"><c:v>Q2</c:v></c:pt><c:pt idx="2"><c:v>Q3</c:v></c:pt><c:pt idx="3"><c:v>Q4</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>S!B2:B5</c:f><c:numCache><c:ptCount val="4"/><c:pt idx="0"><c:v>1</c:v></c:pt><c:pt idx="1"><c:v>2</c:v></c:pt><c:pt idx="3"><c:v>4</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
  const frame = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="6" name="Chart"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="4000000" cy="3000000"/></p:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId7"/></a:graphicData></a:graphic></p:graphicFrame>`;
  const buffer = await pptxWith(frame, {
    slideRels: '<Relationship Id="rId7" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart1.xml"/>',
    extraParts: { 'ppt/charts/chart1.xml': chart },
  });
  const element = (await importFromPptx(buffer, 'c.pptx')).slides[0].elements.find((item) => item.type === 'chart')!;
  assert.deepEqual(element.chartCategories, ['Q1', 'Q2', 'Q3', 'Q4']);
  assert.deepEqual(element.chartSeries![0].values, [1, 2, 0, 4]);
  assert.equal(element.chartSeries![0].name, 'Doanh thu');
});

const group = (grpXfrm: string, children: string) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="G"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${grpXfrm}</p:grpSpPr>${children}</p:grpSp>`;
const rect = (x: number, y: number, cx: number, cy: number, attrs = '') => `<p:sp><p:nvSpPr><p:cNvPr id="${21 + x}" name="R"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm${attrs}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>`;
const groupXfrm = (x: number, y: number, cx: number, cy: number, attrs: string) => `<a:xfrm${attrs}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/><a:chOff x="${x}" y="${y}"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm>`;

test('a rotated group turns its children around the group centre', async () => {
  const body = group(groupXfrm(2000000, 2000000, 4000000, 1000000, ' rot="5400000"'), rect(2000000, 2000000, 1000000, 1000000) + rect(5000000, 2000000, 1000000, 1000000));
  const slide = (await importFromPptx(await pptxWith(body), 'g.pptx')).slides[0];
  const shapes = slide.elements.filter((item) => item.type === 'shape' && item.groupId);
  assert.equal(shapes.length, 2);
  const centre = (item: SlideElement) => ({ x: ((item.x + item.width / 2) / 100) * EMU_W, y: ((item.y + item.height / 2) / 100) * EMU_H });
  const first = centre(shapes[0]);
  const second = centre(shapes[1]);
  assert.ok(Math.abs(first.x - 4000000) < 40000 && Math.abs(first.y - 1000000) < 40000, JSON.stringify(first));
  assert.ok(Math.abs(second.x - 4000000) < 40000 && Math.abs(second.y - 4000000 + 0) < 40000 + 0, JSON.stringify(second));
  for (const item of shapes) assert.equal(item.rotation, 90);
});

test('a flipped group mirrors the position and orientation of its children', async () => {
  const body = group(groupXfrm(1000000, 1000000, 4000000, 1000000, ' flipH="1"'), rect(1000000, 1000000, 1000000, 1000000, ' rot="1800000"'));
  const [child] = (await importFromPptx(await pptxWith(body), 'g.pptx')).slides[0].elements.filter((item) => item.groupId);
  const centreX = ((child.x + child.width / 2) / 100) * EMU_W;
  assert.ok(Math.abs(centreX - 4500000) < 40000, String(centreX));
  assert.equal(child.flipH, true);
  assert.equal(child.rotation, 330);
});

test('an unrotated group still scales its children from the child offset', async () => {
  const body = group('<a:xfrm><a:off x="1000000" y="1000000"/><a:ext cx="4000000" cy="2000000"/><a:chOff x="0" y="0"/><a:chExt cx="2000000" cy="1000000"/></a:xfrm>', rect(1000000, 500000, 500000, 500000));
  const [child] = (await importFromPptx(await pptxWith(body), 'g.pptx')).slides[0].elements.filter((item) => item.groupId);
  near((child.x / 100) * EMU_W, 3000000, 20000);
  near((child.y / 100) * EMU_H, 2000000, 20000);
  near((child.width / 100) * EMU_W, 1000000, 20000);
});
