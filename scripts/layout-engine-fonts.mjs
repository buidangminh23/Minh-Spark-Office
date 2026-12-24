import { readFileSync } from 'node:fs';

const createFile = 'Module["FS_createDataFile"](this.name,null,byteArray,true,true,true);';
const FAMILIES = [
  ['Caladea', 'Gentium Book Basic'],
  ['Liberation Sans Narrow', 'Office 23 Narrow'],
];
const REMOVED_FONTS = /\/Caladea-[A-Za-z]+\.ttf$/;
const NARROW_FONTS = /\/LiberationSansNarrow-([A-Za-z]+)\.ttf$/;
const CONFIG_FILES = /\/(?:fc_local\.conf|30-metric-aliases\.conf|main\.xcd)$/;
const NARROW_STYLES = ['Regular', 'Bold', 'Italic', 'BoldItalic'];

export function narrowFonts() {
  return Object.fromEntries(NARROW_STYLES.map((style) => [style, readFileSync(new URL(`./fonts/Office23Narrow-${style}.ttf`, import.meta.url)).toString('base64')]));
}

export function useVietnameseFonts(name, bytes, fonts) {
  if (REMOVED_FONTS.test(name)) return null;
  const narrow = NARROW_FONTS.exec(name)?.[1];
  if (narrow) {
    if (!fonts[narrow]) throw new Error(`Missing narrow font ${narrow}`);
    return Uint8Array.from(atob(fonts[narrow]), (char) => char.charCodeAt(0));
  }
  if (!CONFIG_FILES.test(name)) return bytes;
  const key = (family) => family.toLowerCase().replaceAll(' ', '');
  const listed = Object.fromEntries(FAMILIES.map(([from, to]) => [key(from), key(to)]));
  let text = new TextDecoder().decode(bytes);
  for (const [from, to] of FAMILIES) text = text.replaceAll(`<family>${from}</family>`, `<family>${to}</family>`);
  const aliases = FAMILIES.map(([from, to]) => `<alias binding="same"><family>${from}</family><accept><family>${to}</family></accept></alias>`).join('');
  if (name.endsWith('/fc_local.conf')) text = text.replace('</fontconfig>', () => `${aliases}</fontconfig>`);
  text = text.replace(/(<prop oor:name="SubstFonts"><value>)([^<]*)/g, (_, start, names) => start + names.split(';').map((item) => listed[item] ?? item).join(';'));
  return new TextEncoder().encode(text);
}

export function patchLayoutEngineFonts(source, fonts = narrowFonts()) {
  if (source.split(createFile).length !== 2) throw new Error('Unexpected LibreOffice 2.3.1 package loader');
  const values = { FAMILIES: JSON.stringify(FAMILIES), REMOVED_FONTS, NARROW_FONTS, CONFIG_FILES, NARROW: JSON.stringify(fonts) };
  const helper = `var ${Object.entries(values).map(([name, value]) => `${name}=${value}`).join(',')};${useVietnameseFonts}`;
  return source.replace(createFile, () => `byteArray=(function(){${helper};return function(name,bytes){return useVietnameseFonts(name,bytes,NARROW)}})()(this.name,byteArray);if(byteArray)${createFile}`);
}
