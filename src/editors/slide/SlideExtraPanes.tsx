import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeOff, X, AlertCircle, AlertTriangle, Lightbulb } from 'lucide-react';
import type { SlideElement } from '../../lib/slideTypes';
import { ACCESSIBILITY_RULE_LABELS, checkAccessibility } from '../../lib/slideAccessibility';
import { applyPatch, arrangeZOrder, stackOrder } from '../../lib/slideArrange';
import { masterForSlide } from '../../lib/slideHeaderFooter';
import { toggleSelection } from './slidePaneLogic';
import { mergeStrings } from '../../lib/live/textMerge';
import { slideBaseWidth } from '../../lib/settings/slideOptions';
import { SlideCanvas } from './SlideCanvas';
import { useSlideExtras } from './slideExtrasContext';

const TYPE_LABELS: Partial<Record<SlideElement['type'], string>> = {
  text: 'Hộp chữ', shape: 'Hình', image: 'Ảnh', table: 'Bảng', chart: 'Biểu đồ', smartart: 'SmartArt', ink: 'Nét mực', icon: 'Biểu tượng',
  video: 'Video', audio: 'Âm thanh', cameo: 'Cameo', object: 'Đối tượng', math: 'Công thức', code: 'Mã nguồn', qr: 'Mã QR', zoom: 'Thu phóng', '3d': 'Mô hình 3D',
};

export function elementLabel(el: SlideElement) {
  return el.name || (el.text ? el.text.split('\n')[0].slice(0, 32) : `${TYPE_LABELS[el.type] ?? el.type}`);
}

export function PaneShell({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside className="ppx-pane" aria-label={title}>
      <div className="ppx-pane-head">
        <span>{title}</span>
        <button type="button" className="ppt-dialog-close-btn" onClick={onClose} aria-label="Đóng ngăn"><X size={16} /></button>
      </div>
      <div className="ppx-pane-body">{children}</div>
    </aside>
  );
}

export function SelectionPane({ onClose }: { onClose: () => void }) {
  const x = useSlideExtras();
  const [editing, setEditing] = useState<string | null>(null);
  const ordered = stackOrder(x.currentSlide.elements);
  const rename = (el: SlideElement, value: string) => {
    setEditing(null);
    const name = value.trim();
    if (name !== elementLabel(el)) x.updateElement(el.id, { name: name || undefined });
  };
  const move = (el: SlideElement, dir: 1 | -1) => {
    if (ordered[dir === 1 ? 0 : ordered.length - 1]?.id === el.id) return;
    const mode = dir === 1 ? 'forward' : 'backward';
    x.commit((p) => ({ ...p, slides: p.slides.map((s, i) => (i === x.activeSlideIndex ? { ...s, elements: applyPatch(s.elements, arrangeZOrder(s.elements, [el.id], mode)) } : s)) }));
  };
  return (
    <PaneShell title="Ngăn chọn" onClose={onClose}>
      <div className="ppx-pane-tools">
        <button type="button" className="ppt-secondary-action-btn" onClick={() => x.commit((p) => ({ ...p, slides: p.slides.map((s, i) => (i === x.activeSlideIndex ? { ...s, elements: s.elements.map((e) => ({ ...e, hidden: undefined })) } : s)) }))} disabled={!ordered.some((e) => e.hidden)}>Hiện tất cả</button>
        <button type="button" className="ppt-secondary-action-btn" onClick={() => x.commit((p) => ({ ...p, slides: p.slides.map((s, i) => (i === x.activeSlideIndex ? { ...s, elements: s.elements.map((e) => ({ ...e, hidden: true })) } : s)) }))}>Ẩn tất cả</button>
      </div>
      <div className="ppx-muted">Trên cùng = lớp trên cùng. Trình đọc màn hình đọc từ dưới lên.</div>
      <ul className="ppx-sel-list">
        {ordered.map((el) => {
          const selected = x.selectedElements.some((s) => s.id === el.id);
          return (
            <li key={el.id} className={`ppx-sel-item ${selected ? 'is-active' : ''} ${el.hidden ? 'is-hidden' : ''}`}>
              {editing === el.id ? (
                <input className="ppt-input" autoFocus defaultValue={elementLabel(el)} onBlur={(e) => rename(el, e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.value = elementLabel(el); if (e.key === 'Enter' || e.key === 'Escape') { e.stopPropagation(); e.currentTarget.blur(); } }} />
              ) : (
                <button type="button" className="ppx-sel-name" onClick={(e) => { const ids = e.ctrlKey || e.metaKey ? toggleSelection(x.selectedElements.map((s) => s.id), el.id) : [el.id]; x.selectElements(ids, ids.includes(el.id) ? el.id : ids[ids.length - 1] ?? null); }} onDoubleClick={() => setEditing(el.id)} title="Bấm để chọn, bấm đúp để đổi tên">
                  {elementLabel(el)}
                </button>
              )}
              <button type="button" className="ppt-tool-btn" onClick={() => move(el, 1)} title="Đưa lên một lớp"><ArrowUp size={13} /></button>
              <button type="button" className="ppt-tool-btn" onClick={() => move(el, -1)} title="Đưa xuống một lớp"><ArrowDown size={13} /></button>
              <button type="button" className="ppt-tool-btn" onClick={() => x.updateElement(el.id, { hidden: !el.hidden || undefined })} title={el.hidden ? 'Hiện' : 'Ẩn'}>
                {el.hidden ? <EyeOff size={13} /> : <Eye size={13} />}
              </button>
            </li>
          );
        })}
      </ul>
    </PaneShell>
  );
}

