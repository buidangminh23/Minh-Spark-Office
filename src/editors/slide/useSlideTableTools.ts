import { useEffect, useRef, useState } from 'react';
import {
  cellAnchor, cellRange, clearTableCells, deleteTableColumns, deleteTableRows, insertTableColumns, insertTableRows, isSingleCell, mergeTableCells,
  moveTableCell, pasteTableCells, setTableCell, splitTableCell, tabTableCell, type TableCell, type TableDirection, type TableRange,
} from '../../lib/slideTableOps';
import type { SlideElement } from '../../lib/slideTypes';

type CellSelection = { elementId: string; from: TableCell; to: TableCell };

export interface SlideTableTools {
  elementId: string | null;
  range: TableRange | null;
  active: TableCell | null;
  editing: boolean;
  canMerge: boolean;
  canSplit: boolean;
  splitting: { rows: number; cols: number } | null;
  select: (elementId: string, from: TableCell, to?: TableCell) => void;
  selectAll: () => void;
  extendTo: (cell: TableCell) => void;
  clearSelection: () => void;
  startEdit: (seed?: string) => void;
  stopEdit: () => void;
  setText: (value: string) => void;
  move: (direction: TableDirection, extend: boolean) => void;
  tab: (backwards: boolean) => void;
  clearText: () => void;
  pasteCells: (texts: string[][]) => void;
  merge: () => void;
  openSplit: () => void;
  closeSplit: () => void;
  split: (rows: number, cols: number) => void;
  insertRows: (side: 'before' | 'after') => void;
  insertColumns: (side: 'before' | 'after') => void;
  deleteRows: () => void;
  deleteColumns: () => void;
}

interface TableToolDeps {
  element: SlideElement | null;
  update: (id: string, patch: Partial<SlideElement>) => void;
  beginInteraction: () => void;
  endInteraction: () => void;
  notify: (message: string) => void;
}

export function useSlideTableTools({ element, update, beginInteraction, endInteraction, notify }: TableToolDeps): SlideTableTools {
  const [cells, setCells] = useState<CellSelection | null>(null);
  const [editing, setEditing] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const holding = useRef(false);
  const release = () => {
    if (!holding.current) return;
    holding.current = false;
    endInteraction();
  };
  const table = element?.type === 'table' && element.tableData?.length && !element.locked ? element : null;
  const tableId = table?.id ?? null;
  useEffect(() => {
    setCells((current) => (current && current.elementId !== tableId ? null : current));
    setEditing(false);
    setSplitOpen(false);
    release();
  }, [tableId]);

  const picked = table && cells?.elementId === table.id ? cells : null;
  const range = table && picked ? cellRange(table, picked.from, picked.to) : null;
  const active = table && picked && range ? cellAnchor(table, picked.from) : null;
  const canSplit = Boolean(table && range && isSingleCell(table, range));

  const place = (from: TableCell, to: TableCell = from) => {
    if (table) setCells({ elementId: table.id, from, to });
  };
  const commit = (patch: Partial<SlideElement> | null) => {
    if (table && patch) update(table.id, patch);
    return Boolean(table && patch);
  };
  const stopEdit = () => {
    setEditing(false);
    release();
  };
  const insert = (axis: 'rows' | 'columns', side: 'before' | 'after') => {
    if (!table || !range) return;
    const [first, last] = axis === 'rows' ? [range.top, range.bottom] : [range.left, range.right];
    const at = side === 'before' ? first : last + 1;
    const count = last - first + 1;
    if (!commit(axis === 'rows' ? insertTableRows(table, at, count) : insertTableColumns(table, at, count))) {
      notify('Bảng tối đa 75 hàng và 75 cột');
      return;
    }
    const end = at + count - 1;
    if (axis === 'rows') place({ row: at, col: range.left }, { row: end, col: range.right });
    else place({ row: range.top, col: at }, { row: range.bottom, col: end });
  };
  const remove = (axis: 'rows' | 'columns') => {
    if (!table || !range) return;
    const patch = axis === 'rows' ? deleteTableRows(table, range.top, range.bottom) : deleteTableColumns(table, range.left, range.right);
    if (!commit(patch)) {
      notify('Bảng phải còn ít nhất một hàng và một cột');
      return;
    }
    place({ row: range.top, col: range.left });
  };

  return {
    elementId: tableId,
    range,
    active,
    editing: editing && Boolean(active),
    canMerge: Boolean(range) && !canSplit,
    canSplit,
    splitting: splitOpen && range && canSplit ? { rows: range.bottom - range.top + 1, cols: range.right - range.left + 1 } : null,
    select: (elementId, from, to = from) => {
      stopEdit();
      setCells({ elementId, from, to });
    },
    selectAll: () => {
      if (table) place({ row: 0, col: 0 }, { row: table.tableData!.length - 1, col: Math.max(0, ...table.tableData!.map((row) => row.length)) - 1 });
    },
    extendTo: (cell) => {
      if (picked && (picked.to.row !== cell.row || picked.to.col !== cell.col)) place(picked.from, cell);
    },
    clearSelection: () => {
      stopEdit();
      setCells(null);
    },
    startEdit: (seed) => {
      if (!table) return;
      const cell = active ?? { row: 0, col: 0 };
      if (!holding.current) {
        holding.current = true;
        beginInteraction();
      }
      place(cell);
      setEditing(true);
      if (seed !== undefined) commit(setTableCell(table, cell, seed));
    },
    stopEdit,
    setText: (value) => {
      if (table && active) commit(setTableCell(table, active, value));
    },
    move: (direction, extend) => {
      if (!table || !picked) return;
      const next = moveTableCell(table, extend ? picked.to : picked.from, direction);
      place(extend ? picked.from : next, next);
    },
    tab: (backwards) => {
      if (!table || !picked) return;
      const next = tabTableCell(table, picked.from, backwards);
      if (next) place(next);
      else if (!backwards && commit(insertTableRows(table, table.tableData!.length))) place({ row: table.tableData!.length, col: 0 });
    },
    clearText: () => {
      if (table && range) commit(clearTableCells(table, range));
    },
    pasteCells: (texts) => {
      if (!table || !range || !texts.length) return;
      if (!commit(pasteTableCells(table, { row: range.top, col: range.left }, texts))) {
        notify('Bảng tối đa 75 hàng và 75 cột');
        return;
      }
      place({ row: range.top, col: range.left }, { row: range.top + texts.length - 1, col: range.left + Math.max(...texts.map((line) => line.length)) - 1 });
    },
    merge: () => {
      if (table && range && commit(mergeTableCells(table, range))) place({ row: range.top, col: range.left });
    },
    openSplit: () => setSplitOpen(true),
    closeSplit: () => setSplitOpen(false),
    split: (rows, cols) => {
      setSplitOpen(false);
      if (!table || !range || (rows === 1 && cols === 1)) return;
      if (commit(splitTableCell(table, { row: range.top, col: range.left }, rows, cols))) place({ row: range.top, col: range.left });
      else notify('Bảng tối đa 75 hàng và 75 cột');
    },
    insertRows: (side) => insert('rows', side),
    insertColumns: (side) => insert('columns', side),
    deleteRows: () => remove('rows'),
    deleteColumns: () => remove('columns'),
  };
}
