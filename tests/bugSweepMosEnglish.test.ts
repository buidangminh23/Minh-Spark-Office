import assert from 'node:assert/strict';
import test from 'node:test';
import { MOS_DRILLS } from '../src/lib/mos/drills.ts';
import { drillInEnglish } from '../src/lib/mos/drillsEnglish.ts';
import { gradeDetailEn, taskHintEn, taskRibbonPathEn } from '../src/lib/mos/englishContent.ts';
import { ALL_MOS_PROJECTS, buildPresetSession, gradeSingleTask, sessionLabel } from '../src/lib/mos/grader.ts';
import { solutionForTask } from '../src/lib/mos/solutions.ts';

const VIETNAMESE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const withoutFileText = (text: string) => text.replace(/“[^”]*”|"[^"]*"|\[[^\]]*\]|(?<=Use this value exactly: ).*/g, '');

test('ribbon paths, hints and check results have an English form', () => {
  const leftovers = new Set<string>();
  for (const project of ALL_MOS_PROJECTS) {
    const starter = project.createStarter();
    for (const task of project.tasks) {
      const grade = gradeSingleTask(project, task.id, starter);
      for (const text of [taskRibbonPathEn(task, project.track), taskHintEn(task, project.track), gradeDetailEn(grade, task)]) {
        assert.ok(text.trim().length > 0, task.id);
        if (VIETNAMESE.test(withoutFileText(text))) leftovers.add(`${task.id}: ${text}`);
      }
      const solution = solutionForTask(task, project, 'en');
      assert.ok(solution.steps.length > 0, task.id);
      for (const step of solution.steps) if (VIETNAMESE.test(withoutFileText(step))) leftovers.add(`${task.id}: ${step}`);
    }
  }
  assert.deepEqual([...leftovers].slice(0, 5), []);
});

test('every quiz question is fully available in English', () => {
  for (const question of MOS_DRILLS) {
    const english = drillInEnglish(question);
    assert.notEqual(english, question, question.id);
    assert.equal(english.answerIndex, question.answerIndex);
    assert.equal(new Set(english.options).size, 4, question.id);
    assert.doesNotMatch([english.prompt, ...english.options, english.explanation].join(' '), VIETNAMESE, question.id);
  }
});

test('session names follow the selected language', () => {
  const scope = { track: 'word', version: '365', level: 'associate', examNumber: 2 } as const;
  const stored = buildPresetSession('certiport-exam', { ...scope, lang: 'vi' });
  assert.doesNotMatch(sessionLabel(stored, 'vi', 'en'), VIETNAMESE);
  assert.equal(sessionLabel(stored, 'vi', 'vi'), stored.label);
  for (const format of ['certiport-exam', 'guided-training', 'speed-sprint', 'domain-focus', 'weak-review', 'single-project'] as const) {
    assert.doesNotMatch(buildPresetSession(format, { ...scope, lang: 'en' }).label, VIETNAMESE, format);
  }
});
