import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { wordXmlPlainText } from '../src/lib/mos/examPackImport.ts';
import { keepImportedProjects, readImportedProjects } from '../src/lib/mos/importedDraft.ts';
import { buildImportedProject, importedSourcesFor } from '../src/lib/mos/importedProjects.ts';
import type { FileContent } from '../src/lib/storage.ts';

const starter = { kind: 'doc', json: '<p>gốc</p>', page: { header: '', footer: '' } } as unknown as FileContent;
const project = (id: string) => buildImportedProject({
  id, track: 'word', level: 'associate', order: 1, examLabel: 'Exam 1', projectLabel: 'Project 1', fileName: 'a.docx', scenario: 's', starter,
  items: [{ title: 't', instruction: 'Gõ “Xin chào”', copyTokens: ['Xin chào'] }],
});

test('a paused imported exam can be rebuilt and graded after a reload', async () => {
  const projects = [project('p1'), project('p2')];
  assert.equal(await keepImportedProjects('u', importedSourcesFor(['p1'], projects)), true);
  const [restored, ...rest] = await readImportedProjects('u');
  assert.equal(rest.length, 0);
  assert.equal(restored.id, 'p1');
  assert.equal(restored.title, projects[0].title);
  assert.deepEqual(restored.createStarter(), starter);
  const task = restored.tasks[0];
  assert.equal(task.check(starter as never).passed, false);
  assert.equal(task.check({ ...starter, json: '<p>Xin chào</p>' } as never).passed, true);
  assert.equal(importedSourcesFor(['p1'], [restored]).length, 1);
  assert.deepEqual(await readImportedProjects(null), []);
  await keepImportedProjects('u', []);
  assert.deepEqual(await readImportedProjects('u'), []);
});

test('imported question text decodes escaped entities only once', () => {
  assert.equal(wordXmlPlainText('<w:t>&amp;lt;b&amp;gt; &lt;i&gt;</w:t>'), '&lt;b&gt; <i>');
});
