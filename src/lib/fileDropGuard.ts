type DropEvent = Pick<DragEvent, 'defaultPrevented' | 'dataTransfer' | 'target' | 'preventDefault'>;

const acceptsFiles = (target: EventTarget | null) => {
  const element = target as Partial<HTMLInputElement> | null;
  return element?.localName === 'input' && element.type === 'file';
};

export function strayFileDrop(event: DropEvent) {
  return !event.defaultPrevented && Boolean(event.dataTransfer?.types.includes('Files')) && !acceptsFiles(event.target);
}

export function installFileDropGuard(win: Window = window): () => void {
  const over = (event: DragEvent) => {
    if (!strayFileDrop(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none';
  };
  const drop = (event: DragEvent) => { if (strayFileDrop(event)) event.preventDefault(); };
  win.addEventListener('dragover', over);
  win.addEventListener('drop', drop);
  return () => {
    win.removeEventListener('dragover', over);
    win.removeEventListener('drop', drop);
  };
}
