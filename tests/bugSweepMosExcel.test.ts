import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_MOS_PROJECTS, gradeSingleTask } from '../src/lib/mos/grader.ts';
import type { MosExcelProject } from '../src/lib/mos/types.ts';
import type { SheetContent } from '../src/lib/storage.ts';

const excelProjects = ALL_MOS_PROJECTS.filter((project): project is MosExcelProject => project.kind === 'sheet');
const generated = excelProjects.filter((project) => project.tasks[0].applySampleSolution);
const projectOf = (taskId: string) => excelProjects.find((project) => project.tasks.some((task) => task.id === taskId))!;

function answer(taskId: string, formulas: Record<string, string>, sheetName?: string) {
  const project = projectOf(taskId);
  const content = project.createStarter();
  const { workbook } = content;
  const sheet = sheetName ? Object.values(workbook.sheets).find((item) => item.name === sheetName)! : workbook.sheets[workbook.sheetOrder[0]];
  for (const [address, f] of Object.entries(formulas)) {
    const row = Number(address.slice(1)) - 1;
    const column = address.charCodeAt(0) - 65;
    sheet.cellData[row] = { ...sheet.cellData[row], [column]: { ...sheet.cellData[row]?.[column], v: undefined, f } };
  }
  return gradeSingleTask(project, taskId, content).passed;
}

const down = (column: string, first: number, last: number, formula: (row: number) => string) =>
  Object.fromEntries(Array.from({ length: last - first + 1 }, (_, index) => [`${column}${first + index}`, formula(first + index)]));

function mutateFormulas(content: SheetContent, mutate: (formula: string) => string) {
  let changed = false;
  for (const sheet of Object.values(content.workbook.sheets)) {
    for (const row of Object.values(sheet.cellData)) {
      for (const cell of Object.values(row)) {
        if (!cell.f) continue;
        const next = mutate(cell.f);
        if (next !== cell.f) changed = true;
        cell.f = next;
      }
    }
  }
  return changed;
}

test('formulas filled down with shared formula ids are graded like typed formulas', () => {
  let checked = 0;
  for (const project of generated) {
    for (const task of project.tasks) {
      const content = project.createStarter();
      task.applySampleSolution!(content);
      let filled = false;
      for (const sheet of Object.values(content.workbook.sheets)) {
        for (const column of [5, 6, 7]) {
          if (![3, 4, 5, 6, 7].every((row) => sheet.cellData[row]?.[column]?.f)) continue;
          filled = true;
          sheet.cellData[3][column].si = `fill-${column}`;
          for (const row of [4, 5, 6, 7]) {
            const { f: _formula, ...rest } = sheet.cellData[row][column];
            sheet.cellData[row][column] = { ...rest, si: `fill-${column}` };
          }
        }
      }
      if (!filled) continue;
      checked += 1;
      const before = JSON.stringify(content);
      assert.equal(gradeSingleTask(project, task.id, content).passed, true, task.id);
      assert.equal(JSON.stringify(content), before);
    }
  }
  assert.ok(checked >= 500);

  const project = projectOf('e1-t3');
  const content = project.createStarter();
  const sheet = content.workbook.sheets[content.workbook.sheetOrder[0]];
  sheet.cellData[2][5] = { f: '=D3*E3', si: 'm' };
  for (const row of [3, 4, 5, 6, 7]) sheet.cellData[row][5] = { si: 'm' };
  assert.equal(gradeSingleTask(project, 'e1-t3', content).passed, true);
  sheet.cellData[2][5].f = '=$D$3*E3';
  assert.equal(gradeSingleTask(project, 'e1-t3', content).passed, false);
});

