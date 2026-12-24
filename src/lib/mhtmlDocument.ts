type Part = { type: string; charset?: string; location: string; id: string; body: Uint8Array };

const MAX_DEPTH = 5;
const MHTML_START = /^(?:[A-Za-z][\w-]*:[^\r\n]*\r?\n(?:[ \t][^\r\n]*\r?\n)*)*?MIME-Version:/i;
const bytesOf = (binary: string) => Uint8Array.from(binary, (char) => char.charCodeAt(0));

function binaryText(bytes: Uint8Array) {
  let text = '';
  for (let start = 0; start < bytes.length; start += 0x8000) text += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return text;
}

export function isMhtml(bytes: Uint8Array) {
  return MHTML_START.test(binaryText(bytes.subarray(0, 4096)).replace(/^\u00ef\u00bb\u00bf/, '').trimStart());
}

function decodeBody(body: string, encoding: string) {
  if (encoding === 'base64') return bytesOf(atob(body.replace(/[^A-Za-z\d+/=]/g, '')));
  if (encoding === 'quoted-printable') return bytesOf(body.replace(/=[ \t]*\r?\n/g, '').replace(/=([\dA-F]{2})/gi, (_, code: string) => String.fromCharCode(parseInt(code, 16))));
  return bytesOf(body);
}

function readParts(source: string, depth = 0): Part[] {
  const split = /\r?\n\r?\n/.exec(source);
  if (!split || depth > MAX_DEPTH) return [];
  const head = source.slice(0, split.index).replace(/\r?\n[ \t]+/g, ' ');
  const body = source.slice(split.index + split[0].length);
  const header = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(head)?.[1].trim() ?? '';
  const contentType = header('Content-Type');
  const boundary = /\bboundary="?([^";]+)"?/i.exec(contentType)?.[1].trim();
  if (boundary) {
    const sections = `\n${body}`.split(`\n--${boundary}`).slice(1);
    return sections.filter((section) => !section.startsWith('--')).flatMap((section) => readParts(section.replace(/^[ \t]*\r?\n/, '').replace(/\r$/, ''), depth + 1));
  }
  return [{
    type: contentType.split(';')[0].trim().toLowerCase(),
    charset: /\bcharset="?([^";\s]+)/i.exec(contentType)?.[1],
    location: header('Content-Location'),
    id: header('Content-ID').replace(/^<|>$/g, ''),
    body: decodeBody(body, header('Content-Transfer-Encoding').toLowerCase()),
  }];
}

function partText(part: Part) {
  const declared = part.charset ?? /<meta[^>]+charset\s*=\s*["']?\s*([\w:.-]+)/i.exec(binaryText(part.body.subarray(0, 4096)))?.[1];
  try {
    return new TextDecoder(declared || 'utf-8').decode(part.body);
  } catch {
    return new TextDecoder('utf-8').decode(part.body);
  }
}

const plainAddress = (address: string) => {
  try { return decodeURIComponent(address).replaceAll('\\', '/').toLowerCase(); } catch { return address.toLowerCase(); }
};

export function mhtmlToHtml(bytes: Uint8Array): string {
  const parts = readParts(binaryText(bytes).replace(/^\u00ef\u00bb\u00bf/, '').trimStart());
  const pages = parts.filter((part) => part.type === 'text/html').map((part) => ({ part, html: partText(part) }));
  const content = pages.filter(({ html }) => !/<frameset\b/i.test(html));
  const tables = content.filter(({ html }) => /<table\b/i.test(html));
  const chosen = pages.length > content.length && tables.length ? tables : content.slice(0, 1);
  if (!chosen.length) throw new Error('Tệp MHTML không có trang nội dung để chuyển đổi.');
  const images = parts.filter((part) => part.type.startsWith('image/'));
  const embed = ({ part, html }: typeof pages[number]) => html.replace(/(\ssrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi, (whole, lead: string, double?: string, single?: string) => {
    const address = (double ?? single ?? '').replaceAll('&amp;', '&');
    if (!address || address.startsWith('data:')) return whole;
    const folder = part.location.replace(/[^/\\]*$/, '');
    const image = images.find(({ id, location }) => (id && address.toLowerCase() === `cid:${id.toLowerCase()}`) || (location && [address, folder + address].some((candidate) => plainAddress(candidate) === plainAddress(location))));
    return image ? `${lead}"data:${image.type};base64,${btoa(binaryText(image.body))}"` : whole;
  });
  return chosen.map(embed).join('\n').replace(/(<meta[^>]+charset\s*=\s*["']?\s*)[\w:.-]+/gi, '$1utf-8');
}
