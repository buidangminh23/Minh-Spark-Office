import { useEffect, useRef, useState } from 'react';

type OpenPopover = { close: () => void; opener: Element | null };

type EscapeEvent = Pick<KeyboardEvent, 'key' | 'isComposing' | 'target' | 'preventDefault' | 'stopPropagation'>;

const openPopovers: OpenPopover[] = [];

const ownsEscape = (target: EventTarget | null) =>
  Boolean((target as Element | null)?.closest?.('[role="combobox"][aria-expanded="true"]'));

export function closeTopPopover(event: EscapeEvent): boolean {
  const top = openPopovers.at(-1);
  if (!top || event.key !== 'Escape' || event.isComposing || ownsEscape(event.target)) return false;
  event.preventDefault();
  event.stopPropagation();
  top.close();
  const opener = top.opener as HTMLElement | null;
  if (opener?.isConnected && opener !== opener.ownerDocument.body) opener.focus?.({ preventScroll: true });
  return true;
}

export function trackPopover(popover: OpenPopover): () => void {
  if (openPopovers.length === 0) window.addEventListener('keydown', closeTopPopover, true);
  openPopovers.push(popover);
  return () => {
    openPopovers.splice(openPopovers.indexOf(popover), 1);
    if (openPopovers.length === 0) window.removeEventListener('keydown', closeTopPopover, true);
  };
}

export function usePopoverEscape(open: boolean, close: () => void) {
  const [opened, setOpened] = useState<{ open: boolean; opener: Element | null }>({ open: false, opener: null });
  if (open !== opened.open) setOpened({ open, opener: open && typeof document !== 'undefined' ? document.activeElement : null });
  const { opener } = opened;
  const latestClose = useRef(close);
  useEffect(() => {
    latestClose.current = close;
  });
  useEffect(() => {
    if (!open) return;
    return trackPopover({ close: () => latestClose.current(), opener });
  }, [open, opener]);
}
