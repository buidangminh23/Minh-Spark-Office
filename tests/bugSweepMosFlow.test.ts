import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { createDocumentCloseRegistry } from '../src/lib/documentCloser.ts';
import { createDraftGate } from '../src/lib/mos/draftGate.ts';
import { withPendingText } from '../src/editors/slide/slideDraftText.ts';
import { createExamClock } from '../src/lib/mos/examClock.ts';
import { ALL_MOS_PROJECTS, buildPresetSession, gradeExamAttempt } from '../src/lib/mos/grader.ts';
import { leaveExam } from '../src/lib/mos/leaveExam.ts';
import * as progressStore from '../src/lib/mos/progress.ts';
import type { PresentationData } from '../src/lib/slideTypes.ts';
import type { MosSavedDraft, MosSessionConfig } from '../src/lib/mos/types.ts';

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  },
});

const scope = { track: 'excel', version: '365', level: 'associate', lang: 'vi' } as const;

function draftOf(config: MosSessionConfig, sessionId: string | undefined, savedAt: number): MosSavedDraft {
  return { ...(sessionId ? { sessionId } : {}), config, projectIndex: 0, activeTab: 0, elapsedSec: 60, completedTasks: {}, reviewTasks: {}, docs: {}, savedAt };
}

test('each exam keeps its own draft and finishing one leaves the others', () => {
  store.clear();
  const exam = buildPresetSession('certiport-exam', { ...scope, examNumber: 1 });
  const sprint = buildPresetSession('speed-sprint', { ...scope, examNumber: 2 });
  assert.equal(progressStore.saveMosDraft('u', draftOf(exam, 'a', 1)), true);
  assert.equal(progressStore.saveMosDraft('u', draftOf(sprint, 'b', 2)), true);
  assert.deepEqual(progressStore.listMosDrafts('u').map((draft) => draft.sessionId), ['b', 'a']);
  progressStore.clearMosDraft('u', 'b');
  assert.deepEqual(progressStore.listMosDrafts('u').map((draft) => draft.config.label), [exam.label]);
  assert.deepEqual(progressStore.listMosDrafts('someone-else'), []);
});

test('a draft saved by an earlier version is listed next to new drafts', () => {
  store.clear();
  const exam = buildPresetSession('certiport-exam', { ...scope, examNumber: 1 });
  store.set('office23-mos-draft:guest', JSON.stringify(draftOf(exam, undefined, 1)));
  progressStore.saveMosDraft(null, draftOf(exam, 'new', 2));
  assert.deepEqual(progressStore.listMosDrafts(null).map((draft) => draft.sessionId), ['new', 'legacy']);
  progressStore.clearMosDraft(null, 'legacy');
  assert.deepEqual(progressStore.listMosDrafts(null).map((draft) => draft.sessionId), ['new']);
});

test('progress and history saved by an earlier version still load', () => {
  store.clear();
  const attempt = { id: 'old', track: 'word', version: '365', level: 'associate', format: 'speed-sprint', formatLabel: 'Thi nhanh', projectIds: ['w1'], score: 800, projects: [] };
  store.set('office23-mos-progress:guest', JSON.stringify({ attempts: [attempt], passedTaskIds: ['w1-t1'], failedTaskIds: [], bestMockScore: { word: 800 }, drillStats: {} }));
  const progress = progressStore.loadMosProgress(null);
  assert.equal(progress.attempts[0].id, 'old');
  assert.deepEqual(progress.passedTaskIds, ['w1-t1']);
  assert.equal(progress.bestMockScore.word, 800);
});

test('only a full exam sets the best exam score', () => {
  const recordScore = (config: MosSessionConfig) => {
    const attempt = gradeExamAttempt({ config, contentsByProjectId: {}, durationSec: 60 });
    return progressStore.recordMosAttempt(progressStore.emptyProgress(), { ...attempt, score: 900 });
  };
  const sprint = recordScore(buildPresetSession('speed-sprint', { ...scope, examNumber: 1 }));
  assert.deepEqual([sprint.bestExamScore, sprint.bestMockScore], [{}, {}]);
  assert.equal(sprint.attempts.length, 1);
  const exam = recordScore(buildPresetSession('certiport-exam', { ...scope, examNumber: 1 }));
  assert.equal(exam.bestExamScore[progressStore.examScoreKey('365', 'excel', 'associate', 1)], 900);
});

