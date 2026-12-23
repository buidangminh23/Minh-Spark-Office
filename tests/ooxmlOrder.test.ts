import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import { orderOfficeFile, orderPart } from '../src/lib/ooxmlOrder';

describe('package parts follow the schema order', () => {
  it('sorts paragraph and run properties, including nested ones', () => {
    const xml = '<w:p><w:pPr><w:jc w:val="left"/><w:rPr><w:sz w:val="24"/><w:b/></w:rPr><w:pStyle w:val="A"/></w:pPr><w:r><w:rPr><w:rStyle w:val="Old"/><w:i/><w:rStyle w:val="New"/></w:rPr><w:t>a &lt; b</w:t></w:r></w:p>';
    assert.equal(orderPart('word/document.xml', xml), '<w:p><w:pPr><w:pStyle w:val="A"/><w:jc w:val="left"/><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:pPr><w:r><w:rPr><w:rStyle w:val="New"/><w:i/></w:rPr><w:t>a &lt; b</w:t></w:r></w:p>');
  });

  it('keeps one of each property', () => {
    assert.equal(orderPart('word/styles.xml', '<w:rPr><w:sz w:val="24"/><w:sz w:val="26"/><w:szCs w:val="24"/></w:rPr>'), '<w:rPr><w:sz w:val="26"/><w:szCs w:val="24"/></w:rPr>');
  });

  it('sorts list levels and completes shading', () => {
    assert.equal(orderPart('word/numbering.xml', '<w:lvl><w:start w:val="1"/><w:pStyle w:val="H"/><w:numFmt w:val="none"/></w:lvl>'), '<w:lvl><w:start w:val="1"/><w:numFmt w:val="none"/><w:pStyle w:val="H"/></w:lvl>');
    assert.equal(orderPart('word/document.xml', '<w:tcPr><w:shd w:color="auto" w:fill="FFFF00"/><w:shd w:fill="FF0000" w:val="solid"/></w:tcPr>'), '<w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/><w:shd w:fill="FF0000" w:val="solid"/></w:tcPr>');
  });

  it('sorts workbook fonts and presentation lists', () => {
    assert.equal(orderPart('xl/styles.xml', '<fonts><font><color theme="1"/><family val="2"/><sz val="11"/><name val="Calibri"/><strike/></font></fonts>'), '<fonts><font><strike/><sz val="11"/><color theme="1"/><name val="Calibri"/><family val="2"/></font></fonts>');
    assert.equal(orderPart('ppt/presentation.xml', '<p:presentation><p:sldMasterIdLst/><p:sldIdLst><p:sldId id="256"/></p:sldIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId9"/></p:notesMasterIdLst><p:sldSz cx="1"/></p:presentation>'), '<p:presentation><p:sldMasterIdLst/><p:notesMasterIdLst><p:notesMasterId r:id="rId9"/></p:notesMasterIdLst><p:sldIdLst><p:sldId id="256"/></p:sldIdLst><p:sldSz cx="1"/></p:presentation>');
  });

  it('leaves unknown children, comments, malformed parts and other files alone', () => {
    for (const xml of [
      '<w:rPr><w:sz w:val="1"/><mc:AlternateContent/><w:b/></w:rPr>',
      '<w:rPr><w:sz w:val="1"/><!-- <w:b/> --><w:b/></w:rPr>',
      '<w:rPr><w:sz w:val="1"/><w:b/>',
      '<w:rPr><w:b/><w:sz w:val="a>b"/></w:rPr>',
    ]) assert.equal(orderPart('word/document.xml', xml), xml);
    const xml = '<w:rPr><w:sz/><w:b/></w:rPr>';
    assert.equal(orderPart('customXml/item1.xml', xml), xml);
  });

  it('returns the same blob when nothing changes', async () => {
    const zip = new JSZip().file('xl/styles.xml', '<fonts><font><sz val="1"/><name val="A"/></font></fonts>');
    const blob = await zip.generateAsync({ type: 'blob' });
    assert.equal(await orderOfficeFile(blob), blob);
  });
});
