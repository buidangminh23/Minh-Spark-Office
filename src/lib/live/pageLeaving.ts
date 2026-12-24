export function onPageLeaving(save: (closing: boolean) => void, win: Window = window) {
  const leave = () => save(true);
  const hide = () => { if (win.document.visibilityState === 'hidden') save(false); };
  win.addEventListener('beforeunload', leave, true);
  win.addEventListener('pagehide', leave, true);
  win.addEventListener('visibilitychange', hide, true);
  return () => {
    win.removeEventListener('beforeunload', leave, true);
    win.removeEventListener('pagehide', leave, true);
    win.removeEventListener('visibilitychange', hide, true);
  };
}
