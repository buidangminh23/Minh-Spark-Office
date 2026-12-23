export const KEYBOARD_MIN_PX = 120;
const SETTLE_MS = 120;

export function visibleHeight(frameTop: number, frameHeight: number, viewTop: number, viewHeight: number) {
  return Math.max(0, Math.min(frameHeight, viewTop + viewHeight - frameTop));
}

function topViewport() {
  try {
    return { viewport: window.top?.visualViewport ?? null, frameTop: window.frameElement?.getBoundingClientRect().top ?? 0 };
  } catch {
    return { viewport: null, frameTop: 0 };
  }
}

export function attachKeyboardInset(shell: HTMLElement, typesHere: (element: Element) => boolean, onOpen: () => void) {
  const { viewport } = topViewport();
  if (!viewport) return () => {};
  let settle = 0;
  let shown = 0;
  const tallest = new Map<number, number>();
  const wantsKeyboard = (element: Element | null) => Boolean(element && typesHere(element) && (element as HTMLElement).inputMode !== 'none');

  const update = () => {
    const visible = visibleHeight(topViewport().frameTop, window.innerHeight, viewport.offsetTop, viewport.height);
    const typing = wantsKeyboard(document.activeElement);
    const full = Math.max(window.innerHeight, typing ? tallest.get(window.innerWidth) ?? 0 : 0);
    tallest.set(window.innerWidth, full);
    const open = typing && viewport.scale < 1.05 && matchMedia('(pointer: coarse)').matches && full - visible > KEYBOARD_MIN_PX;
    const height = open ? Math.round(visible) : 0;
    if (height === shown) return;
    shown = height;
    shell.toggleAttribute('data-typing', open);
    shell.style.height = open ? `${height}px` : '';
    window.clearTimeout(settle);
    if (open) settle = window.setTimeout(onOpen, SETTLE_MS);
  };

  const watchViewport = () => viewport.addEventListener('resize', update);
  const releaseViewport = () => viewport.removeEventListener('resize', update);

  update();
  watchViewport();
  document.addEventListener('focusin', update);
  window.addEventListener('pagehide', releaseViewport);
  window.addEventListener('pageshow', watchViewport);
  return () => {
    window.clearTimeout(settle);
    releaseViewport();
    document.removeEventListener('focusin', update);
    window.removeEventListener('pagehide', releaseViewport);
    window.removeEventListener('pageshow', watchViewport);
  };
}
