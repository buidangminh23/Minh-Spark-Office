export const PDFJS_ASSET_VERSION = '6.4.299';
export const PDFJS_ASSET_PREFIX = `/pdfjs/${PDFJS_ASSET_VERSION}/`;
export const PDFJS_ASSET_FOLDERS = ['wasm', 'cmaps', 'standard_fonts', 'iccs'] as const;

export type PdfjsAssetOptions = {
  wasmUrl: string;
  cMapUrl: string;
  cMapPacked: true;
  standardFontDataUrl: string;
  iccUrl: string;
};

export function pdfjsAssetOptions(base: string): PdfjsAssetOptions {
  const folder = (name: (typeof PDFJS_ASSET_FOLDERS)[number]) => new URL(`${PDFJS_ASSET_PREFIX}${name}/`, base).href;
  return {
    wasmUrl: folder('wasm'),
    cMapUrl: folder('cmaps'),
    cMapPacked: true,
    standardFontDataUrl: folder('standard_fonts'),
    iccUrl: folder('iccs'),
  };
}

export function browserPdfjsAssetOptions(): PdfjsAssetOptions {
  return pdfjsAssetOptions(globalThis.location?.href ?? 'http://localhost/');
}
