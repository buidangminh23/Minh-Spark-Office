import type { SlideElement } from './slideTypes';
import { updateTextLinks } from './slideTextLinks';

export type AlignMode = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom';
export type DistributeMode = 'horizontal' | 'vertical';
export type ElementPatch = Record<string, Partial<SlideElement>>;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const SLIDE_MARGIN = 5;
const round1 = (value: number) => Math.round(value * 10) / 10;

export function boundsOf(boxes: Box[]): Box {
  if (boxes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...boxes.map((box) => box.x));
  const top = Math.min(...boxes.map((box) => box.y));
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  const bottom = Math.max(...boxes.map((box) => box.y + box.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export function expandSelection(elements: SlideElement[], ids: string[]): string[] {
  const wanted = new Set(ids);
  const groups = new Set<string>();
  for (const element of elements) {
    if (wanted.has(element.id) && element.groupId) groups.add(element.groupId);
  }
  return elements
    .filter((element) => wanted.has(element.id) || (element.groupId !== undefined && groups.has(element.groupId)))
    .map((element) => element.id);
}

const stackLevel = (element: SlideElement) => element.zIndex ?? DEFAULT_Z;

export function placeOnTop(elements: SlideElement[], added: SlideElement[]): SlideElement[] {
  const top = Math.max(DEFAULT_Z, ...elements.map(stackLevel));
  if (added.every((element) => stackLevel(element) >= top)) return [...elements, ...added];
  const ranks = new Map([...added].sort((a, b) => stackLevel(a) - stackLevel(b)).map((element, rank) => [element.id, rank]));
  return [...elements, ...added.map((element) => ({ ...element, zIndex: top + 1 + ranks.get(element.id)! }))];
}

const MIN_SIZE = 5;

export function resizeBox(start: Box, rotation: number, handle: string, dx: number, dy: number, canvas: { width: number; height: number }): Box {
  const angle = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const localX = ((dx * cos + dy * sin) / canvas.width) * 100;
  const localY = ((dy * cos - dx * sin) / canvas.height) * 100;
  const [sideX, sideY] = [handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0, handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0];
  const width = sideX ? Math.max(MIN_SIZE, start.width + sideX * localX) : start.width;
  const height = sideY ? Math.max(MIN_SIZE, start.height + sideY * localY) : start.height;
  const shiftX = (sideX * (width - start.width) * canvas.width) / 200;
  const shiftY = (sideY * (height - start.height) * canvas.height) / 200;
  const centerX = start.x + start.width / 2 + ((shiftX * cos - shiftY * sin) / canvas.width) * 100;
  const centerY = start.y + start.height / 2 + ((shiftX * sin + shiftY * cos) / canvas.height) * 100;
  return { x: centerX - width / 2, y: centerY - height / 2, width, height };
}

interface Unit {
  members: SlideElement[];
  box: Box;
}

function unitsOf(elements: SlideElement[], ids: string[]): Unit[] {
  const wanted = new Set(expandSelection(elements, ids));
  const byGroup = new Map<string, SlideElement[]>();
  const units: Unit[] = [];
  for (const element of elements) {
    if (!wanted.has(element.id)) continue;
    if (!element.groupId) {
      units.push({ members: [element], box: boundsOf([element]) });
      continue;
    }
    const members = byGroup.get(element.groupId);
    if (members) members.push(element);
    else byGroup.set(element.groupId, [element]);
  }
  for (const members of byGroup.values()) units.push({ members, box: boundsOf(members) });
  return units;
}

function shiftUnit(patch: ElementPatch, unit: Unit, dx: number, dy: number) {
  for (const member of unit.members) {
    if (member.locked) continue;
    patch[member.id] = { x: round1(member.x + dx), y: round1(member.y + dy) };
  }
}

export function alignElements(elements: SlideElement[], ids: string[], mode: AlignMode): ElementPatch {
  const units = unitsOf(elements, ids);
  const patch: ElementPatch = {};
  if (units.length === 0) return patch;
  const frame: Box =
    units.length === 1
      ? { x: SLIDE_MARGIN, y: SLIDE_MARGIN, width: 100 - SLIDE_MARGIN * 2, height: 100 - SLIDE_MARGIN * 2 }
      : boundsOf(units.map((unit) => unit.box));
  for (const unit of units) {
    let dx = 0;
    let dy = 0;
    if (mode === 'left') dx = frame.x - unit.box.x;
    if (mode === 'center') dx = frame.x + frame.width / 2 - (unit.box.x + unit.box.width / 2);
    if (mode === 'right') dx = frame.x + frame.width - (unit.box.x + unit.box.width);
    if (mode === 'top') dy = frame.y - unit.box.y;
    if (mode === 'middle') dy = frame.y + frame.height / 2 - (unit.box.y + unit.box.height / 2);
    if (mode === 'bottom') dy = frame.y + frame.height - (unit.box.y + unit.box.height);
    shiftUnit(patch, unit, dx, dy);
  }
  return patch;
}

export function distributeElements(elements: SlideElement[], ids: string[], mode: DistributeMode): ElementPatch {
  const units = unitsOf(elements, ids);
  const patch: ElementPatch = {};
  if (units.length === 0) return patch;
  const horizontal = mode === 'horizontal';
  const start = (box: Box) => (horizontal ? box.x : box.y);
  const size = (box: Box) => (horizontal ? box.width : box.height);
  const sorted = [...units].sort((a, b) => start(a.box) - start(b.box));
  const overSlide = sorted.length < 3;
  const from = overSlide ? 0 : start(sorted[0].box);
  const to = overSlide ? 100 : Math.max(...sorted.map((unit) => start(unit.box) + size(unit.box)));
  const total = sorted.reduce((sum, unit) => sum + size(unit.box), 0);
  const slots = overSlide ? sorted.length + 1 : sorted.length - 1;
  const gap = (to - from - total) / slots;
  let cursor = overSlide ? from + gap : from;
  for (const unit of sorted) {
    const delta = cursor - start(unit.box);
    shiftUnit(patch, unit, horizontal ? delta : 0, horizontal ? 0 : delta);
    cursor += size(unit.box) + gap;
  }
  return patch;
}

export function canGroup(elements: SlideElement[], ids: string[]): boolean {
  const selected = elements.filter((element) => ids.includes(element.id));
  if (selected.length < 2) return false;
  const first = selected[0].groupId;
  return !first || selected.some((element) => element.groupId !== first);
}

export function canUngroup(elements: SlideElement[], ids: string[]): boolean {
  return elements.some((element) => ids.includes(element.id) && element.groupId !== undefined);
}

export function groupElements(elements: SlideElement[], ids: string[], groupId: string): ElementPatch {
  const patch: ElementPatch = {};
  for (const id of expandSelection(elements, ids)) patch[id] = { groupId };
  return patch;
}

export function ungroupElements(elements: SlideElement[], ids: string[]): ElementPatch {
  const patch: ElementPatch = {};
  for (const id of expandSelection(elements, ids)) patch[id] = { groupId: undefined };
  return patch;
}

export function clampShift(start: number, size: number, delta: number): number {
  const slack = 100 - size - start;
  return Math.max(Math.min(-start, slack, 0), Math.min(Math.max(-start, slack, 0), delta));
}

export function moveBoxes(origins: Record<string, Box>, dx: number, dy: number): ElementPatch {
  const ids = Object.keys(origins);
  const patch: ElementPatch = {};
  if (ids.length === 0) return patch;
  const frame = boundsOf(ids.map((id) => origins[id]));
  const clampedX = clampShift(frame.x, frame.width, dx);
  const clampedY = clampShift(frame.y, frame.height, dy);
  for (const id of ids) {
    patch[id] = { x: round1(origins[id].x + clampedX), y: round1(origins[id].y + clampedY) };
  }
  return patch;
}

export function elementsInRect(elements: SlideElement[], rect: Box): string[] {
  const right = rect.x + rect.width;
  const bottom = rect.y + rect.height;
  return elements
    .filter(
      (element) =>
        !element.hidden &&
        element.x < right &&
        element.x + element.width > rect.x &&
        element.y < bottom &&
        element.y + element.height > rect.y
    )
    .map((element) => element.id);
}

export function applyPatch(elements: SlideElement[], patch: ElementPatch): SlideElement[] {
  return elements.map((element) => {
    const changes = patch[element.id];
    if (!changes) return element;
    if (changes.text !== undefined && changes.text !== element.text && element.textLinks?.length && !('textLinks' in changes)) {
      return { ...element, ...changes, textLinks: updateTextLinks(element.text ?? '', changes.text, element.textLinks) };
    }
    return { ...element, ...changes };
  });
}

export type ZOrderMode = 'front' | 'back' | 'forward' | 'backward';

const DEFAULT_Z = 10;

export function stackOrder<T extends Pick<SlideElement, 'zIndex'>>(elements: T[]): T[] {
  return elements
    .map((element, index) => ({ element, index }))
    .sort((a, b) => (b.element.zIndex ?? DEFAULT_Z) - (a.element.zIndex ?? DEFAULT_Z) || b.index - a.index)
    .map((entry) => entry.element);
}

export function arrangeZOrder(elements: SlideElement[], ids: string[], mode: ZOrderMode): ElementPatch {
  const chosen = new Set(ids);
  const ranked = elements
    .map((element, index) => ({ id: element.id, z: element.zIndex ?? DEFAULT_Z, index }))
    .sort((a, b) => a.z - b.z || a.index - b.index)
    .map((entry) => entry.id);
  if (!ranked.some((id) => chosen.has(id))) return {};
  let order = ranked;
  if (mode === 'front' || mode === 'back') {
    const picked = ranked.filter((id) => chosen.has(id));
    const rest = ranked.filter((id) => !chosen.has(id));
    order = mode === 'front' ? [...rest, ...picked] : [...picked, ...rest];
  } else if (mode === 'forward') {
    order = [...ranked];
    for (let i = order.length - 2; i >= 0; i--) {
      if (chosen.has(order[i]) && !chosen.has(order[i + 1])) [order[i], order[i + 1]] = [order[i + 1], order[i]];
    }
  } else {
    order = [...ranked];
    for (let i = 1; i < order.length; i++) {
      if (chosen.has(order[i]) && !chosen.has(order[i - 1])) [order[i], order[i - 1]] = [order[i - 1], order[i]];
    }
  }
  const patch: ElementPatch = {};
  order.forEach((id, rank) => {
    const z = DEFAULT_Z + rank;
    const current = elements.find((element) => element.id === id)?.zIndex;
    if (current !== z) patch[id] = { zIndex: z };
  });
  return patch;
}

export function customShowSlides<T extends { id: string }>(slides: T[], slideIds: string[]): T[] {
  const byId = new Map(slides.map((slide) => [slide.id, slide]));
  const picked = slideIds.map((id) => byId.get(id)).filter((slide): slide is T => Boolean(slide));
  return picked.length > 0 ? picked : slides;
}