test('wrong answers that contain the expected function are rejected', () => {
  const wrong: Array<[string, Record<string, string>, string?]> = [
    ['e2-t2', down('G', 3, 8, (row) => `=IF(F${row}<700,"Đạt","Chưa đạt")`)],
    ['e2-t2', down('G', 3, 8, (row) => `=IF(F${row}>700,"Đạt","Chưa đạt")`)],
    ['e2-t3', { I3: '=COUNTIF(F3:F8,"<700")' }],
    ['e2-t4', { I4: '=SUMIF(C3:C8,"MOS-B",F3:F8)' }],
    ['e3-t3', down('G', 3, 7, (row) => `=IF(F${row}<200,"Nhập thêm","Ổn định")`)],
    ['e3-t4', down('H', 3, 7, (row) => `=VLOOKUP(B${row},BangGia!$A$2:$B$5,1,FALSE)`)],
    ['e3-t4', down('H', 3, 7, (row) => `=VLOOKUP(B${row},BangGia!$A$2:$B$5,2)`)],
    ['e6a-t1', down('D', 3, 6, (row) => `=C${row}-B${row}`)],
    ['e6a-t2', down('E', 3, 6, (row) => `=B${row}/C${row}`)],
    ['e7a-t1', down('D', 3, 7, (row) => `=C${row}*15%`)],
    ['e7a-t3', { B9: '=SUMIF(B3:B7,"Offline",C3:C7)' }],
    ['ee1-t1', { H3: '=SUMIFS(E3:E10,B3:B10,"Miền Nam",C3:C10,"Chưa đạt")' }],
    ['ee1-t2', { H4: '=COUNTIFS(B3:B10,"Miền Nam",E3:E10,">100000000")' }],
    ['ee1-t3', { H5: '=INDEX(B3:B10,MATCH(MAX(D3:D10),D3:D10,0))' }],
    ['ee1-t4', down('F', 3, 10, (row) => `=IF(AND(D${row}>=9,E${row}>=1),"Tiêu chuẩn","Thưởng cao")`)],
    ['ee2-t2', down('D', 3, 6, (row) => `=IFERROR(VLOOKUP(B${row},DanhMuc!$A$2:$B$4,1,TRUE),99)`)],
    ['ee2-t4', down('F', 3, 6, (row) => `=IF(D${row}>0,"Thiếu giá","Hợp lệ")`)],
    ['ee4-t1', down('E', 3, 6, (row) => `=IF(OR(C${row}>=1,D${row}>=1),"Ưu tiên","Tiêu chuẩn")`)],
    ['ee4-t2', down('F', 3, 6, (row) => `=ROUND(AVERAGE(C${row}:D${row}),0)`)],
    ['ee5-t4', down('E', 3, 5, (row) => `=C${row}-B${row}/B${row}`), 'TongHop6Thang'],
  ];
  for (const [taskId, formulas, sheet] of wrong) assert.equal(answer(taskId, formulas, sheet), false, `${taskId}: ${Object.values(formulas)[0]}`);
});

test('equivalent formulas are accepted', () => {
  const right: Array<[string, Record<string, string>, string?]> = [
    ['e1-t3', down('F', 3, 8, (row) => `=product($E${row};$D${row})`)],
    ['e1-t4', { F9: '=SUM($F$3:$F$8)', F11: '=AVERAGE(F3:F8)', F12: '=MAX(F3:F5,F6:F8)' }],
    ['e2-t2', down('G', 3, 8, (row) => `=IF(F${row}<700,"Chưa đạt","Đạt")`)],
    ['e2-t3', { I3: '=COUNTIF(G3:G8,"Đạt")' }],
    ['e3-t3', down('G', 3, 7, (row) => `=IF(20>F${row};"Nhập thêm";"Ổn định")`)],
    ['e3-t4', down('H', 3, 7, (row) => `=VLOOKUP($B${row},BangGia!A:B,2,0)`)],
    ['e7a-t1', down('D', 3, 7, (row) => `=0.05*C${row}`)],
    ['ee1-t2', { H4: '=COUNTIFS(E3:E10,">=100000000",B3:B10,"Miền Nam")' }],
    ['ee3-t2', down('E', 3, 7, (row) => `=(B${row}-C${row})/B${row}`)],
    ['ee3-t3', down('F', 3, 7, (row) => `=RANK.EQ(D${row},D$3:D$7,0)`)],
    ['ee5-t4', down('E', 3, 5, (row) => `=C${row}/B${row}-1`), 'TongHop6Thang'],
  ];
  for (const [taskId, formulas, sheet] of right) assert.equal(answer(taskId, formulas, sheet), true, `${taskId}: ${Object.values(formulas)[0]}`);
});

