import { checkConversionAbort, type ConversionFile, type ConversionOptions } from './conversionTypes';

const MAX_ENTRIES = 0xffff;
const MAX_ARCHIVE_BYTES = 0xffffffff;
const VERSION = 20;
const UTF8_NAMES = 0x800;
const STORED = 0;
const DEFLATED = 8;
const DOS_EPOCH = 1980;
const PACKED = /^image\/(?!bmp|svg|x-icon|vnd)|zip|officedocument|application\/pdf/;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  return crc;
});

async function blobCrc(blob: Blob): Promise<number> {
  const reader = blob.stream().getReader();
  let crc = 0xffffffff;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    for (const byte of chunk.value) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 255];
  }
  return ~crc >>> 0;
}

function header(size: number, signature: number, fields: [offset: number, bytes: 2 | 4, value: number][]): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(size));
  view.setUint32(0, signature, true);
  for (const [offset, bytes, value] of fields) {
    if (bytes === 2) view.setUint16(offset, value, true);
    else view.setUint32(offset, value, true);
  }
  return new Uint8Array(view.buffer);
}

export async function blobZip(files: ConversionFile[], options: ConversionOptions = {}): Promise<Blob> {
  const now = new Date();
  const time = now.getHours() << 11 | now.getMinutes() << 5 | now.getSeconds() >> 1;
  const date = now.getFullYear() - DOS_EPOCH << 9 | now.getMonth() + 1 << 5 | now.getDate();
  const tooLarge = () => new Error('Kết quả quá lớn để đóng gói thành một tệp ZIP. Hãy tải từng tệp hoặc chia nhỏ tệp nguồn.');
  if (files.length > MAX_ENTRIES) throw tooLarge();
  const parts: BlobPart[] = [];
  const directory: BlobPart[] = [];
  let offset = 0;
  let directorySize = 0;
  for (const { name, blob } of files) {
    checkConversionAbort(options);
    const label = new TextEncoder().encode(name);
    const crc = await blobCrc(blob);
    const store = !blob.size || PACKED.test(blob.type);
    const data = store ? blob : await new Response(blob.stream().pipeThrough(new CompressionStream('deflate-raw'))).blob();
    const method = store ? STORED : DEFLATED;
    const shared = (at: number): [number, 2 | 4, number][] => [[at, 2, VERSION], [at + 2, 2, UTF8_NAMES], [at + 4, 2, method], [at + 6, 2, time], [at + 8, 2, date], [at + 10, 4, crc], [at + 14, 4, data.size], [at + 18, 4, blob.size], [at + 22, 2, label.length]];
    parts.push(header(30, 0x04034b50, shared(4)), label, data);
    directory.push(header(46, 0x02014b50, [[4, 2, VERSION], ...shared(6), [42, 4, offset]]), label);
    offset += 30 + label.length + data.size;
    directorySize += 46 + label.length;
    if (offset + directorySize > MAX_ARCHIVE_BYTES) throw tooLarge();
  }
  const end = header(22, 0x06054b50, [[8, 2, files.length], [10, 2, files.length], [12, 4, directorySize], [16, 4, offset]]);
  return new Blob([...parts, ...directory, end], { type: 'application/zip' });
}
