import JSZip from 'jszip';

const HEADER_PART = /^word\/(?:header|footer)\d*\.xml$/;
const PARAGRAPH = /<w:p(?:\s[^>]*)?>(?:(?!<w:p[\s>])[\s\S])*?<\/w:p>/g;
const FRAME = /<w:framePr\b[^>]*?(?:\/>|>\s*<\/w:framePr>)/;
const AFTER_ALIGNMENT = /<w:(?:textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle|rPr|sectPr|pPrChange)\b|<\/w:pPr>/;

function unframeParagraph(paragraph: string, frame: string): string {
  const align = /\bw:xAlign="(right|center|outside)"/.exec(frame)?.[1];
  const bare = paragraph.replace(frame, '');
  if (!align) return bare;
  const jc = `<w:jc w:val="${align === 'center' ? 'center' : 'right'}"/>`;
  return bare.replace(/<w:pPr>[\s\S]*?<\/w:pPr>/, (properties) => properties
    .replace(/<w:jc\b[^>]*\/>/, '').replace(AFTER_ALIGNMENT, (next) => jc + next));
}

export function unframeHeaderXml(xml: string): string {
  let framed = false;
  return xml.replace(PARAGRAPH, (paragraph) => {
    const frame = FRAME.exec(paragraph)?.[0];
    if (frame && !/\bw:dropCap="(?:drop|margin)"/.test(frame)) {
      framed = true;
      return unframeParagraph(paragraph, frame);
    }
    const spacer = framed && !/<w:(?:r|hyperlink|fldSimple|sdt|ins|del)\b/.test(paragraph);
    framed = false;
    return spacer ? '' : paragraph;
  });
}

export async function unframeHeadersAndFooters(bytes: Uint8Array): Promise<Uint8Array | null> {
  const zip = await JSZip.loadAsync(bytes);
  let changed = false;
  for (const name of Object.keys(zip.files).filter((path) => HEADER_PART.test(path))) {
    const xml = await zip.file(name)!.async('string');
    const plain = unframeHeaderXml(xml);
    if (plain === xml) continue;
    zip.file(name, plain);
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : null;
}

const RTF_HEADER_GROUP = /\{\\(?:header|footer)[lrf]?(?![a-z])/g;
const RTF_FRAME_POSITION = /\\(?:p[vh](?:para|mrg|pg|col)|pos(?:neg)?[xy][a-z]*|absw|absh|dxfrtext|dfrmtxt[xy]|wraparound|wraptight|wrapthrough|nowrap|abslock)-?\d*(?![a-z\d])/g;

function rtfGroupEnd(text: string, start: number): number {
  let depth = 0;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (character === '\\') index += 1;
    else if (character === '{') depth += 1;
    else if (character === '}' && --depth === 0) return index + 1;
  }
  return text.length;
}

export function unframeRtfHeaders(bytes: Uint8Array): Uint8Array {
  let text = '';
  for (let index = 0; index < bytes.length; index += 0x8000) text += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  let output = '';
  let copied = 0;
  for (const { index } of text.matchAll(RTF_HEADER_GROUP)) {
    if (index < copied) continue;
    const end = rtfGroupEnd(text, index);
    output += text.slice(copied, index) + text.slice(index, end).replace(RTF_FRAME_POSITION, (word) => (
      /^\\posx[ro]$/.test(word) ? '\\qr' : word === '\\posxc' ? '\\qc' : ''));
    copied = end;
  }
  if (!copied) return bytes;
  output += text.slice(copied);
  return Uint8Array.from(output, (character) => character.charCodeAt(0));
}
