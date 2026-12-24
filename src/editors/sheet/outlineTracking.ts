import { CommandType, ICommandService, IUndoRedoService } from '@univerjs/core';
import type { createUniver } from '@univerjs/presets';
import { shiftGroups, type OutlineAxis, type OutlineGroup, type SheetOutline } from './sheetOutline';

type Univer = Pick<ReturnType<typeof createUniver>['univer'], '__getInjector'>;
type SheetShift = { sheetId: string; axis: OutlineAxis; at: number; delta: number };
type OutlineParams = { unitId: string; subUnitId: string; outline: SheetOutline };
export type OutlineRemoval = { key: string; before: OutlineGroup[]; after: OutlineGroup[] };

export const SET_OUTLINE_OPERATION = 'sheet.operation.office23-set-outline';

export function trackOutlineShift(outline: SheetOutline, removals: readonly OutlineRemoval[], { sheetId, axis, at, delta }: SheetShift, isUndoing: boolean): { outline: SheetOutline; removals: readonly OutlineRemoval[] } {
  const before = outline[axis];
  const key = `${sheetId}|${axis}|${at}|${Math.abs(delta)}`;
  const last = removals.at(-1);
  const isRestoring = isUndoing && delta > 0 && last?.key === key;
  const after = isRestoring && last.after === before ? last.before : before.length ? shiftGroups(before, at, delta) : before;
  const isRemoving = !isUndoing && delta < 0;
  return {
    outline: after === before ? outline : { ...outline, [axis]: after },
    removals: isRestoring ? removals.slice(0, -1) : isRemoving ? [...removals.slice(-49), { key, before, after }] : removals,
  };
}

export function registerOutlineOperation(univer: Univer, write: (sheetId: string, outline: SheetOutline) => void) {
  return univer.__getInjector().get(ICommandService).registerCommand({
    id: SET_OUTLINE_OPERATION,
    type: CommandType.OPERATION,
    handler: (_accessor, params?: object) => {
      const { subUnitId, outline } = params as OutlineParams;
      write(subUnitId, outline);
      return true;
    },
  });
}

export function commitOutline(univer: Univer, unitId: string, sheetId: string, before: SheetOutline, after: SheetOutline) {
  const injector = univer.__getInjector();
  const change = (outline: SheetOutline) => ({ id: SET_OUTLINE_OPERATION, params: { unitId, subUnitId: sheetId, outline } satisfies OutlineParams });
  const redo = change(after);
  if (!injector.get(ICommandService).syncExecuteCommand(redo.id, redo.params)) return;
  injector.get(IUndoRedoService).pushUndoRedo({ unitID: unitId, redoMutations: [redo], undoMutations: [change(before)] });
}
