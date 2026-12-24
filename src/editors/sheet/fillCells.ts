import type { createUniver } from '@univerjs/presets';
import { shiftFormulaReferences } from './formulaShift';
import { copiedCell, type CellInput } from './sheetUiHelpers';

type UniverApi = ReturnType<typeof createUniver>['univerAPI'];
type Worksheet = NonNullable<ReturnType<NonNullable<ReturnType<UniverApi['getActiveWorkbook']>>['getActiveSheet']>>;
type Box = { startRow: number; endRow: number; startColumn: number; endColumn: number };

export const copyCellContent = (worksheet: Worksheet, row: number, column: number): CellInput =>
  copiedCell(worksheet.getSheet().getCellRaw(row, column), worksheet.getRange(row, column, 1, 1).getRawValue(), true);

export function fillFromEdge(worksheet: Worksheet, box: Box, direction: 'down' | 'right') {
  const isDown = direction === 'down';
  const rows = box.endRow - box.startRow + 1;
  const columns = box.endColumn - box.startColumn + 1;
  if (isDown ? rows > 1 : columns > 1) {
    const edge = worksheet.getRange(box.startRow, box.startColumn, isDown ? 1 : rows, isDown ? columns : 1);
    void edge.autoFill(worksheet.getRange(box.startRow, box.startColumn, rows, columns), 'COPY' as Parameters<typeof edge.autoFill>[1]);
    return;
  }
  const rowOffset = isDown ? 1 : 0;
  const columnOffset = 1 - rowOffset;
  if (box.startRow < rowOffset || box.startColumn < columnOffset) return;
  for (let row = box.startRow; row <= box.endRow; row += 1) {
    for (let column = box.startColumn; column <= box.endColumn; column += 1) {
      const formula = worksheet.getRange(row - rowOffset, column - columnOffset, 1, 1).getFormula();
      worksheet.getRange(row, column, 1, 1).setValue(formula ? shiftFormulaReferences(formula, rowOffset, columnOffset) : copyCellContent(worksheet, row - rowOffset, column - columnOffset));
    }
  }
}
