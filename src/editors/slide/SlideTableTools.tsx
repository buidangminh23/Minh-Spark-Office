import { useEffect, useState } from 'react';
import { ArrowDownToLine, ArrowLeftToLine, ArrowRightToLine, ArrowUpToLine, Columns3, Rows3, TableCellsMerge, TableCellsSplit } from 'lucide-react';
import { clampInt } from './slideDialogMath';
import { Dialog, DialogButtons, Field } from './ribbonParts';
import { useSharedText } from './useSharedText';
import type { SlideTableTools } from './useSlideTableTools';

const MAX_SPLIT = 20;

export function SharedTextarea({ value, onChange, ...rest }: { value: string; onChange: (value: string) => void; className: string; placeholder?: string; 'aria-label'?: string }) {
  const { ref, field } = useSharedText<HTMLTextAreaElement>(value, onChange);
  return <textarea ref={ref} {...rest} {...field} />;
}

export function TableCellEditor({ value, onChange, onDone, onTab }: { value: string; onChange: (value: string) => void; onDone: () => void; onTab: (backwards: boolean) => void }) {
  const { ref, field } = useSharedText<HTMLTextAreaElement>(value, onChange);
  useEffect(() => {
    const input = ref.current;
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(input.value.length, input.value.length);
  }, [ref]);
  return (
    <textarea
      ref={ref}
      className="ppt-table-editor"
      aria-label="Nội dung ô"
      {...field}
      onBlur={onDone}
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== 'Escape' && event.key !== 'Tab')) return;
        event.preventDefault();
        event.stopPropagation();
        onDone();
        if (event.key === 'Tab') onTab(event.shiftKey);
      }}
    />
  );
}

function SplitCellsForm({ initial, onClose, onSplit }: { initial: { rows: number; cols: number }; onClose: () => void; onSplit: (rows: number, cols: number) => void }) {
  const merged = initial.rows * initial.cols > 1;
  const [cols, setCols] = useState(merged ? initial.cols : 2);
  const [rows, setRows] = useState(merged ? initial.rows : 1);
  return (
    <Dialog title="Tách ô" onClose={onClose} width={340} footer={<DialogButtons onCancel={onClose} onOk={() => onSplit(rows, cols)} />}>
      <div className="ppx-grid-2" onKeyDown={(event) => event.key === 'Enter' && onSplit(rows, cols)}>
        <Field label="Số cột">
          <input className="ppt-input" type="number" autoFocus onFocus={(event) => event.target.select()} min={1} max={MAX_SPLIT} value={cols} onChange={(event) => setCols(clampInt(Number(event.target.value), 1, MAX_SPLIT, 1))} />
        </Field>
        <Field label="Số hàng">
          <input className="ppt-input" type="number" min={1} max={MAX_SPLIT} value={rows} onChange={(event) => setRows(clampInt(Number(event.target.value), 1, MAX_SPLIT, 1))} />
        </Field>
      </div>
    </Dialog>
  );
}

export function SplitCellsDialog({ tools }: { tools: SlideTableTools }) {
  return tools.splitting ? <SplitCellsForm initial={tools.splitting} onClose={tools.closeSplit} onSplit={tools.split} /> : null;
}

export function TableRibbonGroups({ tools }: { tools: SlideTableTools }) {
  const picked = Boolean(tools.range);
  return (
    <>
      <div className="ppt-ribbon-group">
        <div className="ppt-group-content">
          <button type="button" className="ppt-tool-btn ppt-table-command" disabled={!tools.canMerge} onClick={tools.merge} title="Gộp các ô đang chọn (kéo qua các ô để chọn)">
            <TableCellsMerge size={16} /> Gộp ô
          </button>
          <button type="button" className="ppt-tool-btn ppt-table-command" disabled={!tools.canSplit} onClick={tools.openSplit} title="Tách ô đang chọn thành nhiều hàng, nhiều cột">
            <TableCellsSplit size={16} /> Tách ô…
          </button>
        </div>
        <div className="ppt-group-footer">Gộp & Tách ô</div>
      </div>
      <div className="ppt-ribbon-group">
        <div className="ppt-group-content">
          <button type="button" className="ppt-tool-btn" disabled={!picked} onClick={() => tools.insertRows('before')} title="Chèn hàng phía trên"><ArrowUpToLine size={16} /></button>
          <button type="button" className="ppt-tool-btn" disabled={!picked} onClick={() => tools.insertRows('after')} title="Chèn hàng phía dưới"><ArrowDownToLine size={16} /></button>
          <button type="button" className="ppt-tool-btn" disabled={!picked} onClick={() => tools.insertColumns('before')} title="Chèn cột bên trái"><ArrowLeftToLine size={16} /></button>
          <button type="button" className="ppt-tool-btn" disabled={!picked} onClick={() => tools.insertColumns('after')} title="Chèn cột bên phải"><ArrowRightToLine size={16} /></button>
          <button type="button" className="ppt-tool-btn is-danger" disabled={!picked} onClick={tools.deleteRows} title="Xóa các hàng đang chọn"><Rows3 size={16} color="#DC2626" /></button>
          <button type="button" className="ppt-tool-btn is-danger" disabled={!picked} onClick={tools.deleteColumns} title="Xóa các cột đang chọn"><Columns3 size={16} color="#DC2626" /></button>
        </div>
        <div className="ppt-group-footer">Tại ô đang chọn</div>
      </div>
    </>
  );
}

export function TableContextItems({ tools, onClose }: { tools: SlideTableTools; onClose: () => void }) {
  if (!tools.range) return null;
  const run = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <>
      <button type="button" className="ppt-ctx-item" disabled={!tools.canMerge} onClick={run(tools.merge)}><TableCellsMerge size={16} /> <span>Gộp ô</span></button>
      <button type="button" className="ppt-ctx-item" disabled={!tools.canSplit} onClick={run(tools.openSplit)}><TableCellsSplit size={16} /> <span>Tách ô…</span></button>
      <div className="ppt-ctx-divider" />
      <button type="button" className="ppt-ctx-item" onClick={run(() => tools.insertRows('before'))}><ArrowUpToLine size={16} /> <span>Chèn hàng phía trên</span></button>
      <button type="button" className="ppt-ctx-item" onClick={run(() => tools.insertRows('after'))}><ArrowDownToLine size={16} /> <span>Chèn hàng phía dưới</span></button>
      <button type="button" className="ppt-ctx-item" onClick={run(() => tools.insertColumns('before'))}><ArrowLeftToLine size={16} /> <span>Chèn cột bên trái</span></button>
      <button type="button" className="ppt-ctx-item" onClick={run(() => tools.insertColumns('after'))}><ArrowRightToLine size={16} /> <span>Chèn cột bên phải</span></button>
      <button type="button" className="ppt-ctx-item is-danger" onClick={run(tools.deleteRows)}><Rows3 size={16} /> <span>Xóa hàng</span></button>
      <button type="button" className="ppt-ctx-item is-danger" onClick={run(tools.deleteColumns)}><Columns3 size={16} /> <span>Xóa cột</span></button>
      <div className="ppt-ctx-divider" />
    </>
  );
}
