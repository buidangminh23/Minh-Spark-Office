export const PAN_SLOP_PX = 8;
export const HOLD_TO_SELECT_MS = 400;
const FRICTION = 0.94;
const MIN_SPEED = 0.04;
const FRAME_MS = 16;

type Point = { x: number; y: number; time: number };
type Offset = { x: number; y: number };

export function touchIntent(start: Point, now: Point): 'wait' | 'pan' {
  return Math.hypot(now.x - start.x, now.y - start.y) > PAN_SLOP_PX ? 'pan' : 'wait';
}

export function releaseSpeed(trail: Point[]) {
  const last = trail[trail.length - 1];
  const from = trail.find((point) => last.time - point.time <= 100);
  if (!last || !from || last.time === from.time) return { x: 0, y: 0 };
  return { x: (last.x - from.x) / (last.time - from.time), y: (last.y - from.y) / (last.time - from.time) };
}

const setKeyboard = (mode: 'none' | 'text') => {
  for (const input of document.querySelectorAll<HTMLElement>('[id^="__editor_"][contenteditable="true"]')) input.inputMode = mode;
};

export function attachTouchPan(root: HTMLElement, isEditing: () => boolean) {
  let active: { id: number; canvas: HTMLCanvasElement; down: PointerEvent; offset: Offset; start: Point; trail: Point[]; mode: 'wait' | 'pan' | 'select' } | null = null;
  let hold = 0;
  let glide = 0;
  const replayed = new WeakSet<Event>();

  const placed = <T extends MouseEvent>(event: T, offset: Offset): T =>
    Object.defineProperties(event, { offsetX: { value: offset.x }, offsetY: { value: offset.y } });
  const scroll = (canvas: HTMLCanvasElement, at: Point, offset: Offset, dx: number, dy: number) => {
    const init = { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y, deltaMode: 0 };
    if (dx) canvas.dispatchEvent(placed(new WheelEvent('wheel', { ...init, deltaX: dx }), offset));
    if (dy) canvas.dispatchEvent(placed(new WheelEvent('wheel', { ...init, deltaY: dy }), offset));
  };
  const press = (canvas: HTMLCanvasElement, down: PointerEvent, offset: Offset) => {
    const event = placed(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: down.pointerId, pointerType: 'touch', isPrimary: true, button: 0, buttons: 1, clientX: down.clientX, clientY: down.clientY }), offset);
    replayed.add(event);
    canvas.dispatchEvent(event);
  };
  const stopGlide = () => { if (glide) cancelAnimationFrame(glide); glide = 0; };
  const stopHold = () => { window.clearTimeout(hold); };
  const pointOf = (event: PointerEvent): Point => ({ x: event.clientX, y: event.clientY, time: event.timeStamp });
  const swallow = (event: Event) => event.stopImmediatePropagation();

  const onDown = (event: PointerEvent) => {
    if (event.pointerType !== 'touch') { setKeyboard('text'); return; }
    if (replayed.has(event) || !(event.target instanceof HTMLCanvasElement)) return;
    swallow(event);
    stopGlide();
    if (active) return;
    const start = pointOf(event);
    const touch = { id: event.pointerId, canvas: event.target, down: event, offset: { x: event.offsetX, y: event.offsetY }, start, trail: [start], mode: 'wait' as const };
    active = touch;
    hold = window.setTimeout(() => {
      if (active !== touch) return;
      active.mode = 'select';
      press(active.canvas, active.down, active.offset);
    }, HOLD_TO_SELECT_MS);
  };
  const onMove = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || !active) return;
    if (event.pointerId !== active.id) { swallow(event); return; }
    if (active.mode === 'select') return;
    swallow(event);
    const now = pointOf(event);
    if (active.mode === 'wait' && touchIntent(active.start, now) === 'wait') return;
    stopHold();
    active.mode = 'pan';
    const before = active.trail[active.trail.length - 1];
    active.trail.push(now);
    if (active.trail.length > 12) active.trail.shift();
    scroll(active.canvas, active.start, active.offset, before.x - now.x, before.y - now.y);
  };
  const onUp = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || !active) return;
    if (event.pointerId !== active.id) { swallow(event); return; }
    stopHold();
    const { canvas, down, offset, start, trail, mode } = active;
    active = null;
    if (mode === 'select') return;
    if (mode === 'wait') {
      if (!isEditing() && !root.closest('[data-typing]')) setKeyboard('none');
      press(canvas, down, offset);
      return;
    }
    swallow(event);
    if (event.timeStamp - trail[trail.length - 1].time > 60) return;
    const speed = releaseSpeed(trail);
    const step = () => {
      speed.x *= FRICTION;
      speed.y *= FRICTION;
      if (Math.hypot(speed.x, speed.y) < MIN_SPEED) { glide = 0; return; }
      scroll(canvas, start, offset, -speed.x * FRAME_MS, -speed.y * FRAME_MS);
      glide = requestAnimationFrame(step);
    };
    glide = requestAnimationFrame(step);
  };
  const onCancel = (event: PointerEvent) => {
    if (!active || event.pointerId !== active.id) return;
    stopHold();
    if (active.mode !== 'select') swallow(event);
    active = null;
  };

  const onDouble = () => { setKeyboard('text'); };

  root.style.touchAction = 'pinch-zoom';
  root.addEventListener('pointerdown', onDown, true);
  root.addEventListener('pointermove', onMove, true);
  root.addEventListener('pointerup', onUp, true);
  root.addEventListener('pointercancel', onCancel, true);
  root.addEventListener('dblclick', onDouble, true);
  return () => {
    stopHold();
    stopGlide();
    active = null;
    root.removeEventListener('pointerdown', onDown, true);
    root.removeEventListener('pointermove', onMove, true);
    root.removeEventListener('pointerup', onUp, true);
    root.removeEventListener('pointercancel', onCancel, true);
    root.removeEventListener('dblclick', onDouble, true);
  };
}
