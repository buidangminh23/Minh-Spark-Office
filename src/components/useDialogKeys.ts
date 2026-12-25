import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]):not([type="file"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

export function wrappedFocusTarget<T>(items: T[], active: unknown, frame: unknown, backwards: boolean): T | null {
  const first = items[0];
  const last = items[items.length - 1];
  if (first === undefined || last === undefined) return null;
  if (backwards) return active === first || active === frame ? last : null;
  return active === last ? first : null;
}

export function useDialogKeys(onClose: () => void) {
  const ref = useRef<HTMLElement | null>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const section = ref.current;
    if (section && !section.contains(document.activeElement)) section.focus({ preventScroll: true });
    return () => {
      const active = document.activeElement;
      if ((!active || active === document.body) && opener?.isConnected && !section?.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [opener]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose();
    if (event.key !== 'Tab' || event.defaultPrevented || !ref.current) return;
    const items = [...ref.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((item) => item.getClientRects().length > 0);
    const target = items.length ? wrappedFocusTarget(items, document.activeElement, ref.current, event.shiftKey) : ref.current;
    if (!target) return;
    event.preventDefault();
    target.focus();
  };
  return { ref, tabIndex: -1, onKeyDown };
}
