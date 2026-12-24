import { useEffect, useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import type { SheetPrintSettings } from '../../lib/storage';
import type { SheetData, WorkbookData } from '../../lib/sheetTypes';
import { exportSheetToStyledHtml } from '../../lib/xlsxConvert';
import { PrintDialog } from '../../components/print/PrintDialog';
import type { PrintItem, PrintSettings, PrintSlice, PrintSource } from '../../components/print/printTypes';
import type { MarginPreset, PaperKey } from '../../lib/print/printLayout';
import { normalizeWatermark } from '../../lib/watermark';
import { printRowWindow, printScalePercent, printScaleToStore, rowSpanBounds, upperRangeText, type RowSpanBounds } from './sheetDialogHelpers';

type SheetScope = 'active' | 'all';
type AreaMode = 'data' | 'selection' | 'custom';

type MeasuredSheet = {
  key: string;
  header: string;
  tableOpen: string;
  colgroup: string;
  rows: string[];
  spans: RowSpanBounds;
  tops: number[];
  bottoms: number[];
  stamp: string;
  forced: number[];
  width: number;
  height: number;
};

const EDGE = 0.5;

function splitSheetHtml(html: string) {
  const parsed = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const wrap = parsed.body.firstElementChild!;
  const table = wrap.querySelector('table');
  const header = table?.previousElementSibling?.outerHTML ?? '';
  const stamp = table?.nextElementSibling?.outerHTML ?? '';
  const colgroup = table?.querySelector('colgroup')?.outerHTML ?? '';
  const rowEls = Array.from(table?.querySelectorAll('tbody > tr') ?? []);
  const rows = rowEls.map((row) => row.outerHTML);
  const spans = rowSpanBounds(rowEls.map((row) => Math.max(1, ...Array.from(row.querySelectorAll('[rowspan]')).map((cell) => Number(cell.getAttribute('rowspan')) || 1))));
  const tableOpen = table ? `<table style="${table.getAttribute('style') ?? ''}">` : '<table>';
  return { header, stamp, colgroup, rows, spans, tableOpen };
}

function measureSheet(key: string, html: string): MeasuredSheet {
  const parts = splitSheetHtml(html);
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;visibility:hidden;width:max-content;pointer-events:none;background:#fff';
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    const origin = host.getBoundingClientRect().top;
    const rowEls = Array.from(host.querySelectorAll('tbody > tr'));
    const tops = rowEls.map((row) => row.getBoundingClientRect().top - origin);
    const bottoms = rowEls.map((row) => row.getBoundingClientRect().bottom - origin);
    const forced = rowEls.flatMap((row, index) => (row.hasAttribute('data-page-break') ? [tops[index]] : []));
    return { key, ...parts, tops, bottoms, forced, width: Math.ceil(host.scrollWidth), height: Math.ceil(host.scrollHeight) };
  } finally {
    host.remove();
  }
}

function sliceHtml(sheet: MeasuredSheet, slice: PrintSlice, repeatRows: number) {
  const end = slice.offsetPx + slice.heightPx;
  const repeat = slice.part > 0 ? Math.min(repeatRows, sheet.rows.length) : 0;
  const titles = sheet.rows.slice(0, repeat);
  const { rows, shift } = printRowWindow(sheet.tops, sheet.bottoms, sheet.spans, slice.offsetPx, slice.heightPx, repeat);
  const body = rows.map((index) => sheet.rows[index]);
  const table = (content: string[]) => `${sheet.tableOpen}${sheet.colgroup}<tbody>${content.join('')}</tbody></table>`;
  const header = slice.offsetPx < EDGE ? sheet.header : '';
  const lastBottom = sheet.bottoms[sheet.bottoms.length - 1] ?? 0;
  const stamp = end >= sheet.height - EDGE || lastBottom <= end + EDGE ? sheet.stamp : '';
  if (!shift) return `${header}${table([...titles, ...body])}${stamp}`;
  return `${header}${titles.length ? table(titles) : ''}<div style="overflow:hidden"><div style="margin-top:${-shift}px">${table(body)}${stamp}</div></div>`;
}

