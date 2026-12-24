import { useEffect, useState } from 'react';
import { FileSpreadsheet, Upload, X } from 'lucide-react';
import { pickFile } from '../../../lib/download';
import { type FileMeta } from '../../../lib/storage';
import { useDoc, type MergeData } from '../DocContext';
import { parseDelimited } from '../docTools';
import { guessFieldMap } from '../mailMerge';
import { recordsFromRows, workbookRows } from '../mergeTable';
import { decodeDelimitedBytes } from '../../../lib/delimitedTable';
import { readWithSheetJs } from '../../../lib/sheetJsReader';
import { useDialogKeys } from './useDialogKeys';

async function readSpreadsheetFile(file: File): Promise<MergeData> {
  if (/\.(csv|txt|tsv)$/i.test(file.name)) {
    const parsed = parseDelimited(decodeDelimitedBytes(await file.arrayBuffer()).text);
    return { ...parsed, source: file.name };
  }
  const XLSX = await import('xlsx');
  const book = await readWithSheetJs(XLSX, await file.arrayBuffer(), file.name.split('.').pop()!.toLowerCase(), { dateNF: 'dd/mm/yyyy' });
  const visible = book.SheetNames.find((_, index) => !book.Workbook?.Sheets?.[index]?.Hidden) ?? book.SheetNames[0];
  const sheet = book.Sheets[visible];
  for (const cell of Object.values(sheet)) if (cell?.t === 'n' && Number.isSafeInteger(cell.v) && /E\+/.test(cell.w ?? '')) cell.w = String(cell.v);
  return { ...recordsFromRows(XLSX.utils.sheet_to_json<string[]>(sheet, { header: 1, raw: false, defval: '' })), source: file.name };
}

export function MailMergeDialog({ onClose }: { onClose: () => void }) {
  const ctx = useDoc();
  const [sheets, setSheets] = useState<FileMeta[]>([]);
  const [data, setData] = useState<MergeData | null>(ctx.merge);
  const [error, setError] = useState('');

  useEffect(() => {
    void ctx.storage.listFiles().then((files) => setSheets(files.filter((f) => f.kind === 'sheet' && !f.deletedAt)));
  }, [ctx.storage]);

  const loadSheet = async (meta: FileMeta) => {
    const content = await ctx.storage.loadContent(meta.id);
    if (content?.kind !== 'sheet') return setError('Không đọc được bảng tính này.');
    const { formatCellDisplay } = await import('../../../lib/xlsxConvert');
    setData({ ...recordsFromRows(workbookRows(content.workbook, formatCellDisplay)), source: meta.name });
    setError('');
  };

  const upload = async () => {
    const file = await pickFile('.csv,.tsv,.txt,.xlsx,.xls');
    if (!file) return;
    try {
      setData(await readSpreadsheetFile(file));
      setError('');
    } catch (err) {
      setError((err as Error).message || 'Không đọc được tệp.');
    }
  };

  const keys = useDialogKeys(onClose);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section {...keys} style={{ outline: 'none' }} className="dialog wide" role="dialog" aria-modal="true" aria-label="Chọn danh sách người nhận">
        <button className="dialog-close icon-btn" onClick={onClose} aria-label="Đóng"><X size={18} /></button>
        <h2>Trộn thư — chọn danh sách người nhận</h2>
        <div className="dialog-subtitle">Dòng đầu tiên là tên cột. Mỗi dòng tiếp theo tạo ra một bản tài liệu.</div>
        <div className="merge-sources">
          <button className="btn" onClick={() => void upload()}><Upload size={14} /> Tải tệp CSV / Excel</button>
          {sheets.map((sheet) => <button key={sheet.id} className="btn" onClick={() => void loadSheet(sheet)}><FileSpreadsheet size={14} color="#107c41" /> {sheet.name}</button>)}
        </div>
        {error && <div className="form-error">{error}</div>}
        {data && (
          <div className="merge-preview">
            <div className="merge-preview-head">{data.source} — {data.rows.length} bản ghi, {data.headers.length} trường</div>
            <div className="merge-table-wrap">
              <table>
                <thead><tr>{data.headers.map((h) => <th key={h}>{h}</th>)}</tr></thead>
                <tbody>{data.rows.slice(0, 6).map((row, i) => <tr key={i}>{data.headers.map((h) => <td key={h}>{row[h]}</td>)}</tr>)}</tbody>
              </table>
            </div>
          </div>
        )}
        <div className="dialog-actions">
          <button className="btn" onClick={onClose}>Huỷ</button>
          <button className="btn btn-primary" disabled={!data?.rows.length} onClick={() => { if (data) ctx.setMerge({ ...data, excluded: [], fieldMap: guessFieldMap(data.headers) }); ctx.setMergePreview(null); ctx.ui.toast('Đã nạp danh sách. Vào tab Gửi thư → Chèn trường.'); onClose(); }}>Dùng danh sách này</button>
        </div>
      </section>
    </div>
  );
}
