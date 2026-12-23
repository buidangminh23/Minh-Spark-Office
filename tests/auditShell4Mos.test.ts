import assert from 'node:assert/strict';
import test from 'node:test';
import { scopeHeaderFooter } from '../src/editors/slide/slidePaneLogic.ts';
import { ALL_MOS_PROJECTS } from '../src/lib/mos/grader.ts';
import type { SlideContent } from '../src/lib/storage.ts';
import type { HeaderFooterSettings } from '../src/lib/slideTypes.ts';

const footerTasks = ALL_MOS_PROJECTS.filter((project) => project.track === 'powerpoint').flatMap((project) => project.tasks.flatMap((task) => {
  if (!task.applySampleSolution) return [];
  const solved = project.createStarter() as SlideContent;
  task.applySampleSolution(solved as never);
  const settings = solved.presentation.headerFooter;
  return settings ? [{ project, task, solved, settings }] : [];
}));

const scoped = (content: SlideContent, index: number, settings: HeaderFooterSettings): SlideContent => ({
  ...content,
  presentation: scopeHeaderFooter({ ...content.presentation, headerFooter: undefined }, index, settings, false),
});

test('a footer applied only to one slide satisfies every task that does not ask for all slides', () => {
  assert.ok(footerTasks.length > 20);
  for (const { task, solved, settings } of footerTasks) {
    assert.ok(solved.presentation.slides.length > 1, task.id);
    for (const index of [0, solved.presentation.slides.length - 1]) {
      assert.equal(task.check(scoped(solved, index, settings) as never).passed, true, `${task.id} slide ${index + 1}`);
    }
  }
});

test('wrong footer text, missing numbers, or halves split between slides still fail', () => {
  for (const { task, solved, settings } of footerTasks.filter((item) => item.settings.showFooter)) {
    const wrong = { ...settings, footerText: 'sai' };
    assert.equal(task.check(scoped(solved, 1, wrong) as never).passed, false, task.id);
    if (!settings.showSlideNumber) continue;
    const textOnly = scoped(solved, 0, { ...settings, showSlideNumber: false });
    assert.equal(task.check(textOnly as never).passed, false, task.id);
    const split = { ...textOnly, presentation: scopeHeaderFooter(textOnly.presentation, 1, wrong, false) };
    assert.equal(task.check(split as never).passed, false, task.id);
  }
});

test('a deck-wide footer overridden on every slide no longer counts', () => {
  const { task, solved } = footerTasks.find((item) => item.settings.showFooter)!;
  const slides = solved.presentation.slides.map((slide) => ({ ...slide, headerFooter: { showFooter: false, showSlideNumber: false, footerText: '' } }));
  assert.equal(task.check({ ...solved, presentation: { ...solved.presentation, slides } } as never).passed, false);
});

const associate = (id: string) => ALL_MOS_PROJECTS.flatMap((project) => project.tasks.map((task) => ({ project, task }))).find((item) => item.task.id === id)!;

for (const [id, settings] of [
  ['p1-t5', { showSlideNumber: true, showFooter: true, footerText: 'Office 23 MOS' }],
  ['p4-t5', { showDate: true, hideOnTitle: true }],
  ['p6-t5', { showFooter: true, footerText: 'Khóa 2026' }],
] as const) {
  test(`${id} accepts settings applied to one slide`, () => {
    const { project, task } = associate(id);
    const starter = project.createStarter() as SlideContent;
    assert.equal(task.check(starter as never).passed, false);
    assert.equal(task.check(scoped(starter, 1, settings) as never).passed, true);
  });
}
