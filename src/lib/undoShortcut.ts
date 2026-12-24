type ShortcutKeys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey'>;
type TargetLike = { tagName?: string; type?: string; isContentEditable?: boolean };

const NON_TEXT_INPUTS = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'color', 'file', 'image']);

export function undoShortcut(event: ShortcutKeys): 'undo' | 'redo' | null {
  if ((!event.ctrlKey && !event.metaKey) || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === 'z') return event.shiftKey ? 'redo' : 'undo';
  return key === 'y' && !event.shiftKey ? 'redo' : null;
}

export function isTextEntry(target: EventTarget | null): boolean {
  const node = target as TargetLike | null;
  if (!node || typeof node !== 'object') return false;
  const tag = String(node.tagName ?? '').toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') return !NON_TEXT_INPUTS.has(String(node.type ?? 'text').toLowerCase());
  return node.isContentEditable === true;
}

export function isEditingBlocked(): boolean {
  return typeof document !== 'undefined' && Boolean(document.querySelector('[aria-modal="true"], .busy-overlay'));
}
