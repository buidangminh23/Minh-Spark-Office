const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

interface KeyTargetLike {
  tagName?: unknown;
  isContentEditable?: unknown;
  closest?: unknown;
}

export function isEditableKeyTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const node = target as KeyTargetLike;
  if (typeof node.tagName === 'string' && EDITABLE_TAGS.has(node.tagName.toUpperCase())) return true;
  if (node.isContentEditable === true) return true;
  if (typeof node.closest === 'function') {
    const host = (node.closest as (selector: string) => unknown).call(node, '[contenteditable]:not([contenteditable="false"])');
    if (host) return true;
  }
  return false;
}

const OPEN_DIALOG = '[aria-modal="true"], .ppt-modal-backdrop';

export function isDialogOpen(): boolean {
  return typeof document !== 'undefined' && typeof document.querySelector === 'function' && Boolean(document.querySelector(OPEN_DIALOG));
}

export function blocksBehindDialog(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey'>): boolean {
  return event.key === 'F5' || ((event.ctrlKey || event.metaKey) && ['p', 'f', 'd', 'g'].includes(event.key.toLowerCase()));
}

export function isFindShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey'>): boolean {
  return (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'f';
}

export function isInsideDialog(target: EventTarget | null | undefined): boolean {
  const node = target as { closest?: (selector: string) => unknown } | null | undefined;
  return typeof node?.closest === 'function' && Boolean(node.closest('[role="dialog"], .ppt-modal-backdrop'));
}
