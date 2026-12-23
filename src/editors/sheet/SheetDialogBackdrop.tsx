import { useEffect, useRef, type ReactNode } from 'react';
import { shouldCloseOnEscape } from './sheetDialogHelpers';

export function DialogBackdrop({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (node && !node.contains(document.activeElement)) node.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="dialog-backdrop"
      style={{ outline: 'none' }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
      onKeyDown={(e) => {
        if (!shouldCloseOnEscape(e)) return;
        e.preventDefault();
        onClose();
      }}
    >
      {children}
    </div>
  );
}
