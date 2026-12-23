import { useEffect, useRef, useState } from 'react';

export function useCloseDelay(isOpen: boolean, onClose: () => void, delayMs: number): [boolean, () => void] {
  const [pending, setPending] = useState(false);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  if (pending && !isOpen) setPending(false);
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() => {
      setPending(false);
      closeRef.current();
    }, delayMs);
    return () => clearTimeout(timer);
  }, [pending, delayMs]);
  return [pending, () => setPending(true)];
}
