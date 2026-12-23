import { Check, MessageSquare } from 'lucide-react';
import { commentPoint } from '../../lib/slideComments';
import { useSlideExtras } from './slideExtrasContext';

export function SlideCommentMarkers() {
  const x = useSlideExtras();
  const shown = (x.currentSlide.comments ?? []).filter((comment) => !comment.resolved || x.pane === 'comments');
  if (!shown.length) return null;
  return (
    <div className="ppt-comment-markers">
      {shown.map((comment) => {
        const point = commentPoint(comment, x.currentSlide.elements);
        const count = 1 + (comment.replies?.length ?? 0);
        return (
          <button
            key={comment.id}
            type="button"
            className={`ppt-comment-marker ${comment.resolved ? 'is-resolved' : ''} ${comment.id === x.activeCommentId ? 'is-active' : ''}`}
            style={{ left: `${point.x}%`, top: `${point.y}%` }}
            title={`${comment.author}: ${comment.text}`}
            aria-label={`Nhận xét của ${comment.author}`}
            onClick={() => x.openComment(comment.id)}
          >
            {comment.resolved ? <Check size={13} /> : <MessageSquare size={13} />}
            {count > 1 && <span>{count}</span>}
          </button>
        );
      })}
    </div>
  );
}
