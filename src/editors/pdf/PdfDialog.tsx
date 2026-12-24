import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useDialogKeys } from '../../components/useDialogKeys';

type PdfDialogProps = { title: string; icon?: ReactNode; width?: number; onClose: () => void; children: ReactNode };

export function PdfDialog({ title, icon, width, onClose, children }: PdfDialogProps) {
  const titleId = useId();
  const keys = useDialogKeys(onClose);
  return (
    <div className="dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section {...keys} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ outline: 'none', width }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 14 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            {icon}
            <h2 id={titleId} style={{ margin: 0 }}>{title}</h2>
          </div>
          <button type="button" className="icon-btn" style={{ flex: 'none' }} onClick={onClose} aria-label="Đóng">
            <X size={18} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}

const PLAY_LAYER: CSSProperties = { background: 'rgba(0,0,0,0.92)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16, outline: 'none' };

const PLAY_KEYS: Record<string, number> = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 };

export function PdfPlayLayer({ onClose, onStep, children }: { onClose: () => void; onStep: (pages: number) => void; children: ReactNode }) {
  const keys = useDialogKeys(onClose);
  const stepRef = useRef(onStep);
  useEffect(() => { stepRef.current = onStep; });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const step = PLAY_KEYS[event.key];
      if (!step || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      event.preventDefault();
      stepRef.current(step);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <section {...keys} className="dialog-backdrop" role="dialog" aria-modal="true" aria-label="Trình chiếu PDF" onClick={(event) => { if (event.target === event.currentTarget) onClose(); }} style={PLAY_LAYER}>
      <button type="button" className="icon-btn" style={{ position: 'absolute', top: 16, right: 16, color: '#fff' }} onClick={onClose} title="Thoát trình chiếu">
        <X size={20} />
      </button>
      {children}
    </section>
  );
}
