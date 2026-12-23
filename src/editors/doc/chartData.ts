import type { Node as PMNode } from '@tiptap/pm/model';
import { shapeOf } from '../../lib/docShapeBlocks';
import { chartInfo } from '../../lib/docxChart';
import { openChartBook } from '../../lib/docxChartBook';
import { chartCountsByFormula, chartProblem, chartTable, chartWorkbook, draftFromTable, writeChart } from '../../lib/docxChartEdit';
import type { DocCtx } from './DocContext';
import { chartNumber } from './insertCharts';
import { commitShape } from './shapeBoxes';

export const chartKeys = (node: PMNode | null | undefined): string[] => {
  const objects = node?.type.name === 'shapeGroup' ? shapeOf(node.attrs)?.objects : undefined;
  return Object.entries(objects ?? {}).flatMap(([key, object]) => (object.kind === 'chart' ? [key] : []));
};

function placeOf(doc: PMNode, pos: number, source: PMNode['attrs']): number | undefined {
  const same = (node: PMNode | null) => node?.attrs.wordShape === source.wordShape && node?.attrs.wordObjects === source.wordObjects;
  if (same(doc.nodeAt(pos))) return pos;
  let found: number | undefined;
  doc.descendants((node, at) => {
    if (found === undefined && same(node)) found = at;
    return found === undefined;
  });
  return found;
}

export async function editChartData(ctx: DocCtx, pos: number, key: string) {
  const { editor, ui } = ctx;
  const source = editor.state.doc.nodeAt(pos)?.attrs ?? {};
  const shape = shapeOf(source);
  const object = shape?.objects?.[key];
  const info = object && chartInfo(object);
  if (!shape || !object || !info) return;
  if (!info.editable) {
    ui.toast('Biểu đồ này chưa sửa được số liệu, dữ liệu gốc vẫn được giữ khi lưu.', true);
    return;
  }
  const { draft } = info;
  const book = await openChartBook(chartWorkbook(object));
  const read = (values: Record<string, string | boolean>) => draftFromTable(draft, String(values.title), String(values.data), chartNumber);
  const chosen = await ui.ask({
    title: 'Sửa biểu đồ',
    wide: true,
    fields: [
      { name: 'title', label: 'Tiêu đề', type: draft.title.includes('\n') ? 'textarea' : 'text', value: draft.title },
      { name: 'data', label: 'Dữ liệu: dòng đầu là tên chuỗi, mỗi dòng sau là một nhóm, các ô cách nhau bằng dấu chấm phẩy', type: 'textarea', value: chartTable(draft) },
      ...(chartCountsByFormula(object, book) ? [{ name: 'freeze', label: 'Thay công thức bằng số trong bảng Excel kèm theo', type: 'checkbox' as const, value: false }] : []),
    ],
    confirmText: 'Áp dụng',
    validate: (values) => chartProblem(object, read(values), book, values.freeze === true),
  });
  if (!chosen) return;
  const next = await writeChart(object, read(chosen), book, chosen.freeze === true);
  const at = next === object || editor.isDestroyed ? undefined : placeOf(editor.state.doc, pos, source);
  if (at !== undefined) commitShape(editor, at, { ...shape, objects: { ...shape.objects, [key]: next } });
}
