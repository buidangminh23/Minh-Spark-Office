export type LeaveOutcome = 'left' | 'stayed' | 'submitted' | 'unsaved';

export type LeaveSteps = {
  isSubmitted: () => boolean;
  flushEdits: () => Promise<unknown>;
  confirm?: () => Promise<boolean>;
  save: () => Promise<boolean>;
};

export async function leaveExam({ isSubmitted, flushEdits, confirm, save }: LeaveSteps): Promise<LeaveOutcome> {
  await flushEdits().catch(() => false);
  if (isSubmitted()) return 'submitted';
  const confirmed = confirm ? await confirm() : true;
  if (isSubmitted()) return 'submitted';
  if (!confirmed) return 'stayed';
  const saved = await save();
  if (isSubmitted()) return 'submitted';
  return saved ? 'left' : 'unsaved';
}