test('an exam that no longer exists does not open another project', () => {
  assert.deepEqual(buildPresetSession('single-project', { ...scope, projectId: 'imported-gone-1' }).projectIds, []);
  assert.deepEqual(buildPresetSession('weak-review', { ...scope, weakTaskIds: ['imported-gone-1-t1'] }).projectIds, []);
});

test('an attempt keeps the settings needed to retake the same exam', () => {
  const config = { ...buildPresetSession('domain-focus', { ...scope, examNumber: 2 }), timeLimitSec: 1800, passingScore: 850 };
  const attempt = gradeExamAttempt({ config, contentsByProjectId: {}, durationSec: 60 });
  assert.deepEqual(attempt.config, config);
});

test('changing the system time does not move the exam clock', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    const clock = createExamClock(90);
    mock.timers.setTime(1_000_000 + 20 * 60 * 1000);
    assert.ok(clock.elapsed() < 100);
  } finally {
    mock.timers.reset();
  }
});

test('Excel instructions do not print the formula they ask for', () => {
  const printed = ALL_MOS_PROJECTS.flatMap((project) => (project.kind === 'sheet' ? project.tasks : []))
    .filter((task) => /=[A-Z][A-Z.]*\(|=[A-H]\d+[*+\-/]/.test(`${task.instruction}\n${task.instructionEn ?? ''}`));
  assert.deepEqual(printed.map((task) => task.id), []);
});

test('an exam submitted while it is being left is not saved again as a draft', async () => {
  for (const step of ['flush', 'confirm'] as const) {
    let submitted = false;
    let saves = 0;
    const outcome = await leaveExam({
      isSubmitted: () => submitted,
      flushEdits: async () => { if (step === 'flush') submitted = true; },
      confirm: async () => { submitted = true; return true; },
      save: async () => { saves += 1; return true; },
    });
    assert.equal(outcome, 'submitted', step);
    assert.equal(saves, 0, step);
  }
});

test('leaving an exam reports whether the draft was kept', async () => {
  const leave = (confirmed: boolean, saved: boolean) => leaveExam({ isSubmitted: () => false, flushEdits: () => Promise.reject(new Error('closed')), confirm: async () => confirmed, save: async () => saved });
  assert.equal(await leave(true, true), 'left');
  assert.equal(await leave(true, false), 'unsaved');
  assert.equal(await leave(false, true), 'stayed');
});

test('a draft is only kept while the exam is open and something changed', () => {
  const fresh = createDraftGate(false);
  assert.equal(fresh.canSave(), false);
  fresh.touch();
  assert.equal(fresh.canSave(), true);
  fresh.submit();
  assert.equal(fresh.canSave(), false);
  fresh.reopen();
  assert.equal(fresh.canSave(), true);
  fresh.leave();
  assert.equal(fresh.canSave(), false);
  assert.equal(createDraftGate(true).canSave(), true);
});

test('an editor closed by Restart Project cannot bring its old content back', () => {
  const gate = createDraftGate(true);
  assert.equal(gate.accepts('p1', 0), true);
  gate.restart('p1');
  assert.equal(gate.accepts('p1', 0), false);
  assert.equal(gate.accepts('p1', 1), true);
  assert.equal(gate.accepts('p2', 0), true);
});

test('open documents are flushed at once when their page goes away', () => {
  const registry = createDocumentCloseRegistry();
  const saved: string[] = [];
  registry.register(async () => { saved.push('page'); return true; });
  registry.register(() => { throw new Error('closed'); });
  const release = registry.register(async (close) => { saved.push(`editor:${close}`); return true; });
  registry.flush();
  release();
  assert.deepEqual(saved, ['editor:false', 'page']);
});

test('slide text that is still being typed is part of the saved presentation', () => {
  const deck = { slides: [{ id: 'a', elements: [{ id: 't', text: 'Old' }] }, { id: 'b', elements: [] }] } as unknown as PresentationData;
  assert.equal(withPendingText(deck, { elementId: 't', text: 'New' }).slides[0].elements[0].text, 'New');
  assert.equal(withPendingText(deck, { elementId: 'other', text: 'New' }), deck);
  assert.equal(withPendingText(deck, null), deck);
});
