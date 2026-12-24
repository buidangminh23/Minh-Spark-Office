export function createEditTracker(startUnsaved = false) {
  let revision = 0;
  let kept = 0;
  let durable = startUnsaved ? -1 : 0;
  return {
    current: () => revision,
    edit: () => ++revision,
    stored(savedRevision: number, toFile: boolean) {
      kept = Math.max(kept, savedRevision);
      if (toFile) durable = Math.max(durable, savedRevision);
    },
    needsSave: (toFile: boolean) => revision !== (toFile ? durable : kept),
  };
}
