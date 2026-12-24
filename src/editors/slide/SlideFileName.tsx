import { useRef, useState } from 'react';
import { renameFromDraft } from '../../lib/shellActions';

export function SlideFileName({ name, readOnly, onRename }: { name: string; readOnly: boolean; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const finish = () => {
    const next = renameFromDraft(draft, name, cancelled.current);
    cancelled.current = false;
    setDraft(null);
    if (next) onRename(next);
  };
  return (
    <input
      type="text"
      className="ppt-file-name-input"
      value={draft ?? name}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={finish}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        cancelled.current = event.key === 'Escape';
        event.currentTarget.blur();
      }}
      readOnly={readOnly}
      aria-label="Tên tệp"
      title={readOnly ? name : 'Nhấp để đổi tên tệp'}
    />
  );
}
