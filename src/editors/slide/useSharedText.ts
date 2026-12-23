import { useLayoutEffect, useRef, type ChangeEvent, type SyntheticEvent } from 'react';
import { mergeStrings, movedOffset } from '../../lib/live/textMerge';

type TextField = HTMLTextAreaElement | HTMLInputElement;

export function useSharedText<T extends TextField>(value: string, onChange: (value: string) => void) {
  const ref = useRef<T>(null);
  const shown = useRef(value);
  const caret = useRef<[number, number]>([value.length, value.length]);
  const rendered = useRef(value);
  const composing = useRef(false);
  const keepCaret = (field: TextField) => { caret.current = [field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length]; };
  const type = (field: TextField) => {
    keepCaret(field);
    const before = shown.current;
    shown.current = field.value;
    const next = before === rendered.current ? field.value : mergeStrings(before, field.value, rendered.current);
    rendered.current = next;
    onChange(next);
  };

  useLayoutEffect(() => {
    const field = ref.current;
    rendered.current = value;
    if (!field || composing.current || field.value === value) {
      if (!composing.current) shown.current = value;
      return;
    }
    const [start, end] = caret.current;
    const next: [number, number] = [movedOffset(field.value, value, start), movedOffset(field.value, value, end)];
    field.value = value;
    shown.current = value;
    caret.current = next;
    if (field.ownerDocument.activeElement === field) field.setSelectionRange(next[0], next[1]);
  });

  const field = {
    defaultValue: value,
    onChange: (event: ChangeEvent<T>) => { if (!composing.current) type(event.currentTarget); },
    onSelect: (event: SyntheticEvent<T>) => keepCaret(event.currentTarget),
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: (event: SyntheticEvent<T>) => {
      composing.current = false;
      type(event.currentTarget);
    },
  };
  return { ref, field };
}
