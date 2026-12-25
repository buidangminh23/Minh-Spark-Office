import { resetStyle } from '../../lib/xlsxCellParts';
import type { ParityContext } from './useSheetParity';

export function clearColumnFormats(worksheet: ParityContext['fWorksheet'], range: ParityContext['fRange']) {
  const { startRow, endRow, startColumn, endColumn } = range.getRange();
  const whole = startRow === 0 && endRow >= worksheet.getMaxRows() - 1;
  for (let column = startColumn; column <= endColumn; column += 1) {
    const style = worksheet.getColumnDefaultStyle(column);
    if (!style || typeof style === 'string') continue;
    if (whole) {
      worksheet.setColumnDefaultStyle(column, null as never);
      continue;
    }
    const rows = endRow - startRow + 1;
    const reset = resetStyle(Object.keys(style));
    worksheet.getRange(startRow, column, rows, 1).setValues(Array.from({ length: rows }, () => [{ s: reset }]) as never);
  }
}
