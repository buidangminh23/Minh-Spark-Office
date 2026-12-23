const withoutControls = (value: string) => Array.from(value).filter((char) => {
  const code = char.charCodeAt(0);
  return code > 0x20 && (code < 0x7f || code > 0x9f);
}).join('');

const schemeOf = (value: string) => /^([a-z][a-z0-9+.-]*):/i.exec(withoutControls(value))?.[1]?.toLowerCase() ?? null;

export const safeHttpUrl = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  const scheme = schemeOf(text);
  if (scheme !== 'http' && scheme !== 'https') return '';
  try {
    const url = new URL(text);
    return url.protocol === 'http:' || url.protocol === 'https:' ? text : '';
  } catch {
    return '';
  }
};

export const safeImageSrc = (value: unknown): string | null => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  const scheme = schemeOf(text);
  if (scheme === null) return /^[a-z0-9._~/?#%-]/i.test(text) && !text.startsWith('//') ? text : null;
  if (scheme === 'http' || scheme === 'https') return safeHttpUrl(text) || null;
  if (scheme === 'blob') return text;
  if (scheme === 'data') return /^data:image\/[a-z0-9.+-]+[;,]/i.test(withoutControls(text)) ? text : null;
  return null;
};

const escapeXml = (value: string) => value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);

const placeholderSize = (value: unknown, fallback: number) => {
  const size = Math.round(Number.parseFloat(String(value ?? '')));
  return size >= 8 && size <= 4000 ? size : fallback;
};

const missingImageLabel = (src: string, alt: string) => {
  if (alt.trim()) return alt.trim();
  const name = src.split(/[?#]/)[0].split('/').pop() ?? '';
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

export const isUnreachableImage = (value: unknown): value is string => {
  const src = safeImageSrc(value);
  return src !== null && schemeOf(src) === null && !/^\/templates\//.test(src);
};

export function missingImageSrc(src: string, alt: unknown, width: unknown, height: unknown): string {
  const w = placeholderSize(width, 240);
  const h = placeholderSize(height, 120);
  const label = escapeXml(missingImageLabel(src, typeof alt === 'string' ? alt : '').slice(0, 60));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="1" y="1" width="${w - 2}" height="${h - 2}" fill="#f3f5f9" stroke="#9aa3b2" stroke-dasharray="6 4"/><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" font-family="Arial, sans-serif" font-size="13" fill="#586071">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const displayImageSrc = (src: unknown, alt?: unknown, width?: unknown, height?: unknown): string | null =>
  isUnreachableImage(src) ? missingImageSrc(src, alt, width, height) : safeImageSrc(src);

export const safeFileData = (value: unknown): string => {
  const text = typeof value === 'string' ? value.trim() : '';
  const scheme = schemeOf(text);
  return scheme === 'data' || scheme === 'blob' ? text : '';
};