const SEVERITY_ICON = { error: <AlertCircle size={14} color="#DC2626" />, warning: <AlertTriangle size={14} color="#D97706" />, tip: <Lightbulb size={14} color="#2563EB" /> };
const SEVERITY_LABEL = { error: 'Lỗi', warning: 'Cảnh báo', tip: 'Mẹo' };

export function AccessibilityPane({ onClose }: { onClose: () => void }) {
  const x = useSlideExtras();
  const issues = useMemo(() => checkAccessibility(x.presentation), [x.presentation]);
  const groups = (['error', 'warning', 'tip'] as const).map((severity) => ({ severity, items: issues.filter((i) => i.severity === severity) }));
  return (
    <PaneShell title="Trợ năng" onClose={onClose}>
      {issues.length === 0 ? (
        <div className="ppx-ok">Không phát hiện vấn đề trợ năng nào. Người dùng khuyết tật sẽ đọc được bài này.</div>
      ) : (
        groups.map(({ severity, items }) =>
          items.length === 0 ? null : (
            <div key={severity}>
              <div className="ppx-subhead">{SEVERITY_ICON[severity]} {SEVERITY_LABEL[severity]} ({items.length})</div>
              {items.map((issue) => (
                <button
                  type="button"
                  key={issue.id}
                  className="ppx-issue"
                  onClick={() => {
                    x.goToSlide(issue.slideIndex);
                    if (issue.elementId) setTimeout(() => x.selectElements([issue.elementId!], issue.elementId), 0);
                  }}
                >
                  <b>{ACCESSIBILITY_RULE_LABELS[issue.rule]}</b>
                  <span>{issue.message}</span>
                  <em>{issue.fix}</em>
                </button>
              ))}
            </div>
          ),
        )
      )}
      {x.selectedElement && <button type="button" className="ppt-secondary-action-btn" onClick={() => x.openDialog('alt-text')}>Sửa văn bản thay thế của đối tượng đang chọn</button>}
    </PaneShell>
  );
}

const OUTLINE_COMMIT_DELAY_MS = 600;

