import { bidiLevels, hasRtlText, visualOrder } from './bidiText';
import type { MediaTextLine } from './mediaConversion';

export type CellRun = { text: string; link?: string };
export type PositionedCell = { text: string; x: number; right: number; y: number; runs: CellRun[] };
export type Part = MediaTextLine & { order: number };
export type VisualRow = { y: number; height: number; parts: Part[] };

function scriptHosts(parts: Part[]): Map<Part, Part> {
  const hosts = new Map<Part, Part>();
  const ordered = [...parts].sort((a, b) => a.x - b.x);
  for (const [index, part] of ordered.entries()) {
    const middle = part.y + part.height / 2;
    for (let before = index - 1; before >= 0; before -= 1) {
      const previous = ordered[before];
      const host = hosts.get(previous) ?? previous;
      const gap = part.x - previous.x - previous.width;
      if (part.height > host.height * 0.8 || Math.abs(gap) > host.height * 0.35) continue;
      if (middle < host.y - host.height * 0.25 || middle > host.y + host.height * 1.25) continue;
      hosts.set(part, host);
      break;
    }
  }
  return hosts;
}

export function visualRows(lines: Part[]): VisualRow[] {
  const hosts = lines.some((line) => line.height !== lines[0].height) ? scriptHosts(lines) : new Map<Part, Part>();
  const rows: VisualRow[] = [];
  const rowOf = new Map<Part, VisualRow>();
  for (const line of lines.filter((entry) => !hosts.has(entry)).sort((a, b) => a.y - b.y || a.x - b.x)) {
    let row = rows.findLast(({ y, height }) => {
      const shortest = Math.min(height, line.height);
      return Math.abs(y - line.y) <= Math.max(2, shortest * 0.45) || Math.abs(y + height / 2 - line.y - line.height / 2) <= shortest * 0.3;
    });
    if (row) row.parts.push(line);
    else rows.push(row = { y: line.y, height: line.height, parts: [line] });
    rowOf.set(line, row);
  }
  for (const [part, host] of hosts) rowOf.get(host)!.parts.push(part);
  for (const row of rows) row.parts.sort((a, b) => a.x - b.x);
  return rows.sort((a, b) => a.y - b.y);
}

function readingOrder(parts: Part[]): Part[] {
  const indexed = parts.map((part, index) => ({ part, index }));
  const place = (order: typeof indexed, rtl: boolean) => {
    const characters = order.flatMap(({ part, index }, position) => [...(position ? [{ character: ' ', index: -1 }] : []), ...[...part.text.trim()].map((character) => ({ character, index }))]);
    const levels = bidiLevels(characters.map(({ character }) => character), rtl);
    return [...new Set(visualOrder(characters.map(({ index }, position) => ({ index, level: levels[position] }))).map(({ index }) => index).filter((index) => index >= 0))];
  };
  const matches = (order: typeof indexed, rtl: boolean) => place(order, rtl).every((index, position) => index === position);
  const written: typeof indexed = [];
  let run: typeof indexed = [];
  for (const entry of [...indexed].sort((a, b) => a.part.order - b.part.order)) {
    if (!hasRtlText(entry.part.text)) { written.push(...run, entry); run = []; continue; }
    run = [...run, entry].sort((a, b) => b.index - a.index);
  }
  written.push(...run);
  if (matches(written, false) || matches(written, true)) return written.map(({ part }) => part);
  const strong = parts.find((part) => /\p{L}/u.test(part.text));
  const rtl = !!strong && hasRtlText(strong.text);
  for (const base of [rtl, !rtl]) {
    const order = place(indexed, base).map((index) => indexed[index]);
    if (matches(order, base)) return order.map(({ part }) => part);
  }
  return parts;
}

export function cellFrom(parts: Part[]): PositionedCell {
  const ordered = parts.some((part) => hasRtlText(part.text)) ? readingOrder(parts) : parts;
  const cell: PositionedCell = { text: '', x: parts[0].x, right: Math.max(...parts.map((part) => part.x + part.width)), y: Math.min(...parts.map((part) => part.y)), runs: [] };
  let right = -Infinity;
  for (const [index, part] of ordered.entries()) {
    const previous = ordered[index - 1];
    if (previous) right = Math.max(right, previous.x + previous.width);
    const near = ordered === parts || (previous && Math.abs(parts.indexOf(part) - parts.indexOf(previous)) === 1);
    const distance = ordered === parts ? part.x - right : Math.max(part.x, previous?.x ?? 0) - Math.min(part.x + part.width, right);
    const spaced = previous && (!near || distance > 1) && !/\s$/u.test(cell.text) && !/^\s/u.test(part.text);
    if (ordered !== parts) right = -Infinity;
    const text = `${spaced ? ' ' : ''}${part.text}`;
    cell.text += text;
    cell.runs.push({ text, link: part.link });
  }
  return cell;
}
