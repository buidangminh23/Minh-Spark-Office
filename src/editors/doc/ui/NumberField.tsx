import { useState, type InputHTMLAttributes } from 'react';
import { clampTyped, parseWithin } from './numberRange';

type NumberFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'onBlur' | 'type' | 'min' | 'max'> & { value: number; min?: number; max?: number; onValue: (value: number) => void };

export default function NumberField({ value, min = -Infinity, max = Infinity, onValue, ...rest }: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const settle = (next: number) => onValue(rest.step === undefined ? Math.round(next) : next);
  return (
    <input
      {...rest}
      type="number"
      min={Number.isFinite(min) ? min : undefined}
      max={Number.isFinite(max) ? max : undefined}
      value={draft ?? value}
      onChange={(e) => {
        setDraft(e.target.value);
        const typed = parseWithin(e.target.value, min, max);
        if (typed !== null) settle(typed);
      }}
      onBlur={() => {
        if (draft === null) return;
        setDraft(null);
        settle(clampTyped(draft, min, max, value));
      }}
    />
  );
}
