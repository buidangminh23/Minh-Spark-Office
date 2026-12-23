import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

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
  };
  return { ref, tabIndex: -1, onKeyDown };
}
