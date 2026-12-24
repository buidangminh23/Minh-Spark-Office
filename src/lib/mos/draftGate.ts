export function createDraftGate(hasDraft: boolean) {
  let phase: 'open' | 'submitted' | 'left' = 'open';
  let worthKeeping = hasDraft;
  const restarts = new Map<string, number>();
  return {
    isSubmitted: () => phase === 'submitted',
    submit: () => { phase = 'submitted'; },
    reopen: () => { phase = 'open'; },
    leave: () => { phase = 'left'; },
    touch: () => { worthKeeping = true; },
    isWorthKeeping: () => worthKeeping,
    canSave: () => phase === 'open' && worthKeeping,
    restart: (projectId: string) => { restarts.set(projectId, (restarts.get(projectId) ?? 0) + 1); },
    accepts: (projectId: string, epoch: number) => (restarts.get(projectId) ?? 0) === epoch,
  };
}
