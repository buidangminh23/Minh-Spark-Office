import type JSZip from 'jszip';
import { childrenOf, parseXml, path } from './miniXml';
import { ruleLosses, type RuleLosses } from './ruleLosses';
import { isScale, type BookRules } from './xlsxRuleModel';
import { worksheetPaths } from './xlsmPackage';

export async function xlsxSheets(zip: JSZip) {
  const names = childrenOf(path(parseXml(await zip.file('xl/workbook.xml')?.async('string') ?? ''), 'workbook', 'sheets'), 'sheet').map(({ attrs }) => attrs.name ?? '');
  return (await worksheetPaths(zip)).flatMap((sheet, index) => (sheet ? [{ path: sheet, name: names[index] ?? '' }] : []));
}

export async function readPackageRules(zip: JSZip, losses?: RuleLosses, locale = 'viVN'): Promise<BookRules> {
  if (zip.file('xl/workbook.bin')) return (await import('./xlsbRules')).readXlsbRules(zip, locale, losses);
  if (zip.file('xl/workbook.xml')) return (await import('./xlsxRuleModel')).readXlsxRules(zip, await xlsxSheets(zip), locale);
  return new Map();
}

export async function readFileRules(bytes: Uint8Array, losses?: RuleLosses): Promise<BookRules> {
  try {
    if (bytes[0] === 0xd0 && bytes[1] === 0xcf) return await (await import('./xlsEngineSource')).readXlsBookRules(bytes, losses);
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) return await readPackageRules(await (await import('./openOfficeZip')).openOfficeZip(Uint8Array.from(bytes).buffer), losses);
  } catch (error) {
    console.warn('Conditional formats and filters of the workbook could not be read:', error);
  }
  return new Map();
}

export async function writePackageRules(zip: JSZip, rules: BookRules) {
  await (await import('./xlsxRuleXml')).writeXlsxRules(zip, await xlsxSheets(zip), rules);
}

export async function carrySourceRules(bytes: Uint8Array<ArrayBuffer>, source: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const losses = ruleLosses();
  const rules = await readFileRules(source, losses);
  if (!rules.size) return bytes;
  const unread = new Set([...losses.rules].map((place) => place.slice(0, place.lastIndexOf('!'))));
  for (const [name, own] of rules) if (unread.has(name) && !own.blocks.some((block) => block.rules.some(isScale))) rules.set(name, { ...own, blocks: [] });
  try {
    const zip = await (await import('./openOfficeZip')).openOfficeZip(Uint8Array.from(bytes).buffer);
    await writePackageRules(zip, rules);
    return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) as Uint8Array<ArrayBuffer>;
  } catch (error) {
    console.warn('Conditional formats and filters could not be added to the workbook:', error);
    return bytes;
  }
}

export async function engineMissesRules(source: Uint8Array): Promise<boolean> {
  return [...(await readFileRules(source)).values()].some(({ blocks, filter }) => filter?.columns.length || blocks.some((block) => block.rules.some(isScale)));
}
