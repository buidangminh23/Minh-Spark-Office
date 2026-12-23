import { useEffect, useState } from 'react';
import { Check, MessageSquare, Pencil, Reply, Trash2 } from 'lucide-react';
import { getSettings } from '../../lib/appSettings';
import { newCommentReply, newSlideComment } from '../../lib/slideComments';
import { mergeStrings } from '../../lib/live/textMerge';
import type { SlideComment } from '../../lib/slideTypes';
import { elementLabel, PaneShell } from './SlideExtraPanes';
import { useSlideExtras } from './slideExtrasContext';

const AUTHOR_KEY = 'minh-slides-comment-author';

function commentAuthor() {
  const fallback = getSettings().userName.trim() || 'Tôi';
  try {
    return localStorage.getItem(AUTHOR_KEY) || fallback;
  } catch {
    return fallback;
  }
}

const commentTime = (value: number) => new Date(value).toLocaleString('vi-VN');

function CommentField({ initial = '', label, action, onSubmit, onCancel }: { initial?: string; label: string; action: string; onSubmit: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const [opened] = useState(initial);
  const value = text.trim();
  const submit = () => onSubmit(mergeStrings(opened, value, initial));
  return (
    <div className="ppx-comment-new">
      <textarea
        className="ppt-input ppx-textarea"
        rows={3}
        autoFocus
        aria-label={label}
        placeholder={label}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && value) submit();
          if (event.key === 'Escape') onCancel();
        }}
      />
      <div className="ppx-inline">
        <button type="button" className="ppt-secondary-action-btn" onClick={onCancel}>Hủy</button>
        <button type="button" className="ppt-primary-action-btn" disabled={!value} onClick={submit}>{action}</button>
      </div>
    </div>
  );
}

export function CommentsPane({ author, onClose }: { author?: string; onClose: () => void }) {
  const x = useSlideExtras();
  const writer = () => author || commentAuthor();
  const { activeCommentId, composeComment, setComposeComment, openComment } = x;
  const [field, setField] = useState<{ kind: 'reply' | 'edit'; id: string } | null>(null);
  const comments = x.currentSlide.comments ?? [];
  useEffect(() => {
    if (comments.some((c) => !c.read)) x.commitQuietly((p) => ({ ...p, slides: p.slides.map((s, i) => (i === x.activeSlideIndex ? { ...s, comments: s.comments?.map((c) => ({ ...c, read: true })) } : s)) }));
  }, [x.activeSlideIndex]);
  useEffect(() => {
    if (activeCommentId) document.getElementById(`ppx-${activeCommentId}`)?.scrollIntoView({ block: 'nearest' });
  }, [activeCommentId]);
  const setComments = (fn: (list: SlideComment[]) => SlideComment[]) => x.commit((p) => ({ ...p, slides: p.slides.map((s, i) => (i === x.activeSlideIndex ? { ...s, comments: fn(s.comments ?? []) } : s)) }));
  const patch = (id: string, change: (comment: SlideComment) => SlideComment) => {
    setComments((list) => list.map((c) => (c.id === id ? change(c) : c)));
    setField(null);
  };
  const add = (text: string) => {
    const comment = newSlideComment(x.currentSlide, x.selectedElement, writer(), text);
    setComments((list) => [...list, comment]);
    setComposeComment(false);
    openComment(comment.id);
  };
  const editing = (id: string) => field?.kind === 'edit' && field.id === id;
  const editButton = (id: string) => (
    <button type="button" className="ppt-tool-btn" onClick={() => setField({ kind: 'edit', id })} title="Sửa"><Pencil size={13} /></button>
  );
  return (
    <PaneShell title={`Nhận xét · Trang ${x.activeSlideIndex + 1}`} onClose={() => { setComposeComment(false); onClose(); }}>
      {composeComment ? (
        <CommentField label={x.selectedElement ? `Nhận xét về "${elementLabel(x.selectedElement)}"` : 'Nhận xét về trang này'} action="Đăng" onSubmit={add} onCancel={() => setComposeComment(false)} />
      ) : (
        <button type="button" className="ppt-primary-action-btn" onClick={() => setComposeComment(true)}><MessageSquare size={14} /> Nhận xét mới</button>
      )}
      {comments.length === 0 && !composeComment && <div className="ppx-muted">Trang này chưa có nhận xét.</div>}
      {comments.map((c) => {
        const target = x.currentSlide.elements.find((el) => el.id === c.elementId);
        return (
          <div key={c.id} id={`ppx-${c.id}`} className={`ppx-comment ${c.resolved ? 'is-resolved' : ''} ${c.id === activeCommentId ? 'is-active' : ''}`} onClick={() => openComment(c.id)}>
            <div className="ppx-comment-head">
              <b>{c.author}</b>
              <span>{commentTime(c.createdAt)}</span>
            </div>
            {c.resolved && <span className="ppx-comment-state"><Check size={12} /> Đã giải quyết</span>}
            {target && <button type="button" className="ppx-comment-target" onClick={() => x.selectElements([target.id], target.id)}>↳ {elementLabel(target)}</button>}
            {editing(c.id)
              ? <CommentField initial={c.text} label="Sửa nhận xét" action="Lưu" onCancel={() => setField(null)} onSubmit={(text) => patch(c.id, (item) => ({ ...item, text }))} />
              : <p>{c.text}</p>}
            {c.replies?.map((r) => (
              <div key={r.id} className="ppx-comment-reply">
                <div className="ppx-comment-head"><b>{r.author}</b><span>{commentTime(r.createdAt)}</span></div>
                {editing(r.id) ? (
                  <CommentField initial={r.text} label="Sửa trả lời" action="Lưu" onCancel={() => setField(null)} onSubmit={(text) => patch(c.id, (item) => ({ ...item, replies: item.replies?.map((reply) => (reply.id === r.id ? { ...reply, text } : reply)) }))} />
                ) : (
                  <>
                    <p>{r.text}</p>
                    <div className="ppx-comment-actions">
                      {editButton(r.id)}
                      <button type="button" className="ppt-tool-btn" onClick={() => patch(c.id, (item) => ({ ...item, replies: item.replies?.filter((reply) => reply.id !== r.id) }))} title="Xóa trả lời"><Trash2 size={13} /></button>
                    </div>
                  </>
                )}
              </div>
            ))}
            {field?.kind === 'reply' && field.id === c.id ? (
              <CommentField label="Trả lời" action="Gửi" onCancel={() => setField(null)} onSubmit={(text) => patch(c.id, (item) => ({ ...item, replies: [...(item.replies ?? []), newCommentReply(writer(), text)] }))} />
            ) : (
              <div className="ppx-comment-actions">
                <button type="button" className="ppt-tool-btn" onClick={() => setField({ kind: 'reply', id: c.id })} title="Trả lời"><Reply size={13} /></button>
                {editButton(c.id)}
                <button type="button" className="ppt-tool-btn" onClick={() => patch(c.id, (item) => ({ ...item, resolved: !item.resolved }))} title={c.resolved ? 'Mở lại' : 'Giải quyết'}><Check size={13} /></button>
                <button type="button" className="ppt-tool-btn" onClick={(event) => { event.stopPropagation(); openComment(null); setComments((list) => list.filter((item) => item.id !== c.id)); }} title="Xóa"><Trash2 size={13} /></button>
              </div>
            )}
          </div>
        );
      })}
    </PaneShell>
  );
}
