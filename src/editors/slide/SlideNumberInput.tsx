import { useEffect, useRef, useState } from 'react';
import { numberDraftValue } from './slideDialogMath';

interface SlideNumberInputProps {
  value: number;
  min: number;
  max: number;
  step?: number;
  className?: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}

export function SlideNumberInput({ value, min, max, step, className, disabled, onCommit }: SlideNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<() => void>(() => undefined);
  const shown = Math.round(value);
  const commit = (text: string) => {
    pending.current = () => undefined;
    const next = numberDraftValue(text, shown, min, max);
    if (next !== null) onCommit(next);
  };
  pending.current = () => {
    if (draft !== null) commit(draft);
  };
  useEffect(() => () => pending.current(), []);
  return (
    <input
      type="number"
      className={className}
      disabled={disabled}
      min={min}
      max={max}
      step={step}
      value={draft ?? String(shown)}
      onChange={(event) => {
        const text = event.target.value;
        if ((event.nativeEvent as InputEvent).inputType) {
          setDraft(text);
          return;
        }
        commit(text);
        setDraft(null);
      }}
      onBlur={() => {
        if (draft === null) return;
        commit(draft);
        setDraft(null);
      }}
      onKeyDown={(event) => {
        if (draft === null) return;
        if (event.key === 'Enter') commit(draft);
        else if (event.key !== 'Escape') return;
        if (event.key === 'Escape') event.stopPropagation();
        setDraft(null);
      }}
    />
  );
}
