import { blobZip } from './blobZip';
import { conversionPacer } from './conversionLimits';
import type { ConversionFile, ConversionOptions } from './conversionTypes';

const PREFIX = 'office-picture-slot:';
const MEDIA = /(^|\/)media\//;

export function pictureSlots() {
  const pictures: Blob[] = [];
  const reserve = (picture: Blob) => `${PREFIX}${pictures.push(picture) - 1}`;
  return {
    bytes: (picture: Blob) => new TextEncoder().encode(reserve(picture)),
    dataUrl: (picture: Blob) => `data:${picture.type};base64,${btoa(reserve(picture))}`,
    async fill(document: Blob, options: ConversionOptions = {}): Promise<Blob> {
      if (!pictures.length) return document;
      const { default: JSZip } = await import('jszip');
      const zip = await JSZip.loadAsync(await document.arrayBuffer());
      const pace = conversionPacer(options);
      const files: ConversionFile[] = [];
      for (const entry of Object.values(zip.files)) {
        await pace();
        if (entry.dir) continue;
        const content = await entry.async('uint8array');
        const label = MEDIA.test(entry.name) && content.length < PREFIX.length + 12 ? new TextDecoder().decode(content) : '';
        const picture = label.startsWith(PREFIX) ? pictures[Number(label.slice(PREFIX.length))] : undefined;
        files.push({ name: entry.name, blob: picture ?? new Blob([content as BlobPart]) });
      }
      const filled = await blobZip(files, options);
      return filled.slice(0, filled.size, document.type);
    },
  };
}

export type PictureSlots = ReturnType<typeof pictureSlots>;
