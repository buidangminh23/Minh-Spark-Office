import assert from 'node:assert/strict';
import test from 'node:test';
import { cappedDuration, createExamClock } from '../src/lib/mos/examClock.ts';
import { loadMosDraft, persistMosDraft } from '../src/lib/mos/progress.ts';
import type { MosSavedDraft } from '../src/lib/mos/types.ts';

const draft = { config: { projectIds: ['p'] }, projectIndex: 0, activeTab: 0, elapsedSec: 5, completedTasks: {}, reviewTasks: {}, docs: {}, savedAt: 1 } as unknown as MosSavedDraft;

test('exam clock follows wall time even when interval ticks were skipped', () => {
  let now = 1_000_000;
  const clock = createExamClock(90, () => now);
  assert.equal(clock.elapsed(), 90);
  now += 600_000;
  assert.equal(clock.elapsed(), 690);
});

test('exam duration never exceeds the time limit', () => {
  assert.equal(cappedDuration(4000, 3000), 3000);
  assert.equal(cappedDuration(0, null), 1);
  assert.equal(cappedDuration(120, null), 120);
});

test('persisting a paused exam reports a full storage instead of pretending it was saved', () => {
  const store = new Map<string, string>();
  let full = false;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { if (full) throw new DOMException('quota', 'QuotaExceededError'); store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    },
  });
  assert.equal(persistMosDraft('u', draft), true);
  assert.equal(loadMosDraft('u')?.elapsedSec, 5);
  full = true;
  assert.equal(persistMosDraft('u', { ...draft, elapsedSec: 99 }), false);
  assert.equal(loadMosDraft('u')?.elapsedSec, 5);
  assert.equal(persistMosDraft('u', null), true);
  assert.equal(loadMosDraft('u'), null);
});

test('a grader check that throws fails only that task instead of aborting the whole submission', async () => {
  const { gradeProject } = await import('../src/lib/mos/grader.ts');
  const project = {
    id: 'p',
    title: 'p',
    fileName: 'p.docx',
    tasks: [
      { id: 't1', domainId: 'd', title: 'a', points: 1, check: () => { throw new Error('malformed'); } },
      { id: 't2', domainId: 'd', title: 'b', points: 1, check: () => ({ passed: true, detail: 'ok' }) },
    ],
  } as never;
  const grade = gradeProject(project, {} as never);
  assert.equal(grade.totalCount, 2);
  assert.equal(grade.passedCount, 1);
  assert.equal(grade.tasks[0].passed, false);
});
