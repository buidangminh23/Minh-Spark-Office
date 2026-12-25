import { ICommandService, IUniverInstanceService, UniverInstanceType, type Workbook } from '@univerjs/core';
import type { createUniver } from '@univerjs/presets';
import { RemoveSheetMutation, SetWorksheetActiveOperation } from '@univerjs/sheets';

type Univer = Pick<ReturnType<typeof createUniver>['univer'], '__getInjector'>;

export function leaveSheetBeforeRemoval(univer: Univer) {
  const injector = univer.__getInjector();
  const commands = injector.get(ICommandService);
  return commands.beforeCommandExecuted((command) => {
    if (command.id !== RemoveSheetMutation.id) return;
    const { unitId, subUnitId } = command.params as { unitId: string; subUnitId: string };
    const workbook = injector.get(IUniverInstanceService).getUnit<Workbook>(unitId, UniverInstanceType.UNIVER_SHEET);
    if (workbook?.getActiveSheet()?.getSheetId() !== subUnitId) return;
    const sheets = workbook.getSheets();
    const at = sheets.findIndex((sheet) => sheet.getSheetId() === subUnitId);
    const isOpen = (sheet: (typeof sheets)[number]) => !sheet.isSheetHidden();
    const next = sheets.slice(at + 1).find(isOpen) ?? sheets.slice(0, at).reverse().find(isOpen);
    if (next) commands.syncExecuteCommand(SetWorksheetActiveOperation.id, { unitId, subUnitId: next.getSheetId() });
  });
}
