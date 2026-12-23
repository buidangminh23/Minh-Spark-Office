const BOUND_SHEET = 0x85;
const INDEX = 0x20b;
const SHARED_STRINGS = 0xfc;
const SHARED_STRING_INDEX = 0xff;

export type BiffRecord = { type: number; data: Uint8Array; at: number };

export const viewOf = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

export function readBiffRecords(stream: Uint8Array): BiffRecord[] {
  const view = viewOf(stream);
  const records: BiffRecord[] = [];
  for (let at = 0; at + 4 <= stream.length;) {
    const size = view.getUint16(at + 2, true);
    if (at + 4 + size > stream.length) break;
    records.push({ type: view.getUint16(at, true), data: stream.subarray(at + 4, at + 4 + size), at });
    at += 4 + size;
  }
  return records;
}

export function joinBiffRecords(result: readonly BiffRecord[]): Uint8Array {
  const moved = new Map<number, number>();
  let size = 0;
  let strings = 0;
  for (const { type, at, data } of result) {
    if (at >= 0) moved.set(at, size);
    if (at >= 0 && type === SHARED_STRINGS) strings = size - at;
    size += 4 + data.length;
  }
  const output = new Uint8Array(size);
  const view = viewOf(output);
  const relocate = (at: number) => view.setUint32(at, moved.get(view.getUint32(at, true)) ?? view.getUint32(at, true), true);
  let at = 0;
  for (const { type, data } of result) {
    view.setUint16(at, type, true);
    view.setUint16(at + 2, data.length, true);
    output.set(data, at + 4);
    const end = at + 4 + data.length;
    if (type === BOUND_SHEET) relocate(at + 4);
    if (type === INDEX) for (let place = at + 16; place + 4 <= end; place += 4) relocate(place);
    if (type === SHARED_STRING_INDEX) for (let place = at + 6; place + 8 <= end; place += 8) view.setUint32(place, view.getUint32(place, true) + strings, true);
    at = end;
  }
  return output;
}
