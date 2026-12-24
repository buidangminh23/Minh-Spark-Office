import { isDeviceOnlyImage } from './cloudCodec';
import type { FileContent } from './storage';

const BYTES_PER_SLICE = 0x8000;

export async function embedDeviceImage(content: FileContent): Promise<FileContent> {
  if (content.kind !== 'image' || !isDeviceOnlyImage(content) || typeof fetch !== 'function') return content;
  try {
    const blob = await (await fetch(content.imageDataUrl)).blob();
    const type = blob.type.startsWith('image/') ? blob.type : content.mimeType?.startsWith('image/') ? content.mimeType : '';
    if (!type) return content;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += BYTES_PER_SLICE) binary += String.fromCharCode(...bytes.subarray(offset, offset + BYTES_PER_SLICE));
    return { ...content, imageDataUrl: `data:${type};base64,${btoa(binary)}` };
  } catch {
    return content;
  }
}
