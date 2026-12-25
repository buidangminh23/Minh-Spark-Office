import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_MOS_PROJECTS, gradeSingleTask } from '../src/lib/mos/grader.ts';
import type { SlideContent } from '../src/lib/storage.ts';

type Slide = SlideContent['presentation']['slides'][number];

const pptTasks = ALL_MOS_PROJECTS.flatMap((project) => (project.kind === 'slide' ? project.tasks.map((task) => ({ project, task })) : []));

function gradeChanged(pattern: RegExp, change: (slides: Slide[], content: SlideContent) => void) {
  const matching = pptTasks.filter(({ task }) => pattern.test(task.instruction) && task.applySampleSolution);
  assert.ok(matching.length > 0, String(pattern));
  return matching.map(({ project, task }) => {
    const content = project.createStarter() as SlideContent;
    task.applySampleSolution!(content as never);
    change(content.presentation.slides, content);
    return { id: task.id, passed: gradeSingleTask(project, task.id, content).passed };
  });
}

const accepted = (grades: Array<{ id: string; passed: boolean }>) => grades.filter((grade) => grade.passed).map((grade) => grade.id);
const refused = (grades: Array<{ id: string; passed: boolean }>) => grades.filter((grade) => !grade.passed).map((grade) => grade.id);

const moveToFirstSlide = (type: string) => (slides: Slide[]) => {
  const source = slides.find((slide) => slide.elements.some((element) => element.type === type))!;
  const element = source.elements.find((item) => item.type === type)!;
  source.elements = source.elements.filter((item) => item !== element);
  slides[0].elements.push(element);
};

function replaceLinks(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (typeof record[key] === 'string' && /^https?:/.test(record[key])) record[key] = 'https://example.com';
    else replaceLinks(record[key]);
  }
}

test('PowerPoint answers on the wrong slide or with the wrong value are rejected', () => {
  const wrong: Array<[string, RegExp, (slides: Slide[]) => void]> = [
    ['table on slide 1', /số 3.*Bảng \(Table\)/, moveToFirstSlide('table')],
    ['another link address', /siêu liên kết “https/, replaceLinks],
    ['slide 1 hidden instead of the appendix', /ẩn trang phụ lục “/, (slides) => slides.forEach((slide, index) => { slide.hidden = index === 0; })],
    ['push instead of fade or wipe', /Fade\) hoặc (Quét|Lau)/, (slides) => slides.forEach((slide) => { slide.transition!.type = 'push'; })],
    ['comment on another slide', /Nhận xét \(Comment\) rà soát trên Slide 1/, (slides) => {
      const comments = slides.flatMap((slide) => slide.comments ?? []);
      slides.forEach((slide) => { slide.comments = []; });
      slides[2].comments = comments;
    }],
  ];
  for (const [name, pattern, change] of wrong) assert.deepEqual(accepted(gradeChanged(pattern, change)), [], name);
});

test('a slide inserted earlier does not make correct work on a named slide fail', () => {
  const grades = gradeChanged(/Slide 2.*(Animation|Hoạt hình)|(Animation|Hoạt hình).*Slide 2/, (slides) => {
    slides.splice(1, 0, { ...structuredClone(slides[2]), id: 'inserted', elements: [] });
  });
  assert.deepEqual(refused(grades), []);
});
