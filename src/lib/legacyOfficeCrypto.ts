import CFB from 'cfb';

const CRYPTO_API_VERSIONS = [2, 3, 4];
const AES_ALGORITHMS = [0x660e, 0x660f, 0x6610];
const RC4_ALGORITHM = 0x6801;
const SHA1_ALGORITHM = 0x8004;
const SHA1_LENGTH = 20;
const PACKAGE_SPIN_COUNT = 50_000;
const RC4_BLOCK = 1024;
const RC4_WEAK_KEY = 5;
const RC4_KEY = 16;
const BIFF8 = 0x0600;
const RECORD = { end: 0x000a, filePass: 0x002f, boundSheet: 0x0085, ignored: 0x0161, start: 0x0809 };
const PLAIN_RECORDS = new Set([RECORD.start, RECORD.filePass, 0x0194, 0x0195, 0x00e1, 0x0196, 0x0138]);
const MD5_SHIFTS = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];

type Verdict = 'WRONG' | Uint8Array;
type CryptoApiHeader = { algorithm: number; keyBits: number; salt: Uint8Array; verifier: Uint8Array; verifierHash: Uint8Array };

const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const equal = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((value, index) => value === b[index]);
const sha1 = async (...parts: Uint8Array[]) => new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', new Uint8Array(parts.flatMap((part) => [...part]))));
const number32 = (value: number) => {
  const bytes = new Uint8Array(4);
  viewOf(bytes).setUint32(0, value, true);
  return bytes;
};
const utf16 = (text: string) => Uint8Array.from({ length: text.length * 2 }, (_, index) => (index % 2 ? text.charCodeAt(index >> 1) >> 8 : text.charCodeAt(index >> 1) & 0xff));

export function md5(data: Uint8Array): Uint8Array {
  const padded = new Uint8Array((((data.length + 8) >> 6) + 1) * 64);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = viewOf(padded);
  view.setUint32(padded.length - 8, data.length * 8, true);
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let offset = 0; offset < padded.length; offset += 64) {
    let [a, b, c, d] = state;
    for (let step = 0; step < 64; step += 1) {
      const round = step >> 4;
      const mixed = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
      const word = [step, 5 * step + 1, 3 * step + 5, 7 * step][round] % 16;
      const sum = (a + mixed + Math.floor(Math.abs(Math.sin(step + 1)) * 2 ** 32) + view.getUint32(offset + word * 4, true)) | 0;
      const shift = MD5_SHIFTS[round][step % 4];
      [a, d, c, b] = [d, c, b, (b + ((sum << shift) | (sum >>> (32 - shift)))) | 0];
    }
    [a, b, c, d].forEach((value, index) => { state[index] = (state[index] + value) | 0; });
  }
  const output = new Uint8Array(16);
  state.forEach((value, index) => viewOf(output).setInt32(index * 4, value, true));
  return output;
}

export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
  const box = Uint8Array.from({ length: 256 }, (_, index) => index);
  for (let i = 0, j = 0; i < 256; i += 1) {
    j = (j + box[i] + key[i % key.length]) & 0xff;
    [box[i], box[j]] = [box[j], box[i]];
  }
  let [i, j] = [0, 0];
  return data.map((value) => {
    i = (i + 1) & 0xff;
    j = (j + box[i]) & 0xff;
    [box[i], box[j]] = [box[j], box[i]];
    return value ^ box[(box[i] + box[j]) & 0xff];
  });
}

function cryptoApiHeader(bytes: Uint8Array): CryptoApiHeader {
  const view = viewOf(bytes);
  if (!CRYPTO_API_VERSIONS.includes(view.getUint16(0, true)) || view.getUint16(2, true) !== 2) throw new Error('UNSUPPORTED_ENCRYPTION');
  const verifier = 12 + view.getUint32(8, true);
  if (![0, SHA1_ALGORITHM].includes(view.getUint32(24, true))) throw new Error('UNSUPPORTED_HASH');
  return {
    algorithm: view.getUint32(20, true),
    keyBits: view.getUint32(28, true),
    salt: bytes.slice(verifier + 4, verifier + 20),
    verifier: bytes.slice(verifier + 20, verifier + 36),
    verifierHash: bytes.slice(verifier + 40),
  };
}

