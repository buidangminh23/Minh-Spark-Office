import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_MOS_PROJECTS, gradeSingleTask } from '../src/lib/mos/grader.ts';
import type { DocContent } from '../src/lib/storage.ts';

type DocNode = { type: string; attrs?: Record<string, unknown>; marks?: Array<{ type: string; attrs?: Record<string, unknown> }>; content?: DocNode[] };

const wordTasks = ALL_MOS_PROJECTS.flatMap((project) => (project.kind === 'doc' ? project.tasks.map((task) => ({ project, task })) : []));

function gradeChanged(pattern: RegExp, change: (content: DocContent) => void, solved = true) {
  const matching = wordTasks.filter(({ task }) => pattern.test(task.instruction) && (!solved || task.applySampleSolution));
  assert.ok(matching.length > 0, String(pattern));
  return matching.map(({ project, task }) => {
    const content = project.createStarter() as DocContent;
    if (solved) task.applySampleSolution!(content as never);
    change(content);
    return { id: task.id, passed: gradeSingleTask(project, task.id, content).passed };
  });
}

const accepted = (grades: Array<{ id: string; passed: boolean }>) => grades.filter((grade) => grade.passed).map((grade) => grade.id);
const refused = (grades: Array<{ id: string; passed: boolean }>) => grades.filter((grade) => !grade.passed).map((grade) => grade.id);

function walk(node: DocNode, visit: (node: DocNode) => void) {
  visit(node);
  for (const child of node.content ?? []) walk(child, visit);
}

test('Word answers with the wrong setting are rejected', () => {
  const wrong: Array<[string, RegExp, (content: DocContent) => void]> = [
    ['compact spacing instead of Open', /Thoáng \(Open\)/, (content) => { content.page!.spacingId = 'compact'; }],
    ['bevel instead of Shadow or Glow', /Đổ bóng \(Shadow\)/, (content) => { (content.page as Record<string, unknown>).effect = 'bevel'; }],
    ['page numbers off with a roman format', /bật Số trang và chọn định dạng số La Mã/, (content) => { content.page!.pageNumbers = false; }],
    ['page numbers off with a start number', /đánh số trang bắt đầu từ/, (content) => { content.page!.pageNumbers = false; }],
    ['page break at the top of the document', /Ngắt trang \(Page Break\) trước mục/, (content) => {
      const json = content.json as DocNode;
      json.content = [{ type: 'pageBreak' }, ...json.content!.filter((node) => node.type !== 'pageBreak')];
    }],
    ['index entry on another term', /làm mục chỉ mục/, (content) => walk(content.json as DocNode, (node) => {
      if (!/index(Entry|Mark)/.test(node.type)) return;
      for (const key of Object.keys(node.attrs ?? {})) if (typeof node.attrs![key] === 'string') node.attrs![key] = 'zzz';
    })],
  ];
  for (const [name, pattern, change] of wrong) assert.deepEqual(accepted(gradeChanged(pattern, change)), [], name);
});

test('a lone page break is not a cover page', () => {
  assert.deepEqual(accepted(gradeChanged(/Trang bìa/, (content) => {
    (content.json as DocNode).content!.unshift({ type: 'pageBreak' });
  }, false)), []);
});

test('columns made with the app column section count as columns', () => {
  const grades = gradeChanged(/bố cục trang hiển thị dạng Hai cột/, (content) => {
    content.page!.columns = 1;
    const json = content.json as DocNode;
    content.json = { type: 'doc', content: [{ type: 'columnSection', attrs: { count: 2 }, content: json.content }] } as never;
  }, false);
  assert.deepEqual(refused(grades), []);
});

test('only a page break before the named section counts as a page break', () => {
  const place = (kind: string | null, position: 'before' | 'end') => (content: DocContent) => {
    content.page!.lineNumbers = true;
    const blocks = (content.json as DocNode).content!;
    const target = blocks.findIndex((node) => node.type === 'heading' && JSON.stringify(node).includes('Phần 2'));
    blocks.splice(position === 'end' ? blocks.length : target, 0, { type: 'pageBreak', ...(kind ? { attrs: { kind } } : {}) });
  };
  const pattern = /ngay trước “Phần 2: Quy trình ứng phó sự cố”/;
  for (const kind of [null, 'page']) assert.deepEqual(refused(gradeChanged(pattern, place(kind, 'before'), false)), [], String(kind));
  for (const kind of ['column', 'wrap', 'continuous']) assert.equal(accepted(gradeChanged(pattern, place(kind, 'before'), false)).length, 0, kind);
  assert.equal(accepted(gradeChanged(pattern, place('page', 'end'), false)).length, 0);
});
