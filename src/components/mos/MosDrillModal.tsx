import { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, RotateCcw, XCircle } from 'lucide-react';
import { drillsForTrack } from '../../lib/mos/drills';
import { moveTabFocus } from '../../lib/tabList';
import { drillInEnglish } from '../../lib/mos/drillsEnglish';
import { createExamClock } from '../../lib/mos/examClock';
import { trackMeta, versionMeta } from '../../lib/mos/grader';
import type { MosDrillMode, MosDrillSummary, MosLang, MosLevel, MosTrackId, MosVersion } from '../../lib/mos/types';
import { MosDialog } from './MosDialog';

const TIMED_DRILL_SEC = 5 * 60;
const KEYS = ['A', 'B', 'C', 'D'] as const;

export function MosDrillModal({
  track,
  version,
  level,
  lang,
  initialMode,
  onClose,
  onComplete,
}: {
  track: MosTrackId;
  version?: MosVersion;
  level: MosLevel;
  lang: MosLang;
  initialMode: MosDrillMode;
  onClose: () => void;
  onComplete: (summary: MosDrillSummary) => void;
}) {
  const meta = trackMeta(track);
  const verInfo = version ? versionMeta(version) : null;
  const t = (vi: string, en: string) => (lang === 'en' ? en : vi);
  const drills = drillsForTrack(track, level, version);
  const questions = lang === 'en' ? drills.map(drillInEnglish) : drills;
  const [mode, setMode] = useState<MosDrillMode>(initialMode);
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [finished, setFinished] = useState(false);
  const [remaining, setRemaining] = useState(TIMED_DRILL_SEC);
  const [round, setRound] = useState(0);
  const reported = useRef(false);

  const current = questions[index];
  const selected = current ? answers[current.id] : undefined;
  const revealed = mode === 'practice' && selected !== undefined;

  useEffect(() => {
    if (mode !== 'timed' || finished) return;
    const clock = createExamClock(0);
    const timer = setInterval(() => {
      const left = Math.max(0, TIMED_DRILL_SEC - clock.elapsed());
      setRemaining(left);
      if (left > 0) return;
      clearInterval(timer);
      setFinished(true);
    }, 1000);
    return () => clearInterval(timer);
  }, [mode, finished, round]);

  useEffect(() => {
    if (mode !== 'timed' || remaining > 0 || !finished || reported.current) return;
    reported.current = true;
    const correct = questions.reduce((sum, q) => sum + (answers[q.id] === q.answerIndex ? 1 : 0), 0);
    onComplete({ track, mode, correct, total: questions.length, completedAt: 0 });
  }, [mode, remaining, finished, questions, answers, onComplete, track]);

  const pickOption = (optIndex: number) => {
    if (!current || finished) return;
    if (revealed) return;
    setAnswers((prev) => ({ ...prev, [current.id]: optIndex }));
  };

  const handleNext = () => {
    if (index + 1 < questions.length) {
      setIndex((i) => i + 1);
      return;
    }
    const correct = questions.reduce((sum, q) => sum + (answers[q.id] === q.answerIndex ? 1 : 0), 0);
    setFinished(true);
    if (!reported.current) {
      reported.current = true;
      onComplete({ track, mode, correct, total: questions.length, completedAt: 0 });
    }
  };

  const restart = (nextMode: MosDrillMode) => {
    setMode(nextMode);
    setIndex(0);
    setAnswers({});
    setFinished(false);
    setRemaining(TIMED_DRILL_SEC);
    setRound((prev) => prev + 1);
    reported.current = false;
  };

  const correctCount = questions.reduce((sum, q) => sum + (answers[q.id] === q.answerIndex ? 1 : 0), 0);
  const mm = String(Math.floor(remaining / 60)).padStart(2, '0');
  const ss = String(remaining % 60).padStart(2, '0');

  return (
    <MosDialog
      label={t(`Trắc nghiệm nhanh ${meta.title}`, `Quick quiz ${meta.title}`)}
      title={`${t('Trắc nghiệm Ribbon & Phím tắt', 'Ribbon & Shortcut Quiz')} · ${meta.title} (${verInfo ? `${verInfo.short} · ` : ''}${level === 'expert' ? 'Expert' : 'Associate'})`}
      closeLabel={t('Đóng trắc nghiệm', 'Close quiz')}
      onClose={onClose}
    >

      <div className="mos-modal-body">
        <div className="mos-panel-head">
          <div className="mos-seg" role="tablist" onKeyDown={moveTabFocus} aria-label={t('Chế độ trắc nghiệm', 'Quiz mode')}>
            <button type="button" role="tab" aria-selected={mode === 'practice'} tabIndex={mode === 'practice' ? 0 : -1} className={mode === 'practice' ? 'is-active' : ''} onClick={() => restart('practice')}>
              {t('Giải thích ngay', 'Instant explanations')}
            </button>
            <button type="button" role="tab" aria-selected={mode === 'timed'} tabIndex={mode === 'timed' ? 0 : -1} className={mode === 'timed' ? 'is-active' : ''} onClick={() => restart('timed')}>
              {t('Thi bấm giờ 5 phút', '5-minute timed quiz')}
            </button>
          </div>
          {mode === 'timed' && !finished ? (
            <span className={`mos-compass-timer ${remaining < 60 ? 'is-urgent' : ''}`}>
              <Clock size={14} /> {mm}:{ss}
            </span>
          ) : (
            <span>{t('Câu', 'Question')} {Math.min(index + 1, questions.length)}/{questions.length}</span>
          )}
        </div>

        {!finished && current ? (
          <>
            <p className="mos-drill-q">{index + 1}. {current.prompt}</p>
            <div className="mos-drill-options">
              {current.options.map((opt, idx) => {
                const isSelected = selected === idx;
                const showResult = revealed;
                const cls = [
                  'mos-drill-opt',
                  showResult && idx === current.answerIndex ? 'is-correct' : '',
                  showResult && isSelected && idx !== current.answerIndex ? 'is-wrong' : '',
                  !showResult && isSelected ? 'is-selected' : '',
                ].filter(Boolean).join(' ');
                return (
                  <button key={opt} type="button" className={cls} aria-pressed={isSelected} aria-disabled={revealed} onClick={() => pickOption(idx)}>
                    <span className="mos-drill-key">{KEYS[idx]}</span>
                    <span>{opt}</span>
                  </button>
                );
              })}
            </div>

            {revealed && (
              <div className="mos-drill-explain">
                <strong>{selected === current.answerIndex ? t('Chính xác.', 'Correct.') : `${t('Đáp án đúng', 'Correct answer')}: ${KEYS[current.answerIndex]}.`}</strong> {current.explanation}
              </div>
            )}
          </>
        ) : (
          <div className="mos-audit-list">
            <div className={`mos-report-banner ${correctCount >= Math.ceil(questions.length * 0.7) ? 'is-pass' : 'is-fail'}`}>
              <div className="mos-report-verdict">
                <div className="mos-verdict-icon">
                  {correctCount >= Math.ceil(questions.length * 0.7) ? <CheckCircle2 size={24} /> : <XCircle size={24} />}
                </div>
                <div>
                  <h3>{t(`Hoàn thành ${correctCount}/${questions.length} câu đúng`, `${correctCount}/${questions.length} correct answers`)}</h3>
                  <p>{t('Tỷ lệ chính xác', 'Accuracy')} {Math.round((correctCount / questions.length) * 100)}% · {t('Chế độ', 'Mode:')} {mode === 'timed' ? t('Thi bấm giờ', 'Timed quiz') : t('Giải thích ngay', 'Instant explanations')}</p>
                </div>
              </div>
            </div>
            <div className="mos-audit-proj">
              {questions.map((q, idx) => {
                const ok = answers[q.id] === q.answerIndex;
                return (
                  <div key={q.id} className="mos-audit-row">
                    {ok
                      ? <CheckCircle2 size={17} color="#15803d" style={{ flex: 'none', marginTop: 2 }} />
                      : <XCircle size={17} color="#dc2626" style={{ flex: 'none', marginTop: 2 }} />}
                    <div>
                      <strong>{t('Câu', 'Question')} {idx + 1}: {q.prompt}</strong>
                      <span>{t('Đáp án', 'Answer')} {KEYS[q.answerIndex]}: {q.options[q.answerIndex]} — {q.explanation}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <footer className="mos-modal-foot">
        {!finished ? (
          <>
            <button type="button" className="mos-btn" disabled={index === 0} onClick={() => setIndex((i) => Math.max(0, i - 1))}>
              {t('Câu trước', 'Previous')}
            </button>
            <button type="button" className="mos-btn mos-btn-primary" disabled={selected === undefined} onClick={handleNext}>
              {index + 1 < questions.length ? <>{t('Câu tiếp theo', 'Next question')} <ArrowRight size={14} /></> : t('Nộp bài trắc nghiệm', 'Submit quiz')}
            </button>
          </>
        ) : (
          <>
            <button type="button" className="mos-btn" onClick={() => restart(mode)}>
              <RotateCcw size={14} /> {t('Làm lại', 'Try again')}
            </button>
            <button type="button" className="mos-btn mos-btn-primary" onClick={onClose}>
              {t('Hoàn tất', 'Done')}
            </button>
          </>
        )}
      </footer>
    </MosDialog>
  );
}
