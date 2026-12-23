import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_MOS_PROJECTS, gradeProject } from '../src/lib/mos/grader.ts';

test('no project task passes on its untouched starter and the grader leaves the starter unchanged', () => {
  for (const project of ALL_MOS_PROJECTS) {
    const starter = project.createStarter();
    const before = JSON.stringify(starter);
    const grade = gradeProject(project, starter);
    assert.equal(grade.passedCount, 0, project.id);
    assert.equal(JSON.stringify(starter), before, project.id);
  }
});

test('every provided sample solution passes its own task and the whole project at once', () => {
  let solved = 0;
  for (const project of ALL_MOS_PROJECTS) {
    if (project.tasks.some((task) => !task.applySampleSolution)) continue;
    const content = project.createStarter();
    for (const task of project.tasks) task.applySampleSolution!(content as never);
    const grade = gradeProject(project, content);
    assert.equal(grade.passedCount, grade.totalCount, project.id);
    for (const task of project.tasks) {
      const single = project.createStarter();
      task.applySampleSolution!(single as never);
      assert.equal(gradeProject(project, single).tasks.find((item) => item.taskId === task.id)?.passed, true, task.id);
    }
    solved += 1;
  }
  assert.ok(solved >= 500);
});