test('every generated Excel task rejects mutated answers and accepts restyled ones', () => {
  const mutations: Record<string, (formula: string) => string> = {
    'strict comparison': (formula) => formula.replace(/>=(?=\d)/, '>'),
    'threshold off by one': (formula) => formula.replace(/>=(\d+)/, (_, digits: string) => `>=${Number(digits) + 1}`),
    'lookup column': (formula) => formula.replace(/,2,FALSE\)/, ',1,FALSE)'),
    'approximate match': (formula) => formula.replace(/,2,FALSE\)/, ',2,TRUE)'),
    'wrong fallback': (formula) => formula.replace(/(LOOKUP\(.*),0\)$/, '$1,1)'),
    'wrong operator': (formula) => formula.replace(/^=D(\d)\*E/, '=D$1+E'),
    'short range': (formula) => formula.replace(/F3:F8/g, 'F3:F7'),
    'wrong group': (formula) => formula.replace(/(C3:C8,)"[^"]+"/, '$1"khác"'),
  };
  const restyles: Record<string, (formula: string) => string> = {
    absolute: (formula) => formula.replace(/(?<![A-Z$!])([A-H])(\d)(?!\d)/g, '$$$1$2'),
    lowercase: (formula) => formula.replace(/[A-Z.]+(?=\()/g, (name) => name.toLowerCase()),
    semicolons: (formula) => formula.replace(/"[^"]*"|,/g, (part) => (part === ',' ? ' ; ' : part)),
  };
  const counts: Record<string, number> = {};
  for (const project of generated.filter((_, index) => index % 3 === 0)) {
    for (const task of project.tasks) {
      for (const [name, mutate] of [...Object.entries(mutations), ...Object.entries(restyles)]) {
        const content = project.createStarter();
        task.applySampleSolution!(content);
        if (!mutateFormulas(content, mutate)) continue;
        counts[name] = (counts[name] ?? 0) + 1;
        const { passed } = gradeSingleTask(project, task.id, content);
        assert.equal(passed, name in restyles, `${task.id}: ${name}`);
      }
    }
  }
  for (const name of [...Object.keys(mutations), ...Object.keys(restyles)]) assert.ok(counts[name] > 0, name);
});

test('freezing one row does not satisfy a two-row freeze', () => {
  let checked = 0;
  for (const project of generated) {
    const task = project.tasks[0];
    if (project.level !== 'associate' || !task.instruction.includes('A3')) continue;
    const content = project.createStarter();
    task.applySampleSolution!(content);
    const sheet = content.workbook.sheets[content.workbook.sheetOrder[0]];
    sheet.freeze = { xSplit: 0, ySplit: 1, startRow: 1, startColumn: 0 };
    assert.equal(gradeSingleTask(project, task.id, content).passed, false, task.id);
    checked += 1;
  }
  assert.ok(checked > 0);
});

test('limits are tested between whole numbers', () => {
  for (const limit of ['>699', '>=699.1', '>=699.5', '>699.9']) assert.equal(answer('e2-t2', down('G', 3, 8, (row) => `=IF(F${row}${limit},"Đạt","Chưa đạt")`)), false, limit);
  assert.equal(answer('ee4-t1', down('E', 3, 6, (row) => `=IF(OR(C${row}>8.4,D${row}>=8.5),"Ưu tiên","Tiêu chuẩn")`)), false);
});

test('prefixes found with FIND are accepted for hyphenated codes', () => {
  assert.equal(answer('e3-t1', down('B', 3, 7, (row) => `=LEFT(A${row},FIND("-",A${row})-1)`)), true);
  assert.equal(answer('e3-t1', down('B', 3, 7, (row) => `=LEFT(A${row},FIND("-",A${row}))`)), false);
  let checked = 0;
  for (const project of generated) {
    for (const task of project.tasks) {
      const content = project.createStarter();
      task.applySampleSolution!(content);
      if (!mutateFormulas(content, (formula) => formula.replace(/LEFT\((A\d),2\)/, 'LEFT($1,FIND("-",$1)-1)'))) continue;
      checked += 1;
      assert.equal(gradeSingleTask(project, task.id, content).passed, true, task.id);
    }
  }
  assert.ok(checked > 100);
});

test('ranges far larger than the sheet are graded quickly and correctly', () => {
  const started = performance.now();
  assert.equal(answer('e3-t4', down('H', 3, 7, (row) => `=VLOOKUP(B${row},BangGia!$A$1:$Z$4999,2,FALSE)`)), true);
  assert.equal(answer('e2-t3', { I3: '=COUNTIF(F3:F1000,">=700")' }), true);
  assert.equal(answer('ee1-t1', { H3: '=SUMIFS(E3:E4000,B3:B4000,"Miền Bắc",C3:C4000,"Đạt")' }), true);
  assert.ok(performance.now() - started < 2000);
});

test('the average must not be rounded when the task asks for the average', () => {
  assert.equal(answer('e1-t4', { F9: '=SUM(F3:F8)', F11: '=ROUND(AVERAGE(F3:F8),0)', F12: '=MAX(F3:F8)' }), false);
});