export function OutlineField({ value, className, rows, onCommit }: { value: string; className: string; rows?: number; onCommit: (text: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const pending = useRef<string | null>(null);
  const seen = useRef(value);
  const latest = useRef(value);
  latest.current = value;
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flush = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current === null) return;
    const next = mergeStrings(seen.current, pending.current, latest.current);
    seen.current = pending.current;
    commitRef.current(next);
    pending.current = null;
  };
  useEffect(() => flush, []);
  const text = draft ?? value;
  return (
    <textarea
      className={className}
      rows={rows ?? Math.max(1, text.split('\n').length)}
      value={text}
      onFocus={() => { seen.current = value; }}
      onChange={(event) => {
        setDraft(event.target.value);
        pending.current = event.target.value;
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(flush, OUTLINE_COMMIT_DELAY_MS);
      }}
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey) flush();
      }}
      onBlur={() => {
        flush();
        setDraft(null);
      }}
    />
  );
}

export function OutlinePanel() {
  const x = useSlideExtras();
  const setText = (slideIndex: number, elementId: string, text: string) =>
    x.commit((p) => ({ ...p, slides: p.slides.map((s, i) => (i === slideIndex ? { ...s, elements: applyPatch(s.elements, { [elementId]: { text, field: undefined } }) } : s)) }));
  return (
    <div className="ppx-outline" aria-label="Dàn ý">
      {x.presentation.slides.map((slide, index) => {
        const title = slide.elements.find((e) => e.isTitle);
        const bodies = slide.elements.filter((e) => !e.isTitle && e.type === 'text' && e.text !== undefined && !e.field);
        return (
          <div key={slide.id} className={`ppx-outline-slide ${index === x.activeSlideIndex ? 'is-active' : ''}`} onClick={() => x.goToSlide(index)}>
            <span className="ppx-outline-num">{index + 1}</span>
            <div className="ppx-outline-body">
              {title ? (
                <OutlineField className="ppx-outline-title" rows={1} value={title.text ?? ''} onCommit={(text) => setText(index, title.id, text)} />
              ) : (
                <div className="ppx-outline-title ppx-muted">(Không có tiêu đề)</div>
              )}
              {bodies.map((body) => (
                <OutlineField key={body.id} className="ppx-outline-text" value={body.text ?? ''} onCommit={(text) => setText(index, body.id, text)} />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function NotesPageView({ onNotesChange }: { onNotesChange: (text: string) => void }) {
  const x = useSlideExtras();
  const master = x.presentation.notesMaster;
  const width = 560;
  const zoom = (width / slideBaseWidth(x.presentation.aspectRatio)) * 100;
  return (
    <div className="ppx-notes-view">
      <div className="ppx-notes-page" style={{ fontSize: master?.bodyFontSize ?? 13 }}>
        {(master?.header || x.presentation.headerFooter?.notesHeader) && <div className="ppx-notes-hf">{master?.header || x.presentation.headerFooter?.notesHeader}</div>}
        {master?.showSlideImage !== false && (
          <div className="ppx-notes-slide" style={{ width, height: (540 * zoom) / 100 }}>
            <div style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'top left' }}>
              <SlideCanvas slide={x.currentSlide} aspectRatio={x.presentation.aspectRatio} zoom={100} selectedElementId={null} onSelectElement={() => {}} onUpdateElement={() => {}} readOnly showAnimBadges={false} watermark={x.presentation.watermark} slideMaster={masterForSlide(x.presentation, x.currentSlide)} slideIndex={x.activeSlideIndex} />
            </div>
          </div>
        )}
        <textarea className="ppx-notes-text" value={x.currentSlide.notes ?? ''} placeholder="Bấm để thêm ghi chú" onChange={(e) => onNotesChange(e.target.value)} />
        <div className="ppx-notes-hf">
          <span>{master?.footer || x.presentation.headerFooter?.notesFooter}</span>
          {master?.showPageNumber !== false && <span>{x.activeSlideIndex + 1}</span>}
        </div>
      </div>
    </div>
  );
}
