import { openExternalLink } from '../../../lib/externalLinks';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, BookText, Download, Globe, ListX, RotateCw, Search, Bold, ChevronDown, ChevronUp, ClipboardPaste, Code, Copy, Heading1, Heading2, Heading3, Highlighter, Image as ImageIcon, Italic, Link2, List, ListOrdered, ListTodo, ListTree, MessageSquarePlus, Minus, Quote, Scissors, Sigma, Sparkles, Strikethrough, Table, Type, Underline, X, Calendar, ScissorsLineDashed, BarChart3, Languages, Settings2, Trash2, FileText, Info, AlertTriangle, EyeOff, QrCode, Clock, CheckCircle2, UserCheck, GitBranch, Printer, Presentation } from 'lucide-react';
import { useEditorState } from '@tiptap/react';
import { NodeSelection } from '@tiptap/pm/state';
import { chartKeys, editChartData } from '../chartData';
import { searchKey } from '../search';
import { useDoc } from '../DocContext';
import { addComment, copySelection, editLink, imageSettings, insertDateTime, insertFootnote, insertImageFromDevice, pastePlainText, pasteRich } from '../actions';
import { insertChip } from '../actionsExtra';
import { safeImageSrc } from '../safeUrl';

const STATUS_CHIP_OPTIONS = ['Bản nháp', 'Đang làm', 'Chờ ký duyệt', 'Đã duyệt'];

