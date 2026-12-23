export function createImportQueue(open: (file: File) => unknown) {
  let tail: Promise<void> = Promise.resolve();
  return (files: Iterable<File> | ArrayLike<File> | null | undefined): Promise<void> => {
    const batch = files ? Array.from(files) : [];
    tail = tail.then(async () => {
      for (const file of batch) {
        try { await open(file); } catch (error) { console.error(`Could not open ${file.name}`, error); }
      }
    });
    return tail;
  };
}