function repeatHeight(sheet: MeasuredSheet, rows: number) {
  if (rows <= 0 || !sheet.rows.length) return 0;
  const last = Math.min(rows, sheet.rows.length) - 1;
  return sheet.bottoms[last] - sheet.tops[0];
}

function toItem(sheet: MeasuredSheet, repeatRows: number): PrintItem {
  return {
    key: sheet.key,
    size: { w: sheet.width, h: sheet.height },
    breaks: sheet.bottoms,
    forcedBreaks: sheet.forced,
    repeatPx: repeatHeight(sheet, repeatRows),
    slicesSelf: true,
    render: (slice) => <div className="mp-sheet-html" style={{ width: sheet.width }} dangerouslySetInnerHTML={{ __html: sliceHtml(sheet, slice, repeatRows) }} />,
  };
}

type Props = {
  workbook: WorkbookData;
  activeSheetId: string;
  title: string;
  activeRangeA1: string;
  settings: SheetPrintSettings;
  onSaveSettings: (next: SheetPrintSettings) => void;
  onDownloadHtml: (next: SheetPrintSettings) => void;
  onClose: () => void;
};

export function SheetPrintDialog({ workbook, activeSheetId, title, activeRangeA1, settings, onSaveSettings, onDownloadHtml, onClose }: Props) {
  const [scope, setScope] = useState<SheetScope>('active');
  const [areaMode, setAreaMode] = useState<AreaMode>(settings.printArea ? 'custom' : 'data');
  const [customArea, setCustomArea] = useState(settings.printArea ?? '');
  const [gridlines, setGridlines] = useState(settings.showGridlines);
  const [repeatRows, setRepeatRows] = useState(settings.printTitleRows ?? 0);
  const [headings, setHeadings] = useState(Boolean(settings.printHeadings));
  const [measured, setMeasured] = useState<MeasuredSheet[] | null>(null);
  const [paper, setPaper] = useState<Pick<PrintSettings, 'paper' | 'orientation' | 'marginPreset' | 'customMargins' | 'scaleMode' | 'customScale'> | null>(null);
  const initial = useMemo<Partial<PrintSettings>>(() => {
    const next: Partial<PrintSettings> = { paper: (settings.paper ?? settings.paperSize) as PaperKey, orientation: settings.orientation };
    if (settings.marginPreset) next.marginPreset = settings.marginPreset as MarginPreset;
    if (settings.customMargins) next.customMargins = settings.customMargins;
    if (settings.scaleMode) next.scaleMode = settings.scaleMode;
    if (settings.customScale) next.customScale = printScalePercent(settings.customScale);
    return next;
  }, [settings]);

  const printArea = areaMode === 'selection' ? activeRangeA1 : areaMode === 'custom' ? customArea.trim() : '';
  const sheetIds = useMemo(
    () => (scope === 'all' ? workbook.sheetOrder.filter((id) => workbook.sheets[id] && !workbook.sheets[id].hidden) : [activeSheetId]),
    [scope, workbook, activeSheetId],
  );

  useEffect(() => {
    setMeasured(null);
    const timer = window.setTimeout(() => {
      const result = sheetIds
        .map((id) => workbook.sheets[id] as SheetData | undefined)
        .filter((sheet): sheet is SheetData => Boolean(sheet))
        .map((sheet) =>
          measureSheet(
            sheet.id,
            exportSheetToStyledHtml(workbook, sheet, {
              title,
              showGridlines: gridlines,
              printArea: scope === 'active' ? printArea : settings.printAreas?.[sheet.id],
              fitToPage: false,
              pageBreakRows: settings.pageBreaks?.[sheet.id],
              showHeadings: headings,
              signedBy: settings.signedBy,
              signedRole: settings.signedRole,
              signedAt: settings.signedAt,
              standalone: false,
            }),
          ),
        );
      setMeasured(result);
    }, 30);
    return () => window.clearTimeout(timer);
  }, [sheetIds, workbook, title, gridlines, printArea, scope, settings.signedBy, settings.signedRole, settings.signedAt, settings.pageBreaks, settings.printAreas, headings]);

  const source: PrintSource = useMemo(
    () => ({
      kind: 'sheet',
      title,
      flowsVertically: true,
      loading: measured === null,
      items: (measured ?? []).map((sheet) => toItem(sheet, repeatRows + (headings ? 1 : 0))),
      bands: { header: settings.header, footer: settings.footer, sheet: workbook.sheets[activeSheetId]?.name ?? '', file: title },
      watermark: normalizeWatermark(settings.watermark),
    }),
    [title, measured, repeatRows, headings, settings.header, settings.footer, settings.watermark, workbook, activeSheetId],
  );

  const persisted = (): SheetPrintSettings => ({
    ...settings,
    showGridlines: gridlines,
    printArea: areaMode === 'data' ? '' : printArea,
    printTitleRows: repeatRows,
    printHeadings: headings,
    ...(paper
      ? {
          paper: paper.paper,
          paperSize: (['A4', 'A3', 'Letter'] as const).includes(paper.paper as 'A4') ? (paper.paper as SheetPrintSettings['paperSize']) : settings.paperSize,
          orientation: paper.orientation === 'portrait' || paper.orientation === 'landscape' ? paper.orientation : settings.orientation,
          marginPreset: paper.marginPreset,
          customMargins: paper.customMargins,
          scaleMode: paper.scaleMode,
          customScale: printScaleToStore(paper.customScale),
        }
      : {}),
  });

  const close = () => {
    const next = persisted();
    if (JSON.stringify(next) !== JSON.stringify(settings)) onSaveSettings(next);
    onClose();
  };

  const extra = (
    <>
      <h3>Bảng tính</h3>
      <div className="mp-field">
        <span>Trang tính</span>
        <div className="mp-segment" role="radiogroup" aria-label="Trang tính">
          {([['active', 'Đang mở'], ['all', 'Tất cả']] as const).map(([value, label]) => (
            <button key={value} role="radio" aria-checked={scope === value} className={scope === value ? 'on' : ''} onClick={() => setScope(value)}>{label}</button>
          ))}
        </div>
      </div>
      {scope === 'active' && (
        <div className="mp-field">
          <span>Vùng in</span>
          <div className="mp-segment" role="radiogroup" aria-label="Vùng in">
            {([['data', 'Toàn bộ dữ liệu'], ['selection', 'Vùng đang chọn'], ['custom', 'Nhập vùng']] as const).map(([value, label]) => (
              <button key={value} role="radio" aria-checked={areaMode === value} className={areaMode === value ? 'on' : ''} onClick={() => setAreaMode(value)}>{label}</button>
            ))}
          </div>
          {areaMode === 'selection' && <span className="mp-hint">Đang chọn {activeRangeA1}</span>}
          {areaMode === 'custom' && <input className="text-field" value={customArea} onChange={(e) => setCustomArea(upperRangeText(e.target.value))} placeholder="Ví dụ A1:H40" aria-label="Vùng in" />}
        </div>
      )}
      <label className="mp-field">
        <span>Lặp lại dòng tiêu đề trên mọi trang</span>
        <select className="text-field" value={repeatRows} onChange={(e) => setRepeatRows(Number(e.target.value))}>
          <option value={0}>Không lặp</option>
          {[...new Set([1, 2, 3, 4, 5, repeatRows])].filter((n) => n > 0).map((n) => <option key={n} value={n}>{n} dòng đầu</option>)}
        </select>
      </label>
      <label className="mp-check"><input type="checkbox" checked={gridlines} onChange={(e) => setGridlines(e.target.checked)} /><span>In đường kẻ ô</span></label>
      <label className="mp-check"><input type="checkbox" checked={headings} onChange={(e) => setHeadings(e.target.checked)} /><span>In tiêu đề hàng và cột (A, B, 1, 2)</span></label>
      <button className="btn mp-auto-btn" onClick={() => onDownloadHtml(persisted())}><Download size={14} /><span>Tải bản in HTML</span></button>
    </>
  );

  return (
    <PrintDialog
      source={source}
      onClose={close}
      extraOptions={extra}
      initial={initial}
      onSettingsChange={(s) =>
        setPaper((prev) => {
          const next = { paper: s.paper, orientation: s.orientation, marginPreset: s.marginPreset, customMargins: s.customMargins, scaleMode: s.scaleMode, customScale: s.customScale };
          return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
        })
      }
    />
  );
}