export function FindBar() {
  const { editor, view, setView } = useDoc();
  const [term, setTerm] = useState(() => {
    const { from, to, empty } = editor.state.selection;
    return empty ? '' : editor.state.doc.textBetween(from, to, ' ').slice(0, 100);
  });
  const [replacement, setReplacement] = useState('');
  const [options, setOptions] = useState({ matchCase: false, wholeWord: false, regex: false });
  const input = useRef<HTMLInputElement | null>(null);
  const state = useEditorState({ editor, selector: ({ editor: e }) => {
    const s = searchKey.getState(e.state);
    return { count: s?.results.length ?? 0, index: s?.index ?? -1, error: s?.error ?? null };
  } });
  useEffect(() => {
    editor.commands.setSearch(term, options);
  }, [editor, term, options]);
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
    return () => { editor.commands.clearSearch(); };
  }, [editor]);
  const close = () => {
    setView({ showFind: false });
    editor.commands.focus();
  };
  const toggle = (key: keyof typeof options) => setOptions({ ...options, [key]: !options[key] });
  return (
    <div className="find-bar" role="search" onKeyDown={(e) => { if (e.key === 'Escape') close(); }}>
      <div className="find-row">
        <input ref={input} className="text-field" placeholder="Tìm trong tài liệu" value={term} aria-label="Tìm" onChange={(e) => setTerm(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') editor.commands.gotoMatch(e.shiftKey ? -1 : 1); }} />
        <span className="find-count">{state.error ? 'Biểu thức lỗi' : term ? `${state.count ? state.index + 1 : 0}/${state.count}` : ''}</span>
        <button className="icon-btn" title="Kết quả trước (Shift+Enter)" aria-label="Trước" disabled={!state.count} onClick={() => editor.commands.gotoMatch(-1)}><ChevronUp size={15} /></button>
        <button className="icon-btn" title="Kết quả sau (Enter)" aria-label="Sau" disabled={!state.count} onClick={() => editor.commands.gotoMatch(1)}><ChevronDown size={15} /></button>
        <button className="icon-btn" title="Đóng (Esc)" aria-label="Đóng" onClick={close}><X size={15} /></button>
      </div>
      <div className="find-options">
        <button type="button" className={`find-opt ${options.matchCase ? 'on' : ''}`} title="Phân biệt hoa/thường" onClick={() => toggle('matchCase')}>Aa</button>
        <button type="button" className={`find-opt ${options.wholeWord ? 'on' : ''}`} title="Khớp nguyên từ" onClick={() => toggle('wholeWord')}>ab|</button>
        <button type="button" className={`find-opt ${options.regex ? 'on' : ''}`} title="Biểu thức chính quy" onClick={() => toggle('regex')}>.*</button>
        <button type="button" className="find-opt link" onClick={() => setView({ findReplace: !view.findReplace })}>{view.findReplace ? 'Ẩn thay thế' : 'Thay thế…'}</button>
      </div>
      {view.findReplace && (
        <div className="find-row">
          <input className="text-field" placeholder="Thay bằng" value={replacement} aria-label="Thay bằng" onChange={(e) => setReplacement(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && editor.commands.replaceMatch(replacement)} />
          <button className="btn" disabled={!state.count} onClick={() => editor.commands.replaceMatch(replacement)}>Thay</button>
          <button className="btn" disabled={!state.count} onClick={() => editor.commands.replaceAllMatches(replacement)}>Thay tất cả</button>
        </div>
      )}
    </div>
  );
}

const usePosition = (anchor: { left: number; top: number } | null, ref: React.RefObject<HTMLDivElement | null>) => {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const left = anchor?.left;
  const top = anchor?.top;
  useLayoutEffect(() => {
    if (left === undefined || top === undefined) return setPos(null);
    const rect = ref.current?.getBoundingClientRect();
    const next = rect
      ? { left: Math.max(8, Math.min(left, window.innerWidth - rect.width - 8)), top: Math.max(8, Math.min(top, window.innerHeight - rect.height - 8)) }
      : { left, top };
    setPos((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
  }, [left, top, ref]);
  return pos ?? anchor;
};

export function SelectionBubble() {
  const ctx = useDoc();
  const { editor } = ctx;
  const ref = useRef<HTMLDivElement | null>(null);
  const info = useEditorState({ editor, selector: ({ editor: e }) => {
    const { from, to, empty } = e.state.selection;
    if (empty || !e.isEditable || e.isActive('image') || !e.view.hasFocus()) return null;
    if (!e.state.doc.textBetween(from, to, ' ').trim()) return null;
    const start = e.view.coordsAtPos(from);
    const end = e.view.coordsAtPos(to);
    return { left: (start.left + end.left) / 2 - 150, top: Math.min(start.top, end.top) - 48, bold: e.isActive('bold'), italic: e.isActive('italic'), underline: e.isActive('underline'), strike: e.isActive('strike') };
  }, equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const pos = usePosition(info ? { left: info.left, top: info.top } : null, ref);
  if (!info || !pos) return null;
  const chain = () => editor.chain().focus();
  return (
    <div ref={ref} className="selection-bubble" style={{ left: pos.left, top: pos.top }} onMouseDown={(e) => e.preventDefault()}>
      <button className={info.bold ? 'on' : ''} title="Đậm" aria-label="Đậm" onClick={() => chain().toggleBold().run()}><Bold size={14} /></button>
      <button className={info.italic ? 'on' : ''} title="Nghiêng" aria-label="Nghiêng" onClick={() => chain().toggleItalic().run()}><Italic size={14} /></button>
      <button className={info.underline ? 'on' : ''} title="Gạch chân" aria-label="Gạch chân" onClick={() => chain().toggleUnderline().run()}><Underline size={14} /></button>
      <button className={info.strike ? 'on' : ''} title="Gạch ngang" aria-label="Gạch ngang" onClick={() => chain().toggleStrike().run()}><Strikethrough size={14} /></button>
      <button title="Tô sáng" aria-label="Tô sáng" onClick={() => chain().toggleHighlight({ color: '#fff59d' }).run()}><Highlighter size={14} /></button>
      <span className="bubble-sep" />
      <button title="Liên kết (Ctrl+K)" aria-label="Liên kết" onClick={() => void editLink(ctx)}><Link2 size={14} /></button>
      <button title="Bình luận (Ctrl+Alt+M)" aria-label="Bình luận" onClick={() => void addComment(ctx)}><MessageSquarePlus size={14} /></button>
      <button className="ai" title="23 AI" aria-label="23 AI" onClick={() => ctx.openDialog('ai')}><Sparkles size={14} /> AI</button>
    </div>
  );
}

const saveImageAs = (ctx: ReturnType<typeof useDoc>) => {
  const { src: raw, alt } = ctx.editor.getAttributes('image');
  const src = safeImageSrc(raw);
  if (!src) return;
  const link = document.createElement('a');
  link.href = String(src);
  link.download = `${String(alt || 'anh').replace(/[\\/:*?"<>|]/g, '-').slice(0, 60)}.${String(src).startsWith('data:image/svg') ? 'svg' : 'png'}`;
  link.click();
};

type MenuEntry = { label: string; icon: React.ReactNode; hint?: string; run: () => void; danger?: boolean } | 'sep';

export function ContextMenu({ at, onClose }: { at: { x: number; y: number }; onClose: () => void }) {
  const ctx = useDoc();
  const { editor } = ctx;
  const ref = useRef<HTMLDivElement | null>(null);
  const pos = usePosition({ left: at.x, top: at.y }, ref);
  useEffect(() => {
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    window.addEventListener('blur', onClose);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); window.removeEventListener('blur', onClose); };
  }, [onClose]);
  const inTable = editor.isActive('table');
  const onImage = editor.isActive('image');
  const onLink = editor.isActive('link');
  const chain = () => editor.chain().focus();
  const { from: selFrom, to: selTo, empty: selEmpty } = editor.state.selection;
  const selected = selEmpty ? '' : editor.state.doc.textBetween(selFrom, selTo, ' ').trim().slice(0, 200);
  const picked = editor.state.selection instanceof NodeSelection ? editor.state.selection.node : null;
  const charts = chartKeys(picked);
  const entries: MenuEntry[] = [
    { label: 'Cắt', icon: <Scissors size={14} />, hint: 'Ctrl+X', run: () => copySelection(ctx, true) },
    { label: 'Sao chép', icon: <Copy size={14} />, hint: 'Ctrl+C', run: () => copySelection(ctx, false) },
    { label: 'Dán', icon: <ClipboardPaste size={14} />, hint: 'Ctrl+V', run: () => void pasteRich(ctx) },
    { label: 'Dán chỉ lấy chữ', icon: <Type size={14} />, hint: 'Ctrl+Shift+V', run: () => void pastePlainText(ctx) },
    'sep',
    ...(onImage ? [
      { label: 'Định dạng ảnh…', icon: <Settings2 size={14} />, run: () => void imageSettings(ctx) },
      { label: 'Sửa ảnh: cắt, xoay, chỉnh màu…', icon: <RotateCw size={14} />, run: () => ctx.openDialog('imageedit') },
      { label: 'Lưu thành ảnh', icon: <Download size={14} />, run: () => saveImageAs(ctx) },
      { label: 'Xoá ảnh', icon: <Trash2 size={14} />, run: () => chain().deleteSelection().run(), danger: true },
      'sep' as const,
    ] : []),
    ...(charts.length ? [
      ...charts.map((key, index) => ({ label: charts.length > 1 ? `Sửa biểu đồ ${index + 1}…` : 'Sửa biểu đồ…', icon: <BarChart3 size={14} />, run: () => void editChartData(ctx, selFrom, key) })),
      'sep' as const,
    ] : []),
    ...(inTable ? [
      { label: 'Chèn hàng phía trên', icon: <Table size={14} />, run: () => chain().addRowBefore().run() },
      { label: 'Chèn hàng phía dưới', icon: <Table size={14} />, run: () => chain().addRowAfter().run() },
      { label: 'Chèn cột bên trái', icon: <Table size={14} />, run: () => chain().addColumnBefore().run() },
      { label: 'Chèn cột bên phải', icon: <Table size={14} />, run: () => chain().addColumnAfter().run() },
      { label: 'Gộp/tách ô', icon: <Table size={14} />, run: () => chain().mergeOrSplit().run() },
      { label: 'Xoá hàng', icon: <Trash2 size={14} />, run: () => chain().deleteRow().run(), danger: true },
      { label: 'Xoá cột', icon: <Trash2 size={14} />, run: () => chain().deleteColumn().run(), danger: true },
      { label: 'Xoá bảng', icon: <Trash2 size={14} />, run: () => chain().deleteTable().run(), danger: true },
      'sep' as const,
    ] : []),
    { label: onLink ? 'Sửa liên kết…' : 'Liên kết…', icon: <Link2 size={14} />, hint: 'Ctrl+K', run: () => void editLink(ctx) },
    ...(onLink ? [{ label: 'Mở liên kết', icon: <Link2 size={14} />, run: () => { openExternalLink(String(editor.getAttributes('link').href ?? '')); } }, { label: 'Bỏ liên kết', icon: <X size={14} />, run: () => chain().extendMarkRange('link').unsetLink().run() }] : []),
    ...(onLink ? [{ label: 'Sao chép liên kết', icon: <Copy size={14} />, run: () => void navigator.clipboard?.writeText(String(editor.getAttributes('link').href ?? '')) }] : []),
    { label: 'Dấu trang…', icon: <Bookmark size={14} />, run: () => ctx.openDialog('bookmarks') },
    { label: 'Bình luận mới', icon: <MessageSquarePlus size={14} />, hint: 'Ctrl+Alt+M', run: () => void addComment(ctx) },
    { label: 'Chú thích cuối trang', icon: <FileText size={14} />, run: () => void insertFootnote(ctx) },
    'sep',
    { label: 'Phông chữ…', icon: <Type size={14} />, hint: 'Ctrl+D', run: () => ctx.openDialog('font') },
    { label: 'Đoạn văn…', icon: <Settings2 size={14} />, run: () => ctx.openDialog('paragraph') },
    { label: 'Dấu đầu dòng', icon: <List size={14} />, run: () => chain().toggleBulletList().run() },
    { label: 'Đánh số', icon: <ListOrdered size={14} />, run: () => chain().toggleOrderedList().run() },
    { label: 'Kiểu…', icon: <ListX size={14} />, run: () => ctx.openDialog('style') },
    'sep',
    ...(selected ? [
      { label: 'Tìm trên web', icon: <Globe size={14} />, run: () => window.open(`https://www.google.com/search?q=${encodeURIComponent(selected)}`, '_blank', 'noopener') },
      { label: 'Tìm trong tài liệu', icon: <Search size={14} />, run: () => ctx.setView({ showFind: true, findReplace: false }) },
      { label: 'Từ đồng nghĩa', icon: <BookText size={14} />, hint: 'Shift+F7', run: () => ctx.setView({ sidePanel: 'thesaurus' }) },
    ] : []),
    { label: '23 AI…', icon: <Sparkles size={14} />, run: () => ctx.openDialog('ai') },
    { label: 'Dịch…', icon: <Languages size={14} />, run: () => ctx.openDialog('translate') },
  ];
  return (
    <div ref={ref} className="context-menu ribbon-menu" role="menu" style={{ left: pos?.left, top: pos?.top }} onMouseDown={(e) => e.preventDefault()} onContextMenu={(e) => e.preventDefault()}>
      {entries.map((entry, i) => entry === 'sep' ? <div key={i} className="ribbon-menu-sep" /> : (
        <button key={entry.label} type="button" role="menuitem" className={`ribbon-menu-item ${entry.danger ? 'danger' : ''}`} onClick={() => { onClose(); entry.run(); }}>
          <span className="menu-icon">{entry.icon}</span><span className="menu-label">{entry.label}</span>{entry.hint && <span className="menu-hint">{entry.hint}</span>}
        </button>
      ))}
    </div>
  );
}

type SlashItem = { id: string; label: string; keywords: string; icon: React.ReactNode; run: () => void };

export function SlashMenu() {
  const ctx = useDoc();
  const { editor } = ctx;
  const ref = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(0);
  const query = useEditorState({ editor, selector: ({ editor: e }) => {
    const { $from, empty } = e.state.selection;
    if (!empty || !e.isEditable || !$from.parent.isTextblock || e.isActive('codeBlock')) return null;
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
    const match = /(?:^|\s)\/([\p{L}\p{N}]{0,20})$/u.exec(before);
    if (!match) return null;
    const coords = e.view.coordsAtPos($from.pos);
    return { text: match[1], from: $from.pos - match[1].length - 1, to: $from.pos, left: coords.left, top: coords.bottom + 6 };
  }, equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const items: SlashItem[] = useMemo(() => [
    { id: 'h1', label: 'Tiêu đề 1', keywords: 'heading tieu de h1', icon: <Heading1 size={15} />, run: () => editor.chain().focus().setHeading({ level: 1 }).run() },
    { id: 'h2', label: 'Tiêu đề 2', keywords: 'heading tieu de h2', icon: <Heading2 size={15} />, run: () => editor.chain().focus().setHeading({ level: 2 }).run() },
    { id: 'h3', label: 'Tiêu đề 3', keywords: 'heading tieu de h3', icon: <Heading3 size={15} />, run: () => editor.chain().focus().setHeading({ level: 3 }).run() },
    { id: 'bullet', label: 'Danh sách dấu chấm', keywords: 'bullet list danh sach', icon: <List size={15} />, run: () => editor.chain().focus().toggleBulletList().run() },
    { id: 'number', label: 'Danh sách đánh số', keywords: 'number ordered danh so', icon: <ListOrdered size={15} />, run: () => editor.chain().focus().toggleOrderedList().run() },
    { id: 'todo', label: 'Việc cần làm', keywords: 'todo checklist task viec', icon: <ListTodo size={15} />, run: () => editor.chain().focus().toggleTaskList().run() },
    { id: 'table', label: 'Bảng 3×3', keywords: 'table bang', icon: <Table size={15} />, run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { id: 'image', label: 'Ảnh', keywords: 'image anh hinh picture', icon: <ImageIcon size={15} />, run: () => void insertImageFromDevice(ctx) },
    { id: 'chart', label: 'Biểu đồ', keywords: 'chart bieu do', icon: <BarChart3 size={15} />, run: () => { ctx.setEditing(null); ctx.openDialog('chart'); } },
    { id: 'quote', label: 'Trích dẫn', keywords: 'quote trich dan', icon: <Quote size={15} />, run: () => editor.chain().focus().toggleBlockquote().run() },
    { id: 'code', label: 'Khối mã', keywords: 'code ma', icon: <Code size={15} />, run: () => editor.chain().focus().toggleCodeBlock().run() },
    { id: 'divider', label: 'Đường kẻ ngang', keywords: 'divider hr duong ke line', icon: <Minus size={15} />, run: () => editor.chain().focus().setHorizontalRule().run() },
    { id: 'toc', label: 'Mục lục', keywords: 'toc muc luc', icon: <ListTree size={15} />, run: () => editor.chain().focus().insertDocList('tableOfContents').run() },
    { id: 'break', label: 'Ngắt trang', keywords: 'page break ngat trang', icon: <ScissorsLineDashed size={15} />, run: () => editor.chain().focus().insertPageBreak().run() },
    { id: 'math', label: 'Công thức toán', keywords: 'math equation cong thuc toan latex sigma', icon: <Sigma size={15} />, run: () => { ctx.setEditing(null); ctx.openDialog('equation'); } },
    { id: 'date', label: 'Ngày hôm nay', keywords: 'date ngay hom nay', icon: <Calendar size={15} />, run: () => insertDateTime(ctx, 'date') },
    { id: 'callout-note', label: 'Hộp ghi chú (Note)', keywords: 'callout note ghi chu chu y hop', icon: <Info size={15} />, run: () => editor.chain().focus().insertContent('<blockquote class="doc-callout callout-note" style="border-left: 4px solid #2563eb; background: #eff6ff; padding: 10px 14px; margin: 12px 0; border-radius: 4px;"><strong>Lưu ý:</strong> Nhập nội dung ghi chú ở đây...</blockquote>').run() },
    { id: 'callout-warning', label: 'Hộp cảnh báo (Warning)', keywords: 'callout warning canh bao chu y', icon: <AlertTriangle size={15} />, run: () => editor.chain().focus().insertContent('<blockquote class="doc-callout callout-warning" style="border-left: 4px solid #ea580c; background: #fff7ed; padding: 10px 14px; margin: 12px 0; border-radius: 4px;"><strong>Cảnh báo:</strong> Nhập nội dung cảnh báo quan trọng...</blockquote>').run() },
    { id: 'decree30', label: 'Tiêu ngữ Nghị định 30 (Hành chính)', keywords: 'decree nghi dinh 30 hanh chinh quoc hieu tieu ngu cong van hop dong', icon: <FileText size={15} />, run: () => editor.chain().focus().insertContent('<table style="width: 100%; border: none; border-collapse: collapse; margin-bottom: 20px;"><tr><td style="width: 45%; vertical-align: top; text-align: center; border: none; font-family: \'Times New Roman\', serif;"><div style="font-size: 13pt; text-transform: uppercase;">CƠ QUAN CHỦ QUẢN</div><div style="font-size: 13pt; font-weight: bold; text-transform: uppercase;">TÊN ĐƠN VỊ SOẠN THẢO</div><div style="font-size: 13pt;">Số: ...../QĐ-....</div></td><td style="width: 55%; vertical-align: top; text-align: center; border: none; font-family: \'Times New Roman\', serif;"><div style="font-size: 13pt; font-weight: bold;">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div><div style="font-size: 14pt; font-weight: bold; text-decoration: underline;">Độc lập - Tự do - Hạnh phúc</div><div style="font-size: 13pt; font-style: italic; margin-top: 6px;">......., ngày ... tháng ... năm 20...</div></td></tr></table><p style="text-align: center; font-size: 14pt; font-weight: bold; font-family: \'Times New Roman\', serif; text-transform: uppercase; margin-top: 14px;">TÊN VĂN BẢN</p><p style="text-align: center; font-size: 13pt; font-style: italic; font-family: \'Times New Roman\', serif;">(Về việc: .....................................................)</p>').run() },
    { id: 'redact', label: 'Che thông tin mật (Redact)', keywords: 'redact che thong tin mat bao mat giau', icon: <EyeOff size={15} />, run: () => editor.chain().focus().insertContent('<span style="background-color: #000000; color: #000000; user-select: none; padding: 2px 6px; border-radius: 2px;" title="Thông tin bảo mật">████████</span>').run() },
    { id: 'vietqr', label: 'Mã VietQR thanh toán', keywords: 'vietqr qr chuyen khoan ngan hang napas', icon: <QrCode size={15} />, run: () => { void ctx.ui.ask({ title: 'Mã VietQR thanh toán', fields: [{ name: 'account', label: 'Số tài khoản ngân hàng (Vietcombank)', value: '' }], confirmText: 'Chèn' }).then((res) => { if (!res) return; const bank = String(res.account ?? '').replace(/\s+/g, ''); if (!/^\d{6,20}$/.test(bank)) { ctx.ui.toast('Số tài khoản chỉ gồm chữ số, từ 6 đến 20 chữ số', true); return; } const url = 'https://img.vietqr.io/image/970436-' + encodeURIComponent(bank) + '-compact2.png'; editor.chain().focus().insertContent('<div style="text-align: center; margin: 14px 0;"><img src="' + url + '" alt="VietQR" style="max-width: 220px; border-radius: 8px; border: 1px solid #e2e8f0;" /><p style="font-size: 12px; color: #64748b; margin-top: 4px;">Quét mã VietQR chuyển khoản</p></div>').run(); }); } },
    { id: 'diagram', label: 'Sơ đồ Vector & Lưu trình', keywords: 'diagram so do mermaid flow sequence', icon: <GitBranch size={15} />, run: () => ctx.openDialog('diagram') },
    { id: 'preflight', label: 'Tiền kỳ in ấn (Preflight)', keywords: 'preflight in an check print margin', icon: <Printer size={15} />, run: () => ctx.openDialog('preflight') },
    { id: 'docToSlide', label: 'Chuyển sang Slide trình chiếu', keywords: 'slide presentation thuyet trinh', icon: <Presentation size={15} />, run: () => ctx.openDialog('docToSlide') },
    { id: 'ai', label: '23 AI', keywords: 'ai tri tue viet', icon: <Sparkles size={15} />, run: () => ctx.openDialog('ai') },
  ], [editor, ctx]);
  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase();
  const filtered = query ? items.filter((item) => fold(`${item.label} ${item.keywords}`).includes(fold(query.text))) : [];
  useEffect(() => setIndex(0), [query?.text]);
  const pos = usePosition(query ? { left: query.left, top: query.top } : null, ref);
  const choose = (item: SlashItem) => {
    if (!query) return;
    editor.chain().focus().deleteRange({ from: query.from, to: query.to }).run();
    item.run();
  };
  useEffect(() => {
    if (!query || !filtered.length) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => (i + 1) % filtered.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => (i - 1 + filtered.length) % filtered.length); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); choose(filtered[index]); }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  });
  if (!query || !filtered.length || !pos) return null;
  return (
    <div ref={ref} className="slash-menu ribbon-menu" role="listbox" style={{ left: pos.left, top: pos.top }} onMouseDown={(e) => e.preventDefault()}>
      <div className="ribbon-menu-heading">Chèn nhanh</div>
      {filtered.map((item, i) => (
        <button key={item.id} type="button" role="option" aria-selected={i === index} className={`ribbon-menu-item ${i === index ? 'active' : ''}`} onMouseEnter={() => setIndex(i)} onClick={() => choose(item)}>
          <span className="menu-icon">{item.icon}</span><span className="menu-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}


export function AtMentionMenu() {
  const ctx = useDoc();
  const { editor } = ctx;
  const ref = useRef<HTMLDivElement | null>(null);
  const [index, setIndex] = useState(0);
  const [navigated, setNavigated] = useState(false);

  const query = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      const { $from, empty } = e.state.selection;
      if (!empty || !e.isEditable || !$from.parent.isTextblock || e.isActive('codeBlock')) return null;
      const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
      const match = /(?:^|\s)@([\p{L}\p{N}]{0,20})$/u.exec(before);
      if (!match) return null;
      const coords = e.view.coordsAtPos($from.pos);
      return { text: match[1], from: $from.pos - match[1].length - 1, to: $from.pos, left: coords.left, top: coords.bottom + 6 };
    },
    equalityFn: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });

  const todayStr = new Date().toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const statusChip = (value: string) => () => editor.chain().focus().insertSmartChip({ kind: 'status', value, options: STATUS_CHIP_OPTIONS.join('|') }).run();

  const items = useMemo(() => [
    { id: 'date-today', label: `Ngày hôm nay (${todayStr})`, keywords: 'date ngay hom nay today', icon: <Calendar size={15} color="#2563eb" />, run: () => editor.chain().focus().insertSmartChip({ kind: 'date', value: todayStr }).run() },
    { id: 'status-draft', label: 'Trạng thái: Bản nháp', keywords: 'status draft ban nhap trang thai', icon: <FileText size={15} color="#64748b" />, run: statusChip('Bản nháp') },
    { id: 'status-inprogress', label: 'Trạng thái: Đang làm', keywords: 'status inprogress dang lam trang thai', icon: <Clock size={15} color="#b45309" />, run: statusChip('Đang làm') },
    { id: 'status-pending', label: 'Trạng thái: Chờ ký duyệt', keywords: 'status pending cho ky duyet trang thai', icon: <AlertTriangle size={15} color="#ea580c" />, run: statusChip('Chờ ký duyệt') },
    { id: 'status-approved', label: 'Trạng thái: Đã duyệt', keywords: 'status approved da duyet xong ok trang thai', icon: <CheckCircle2 size={15} color="#15803d" />, run: statusChip('Đã duyệt') },
    { id: 'person', label: 'Người…', keywords: 'person contact signer nguoi ky dai dien', icon: <UserCheck size={15} color="#4f46e5" />, run: () => void insertChip(ctx, 'person') },
    { id: 'place', label: 'Địa điểm…', keywords: 'place dia diem noi', icon: <Globe size={15} color="#0284c7" />, run: () => void insertChip(ctx, 'place') },
  ], [editor, ctx, todayStr]);

  const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase();
  const filtered = query ? items.filter((item) => fold(`${item.label} ${item.keywords}`).includes(fold(query.text))) : [];
  useEffect(() => { setIndex(0); setNavigated(false); }, [query?.text]);
  const pos = usePosition(query ? { left: query.left, top: query.top } : null, ref);

  const choose = (item: (typeof items)[number]) => {
    if (!query) return;
    editor.chain().focus().deleteRange({ from: query.from, to: query.to }).run();
    item.run();
  };

  useEffect(() => {
    if (!query || !filtered.length) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setNavigated(true); setIndex((i) => (i + 1) % filtered.length); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setNavigated(true); setIndex((i) => (i - 1 + filtered.length) % filtered.length); }
      else if ((e.key === 'Enter' || e.key === 'Tab') && (navigated || query.text.length > 0)) { e.preventDefault(); e.stopPropagation(); choose(filtered[index]); }
      else if (e.key === 'Escape') { e.preventDefault(); setNavigated(false); }
    };
    window.addEventListener('keydown', handler, true);
    return () => window.removeEventListener('keydown', handler, true);
  });

  if (!query || !filtered.length || !pos) return null;
  return (
    <div ref={ref} className="slash-menu ribbon-menu" role="listbox" style={{ left: pos.left, top: pos.top }} onMouseDown={(e) => e.preventDefault()}>
      <div className="ribbon-menu-heading">Thẻ thông minh (@ Smart Chips)</div>
      {filtered.map((item, i) => (
        <button key={item.id} type="button" role="option" aria-selected={i === index} className={`ribbon-menu-item ${i === index ? 'active' : ''}`} onMouseEnter={() => setIndex(i)} onClick={() => choose(item)}>
          <span className="menu-icon">{item.icon}</span><span className="menu-label">{item.label}</span>
        </button>
      ))}
    </div>
  );
}