async function aesEcbDecrypt(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const whole = data.slice(0, data.length - (data.length % 16));
  if (!whole.length) return whole;
  const { subtle } = globalThis.crypto;
  const key = await subtle.importKey('raw', keyBytes.slice(), { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
  const padding = new Uint8Array(await subtle.encrypt({ name: 'AES-CBC', iv: whole.slice(-16) }, key, new Uint8Array(0)));
  const padded = new Uint8Array(whole.length + 16);
  padded.set(whole);
  padded.set(padding, whole.length);
  const plain = new Uint8Array(await subtle.decrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, key, padded));
  for (let index = 16; index < plain.length; index += 1) plain[index] ^= whole[index - 16];
  return plain;
}

export async function decryptStandardPackage(info: Uint8Array, encrypted: Uint8Array, password: string): Promise<Verdict> {
  const header = cryptoApiHeader(info);
  if (!AES_ALGORITHMS.includes(header.algorithm)) throw new Error('UNSUPPORTED_CIPHER_PACKAGE');
  let hash = await sha1(header.salt, utf16(password));
  const step = new Uint8Array(4 + SHA1_LENGTH);
  for (let index = 0; index < PACKAGE_SPIN_COUNT; index += 1) {
    viewOf(step).setUint32(0, index, true);
    step.set(hash, 4);
    hash = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', step));
  }
  const final = await sha1(hash, number32(0));
  const half = (pad: number) => sha1(Uint8Array.from({ length: 64 }, (_, index) => pad ^ (final[index] ?? 0)));
  const key = new Uint8Array([...await half(0x36), ...await half(0x5c)]).slice(0, header.keyBits / 8);
  const verifier = await sha1(await aesEcbDecrypt(key, header.verifier));
  if (!equal(verifier, (await aesEcbDecrypt(key, header.verifierHash.slice(0, 32))).slice(0, SHA1_LENGTH))) return 'WRONG';
  const size = Number(viewOf(encrypted).getBigUint64(0, true));
  return (await aesEcbDecrypt(key, encrypted.slice(8))).slice(0, size);
}

type Container = ReturnType<typeof CFB.read>;
const workbookStream = (container: Container) => CFB.find(container, '/Workbook') ?? CFB.find(container, '/Book');

function* recordsOf(stream: Uint8Array) {
  const view = viewOf(stream);
  for (let offset = 0; offset + 4 <= stream.length;) {
    const [type, size] = [view.getUint16(offset, true), view.getUint16(offset + 2, true)];
    yield { type, offset, start: offset + 4, end: Math.min(stream.length, offset + 4 + size) };
    offset += 4 + size;
  }
}

function filePassOf(stream: Uint8Array) {
  if (stream.length < 8 || viewOf(stream).getUint16(0, true) !== RECORD.start) return undefined;
  for (const record of recordsOf(stream)) {
    if (record.type === RECORD.filePass) return record;
    if (record.type === RECORD.end) return undefined;
  }
  return undefined;
}

export function hasLockedWorkbook(container: Container): boolean {
  const entry = workbookStream(container);
  return !!entry && !!filePassOf(Uint8Array.from(entry.content as ArrayLike<number>));
}

async function workbookKeys(pass: Uint8Array, password: string): Promise<((block: number) => Promise<Uint8Array>) | 'WRONG'> {
  const view = viewOf(pass);
  if (pass.length < 54 || view.getUint16(0, true) !== 1) throw new Error('UNSUPPORTED_ENCRYPTION');
  if (view.getUint16(2, true) === 1 && view.getUint16(4, true) === 1) {
    const salt = pass.slice(6, 22);
    const seed = [...md5(utf16(password)).slice(0, RC4_WEAK_KEY), ...salt];
    const base = md5(new Uint8Array(Array.from({ length: 16 }, () => seed).flat())).slice(0, RC4_WEAK_KEY);
    const keyOf = async (block: number) => md5(new Uint8Array([...base, ...number32(block)]));
    const opened = rc4(await keyOf(0), pass.slice(22, 54));
    return equal(md5(opened.slice(0, 16)), opened.slice(16)) ? keyOf : 'WRONG';
  }
  const header = cryptoApiHeader(pass.slice(2));
  if (![0, RC4_ALGORITHM].includes(header.algorithm)) throw new Error('UNSUPPORTED_CIPHER_WORKBOOK');
  const base = await sha1(header.salt, utf16(password));
  const length = (header.keyBits || RC4_WEAK_KEY * 8) / 8;
  const keyOf = async (block: number) => {
    const key = (await sha1(base, number32(block))).slice(0, length);
    if (length !== RC4_WEAK_KEY) return key;
    const padded = new Uint8Array(RC4_KEY);
    padded.set(key);
    return padded;
  };
  const opened = rc4(await keyOf(0), new Uint8Array([...header.verifier, ...header.verifierHash.slice(0, SHA1_LENGTH)]));
  return equal(await sha1(opened.slice(0, 16)), opened.slice(16)) ? keyOf : 'WRONG';
}

export async function decryptLockedWorkbook(container: Container, password: string): Promise<Verdict> {
  const entry = workbookStream(container)!;
  const stream = Uint8Array.from(entry.content as ArrayLike<number>);
  const pass = filePassOf(stream)!;
  if (viewOf(stream).getUint16(4, true) !== BIFF8) throw new Error('UNSUPPORTED_ENCRYPTION');
  const keyOf = await workbookKeys(stream.slice(pass.start, pass.end), password);
  if (keyOf === 'WRONG') return keyOf;
  const opened = new Uint8Array(stream.length);
  for (let offset = 0; offset < stream.length; offset += RC4_BLOCK) opened.set(rc4(await keyOf(offset / RC4_BLOCK), stream.subarray(offset, offset + RC4_BLOCK)), offset);
  for (const { type, start, end } of recordsOf(stream)) {
    if (!PLAIN_RECORDS.has(type)) stream.set(opened.subarray(type === RECORD.boundSheet ? start + 4 : start, end), type === RECORD.boundSheet ? start + 4 : start);
  }
  viewOf(stream).setUint16(pass.offset, RECORD.ignored, true);
  stream.fill(0, pass.start, pass.end);
  entry.content = stream as unknown as typeof entry.content;
  return new Uint8Array(CFB.write(container, { type: 'array' }) as unknown as ArrayLike<number>);
}
