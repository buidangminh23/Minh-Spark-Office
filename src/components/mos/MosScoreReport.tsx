import { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpenCheck,
  CheckCircle2,
  HelpCircle,
  ChevronDown,
  Printer,
  RotateCcw,
  Sparkles,
  Target,
  XCircle,
} from 'lucide-react';
import { gradeDetailEn } from '../../lib/mos/englishContent';
import { domainsForTrack, MOS_MAX_SCORE, projectById, sessionLabel, trackMeta } from '../../lib/mos/grader';
import { solutionForTask } from '../../lib/mos/solutions';
import type { MosAttemptRecord, MosLang, MosProject } from '../../lib/mos/types';
import { MosDialog } from './MosDialog';
import { MosSolutionCard } from './MosSolutionCard';

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const RING_R = 38;
const RING_C = 2 * Math.PI * RING_R;

export function MosScoreReport({
  attempt,
  lang,
  customProjects,
  onClose,
  onRetryProject,
  onReviewFailed,
  onRetake,
}: {
  attempt: MosAttemptRecord;
  lang: MosLang;
  customProjects?: ReadonlyArray<MosProject>;
  onClose: () => void;
  onRetryProject: (projectId: string) => void;
  onReviewFailed?: (failedTaskIds: string[]) => void;
  onRetake: () => void;
}) {
  const t = (vi: string, en: string) => (lang === 'en' ? en : vi);
  const track = trackMeta(attempt.track);
  const domainNames = new Map(domainsForTrack(attempt.track).map((domain) => [domain.id, domain.nameEn]));
  const manualTasks = attempt.manualTasks ?? 0;
  const verdict = attempt.passed ? 'is-pass' : 'is-fail';
  const scorePct = Math.max(0, Math.min(100, (attempt.score / MOS_MAX_SCORE) * 100));
  const passPct = Math.max(0, Math.min(100, (attempt.passingScore / MOS_MAX_SCORE) * 100));
  const failedTaskIds = useMemo(
    () => attempt.projects.flatMap((p) => p.tasks.filter((task) => !task.passed && !task.manual).map((task) => task.taskId)),
    [attempt.projects],
  );

  const [displayScore, setDisplayScore] = useState(0);
  const [ringReady, setRingReady] = useState(false);
  const [openSolutions, setOpenSolutions] = useState<Record<string, boolean>>(() => {
    const initial: Record<string, boolean> = {};
    if (failedTaskIds.length > 0) initial[failedTaskIds[0]] = true;
    return initial;
  });

  useEffect(() => {
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced || attempt.score === 0) {
      const id = requestAnimationFrame(() => {
        setDisplayScore(attempt.score);
        setRingReady(true);
      });
      return () => cancelAnimationFrame(id);
    }
    const rafRing = requestAnimationFrame(() => setRingReady(true));
    const duration = 560;
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplayScore(Math.round(attempt.score * eased));
      if (progress < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(rafRing);
      cancelAnimationFrame(frame);
    };
  }, [attempt.score]);

  const toggleSolution = (taskId: string) => {
    setOpenSolutions((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  };

  const allFailedOpen = failedTaskIds.length > 0 && failedTaskIds.every((id) => openSolutions[id]);

  const toggleAllFailed = () => {
    if (allFailedOpen) {
      setOpenSolutions({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const id of failedTaskIds) next[id] = true;
    setOpenSolutions(next);
  };

  const dashOffset = ringReady ? RING_C * (1 - scorePct / 100) : RING_C;

  return (
    <MosDialog
      label={t('Phiếu điểm bài thi MOS', 'MOS exam score report')}
      title={`${t('Phiếu điểm & Đáp án chi tiết', 'Score Report & Detailed Answers')} · ${track.title} (${attempt.examCode})`}
      closeLabel={t('Đóng phiếu điểm', 'Close score report')}
      className="mos-modal-lg mos-report-modal"
      onClose={onClose}
    >

      <div className="mos-modal-body">
        <div className={`mos-report-banner ${verdict}`}>
          {attempt.passed && (
            <div className="mos-celebrate-burst" aria-hidden="true">
              <span /><span /><span /><span /><span /><span />
            </div>
          )}
          <div className="mos-report-verdict">
            <div className="mos-verdict-icon" aria-hidden="true">
              {attempt.passed ? <Award size={26} /> : <XCircle size={26} />}
            </div>
            <div>
              <h3>
                {attempt.passed ? (
                  <span className="mos-verdict-title-row">
                    <Sparkles size={18} /> {t('ĐẠT CHUẨN CHỨNG CHỈ MOS', 'MOS PASSING STANDARD MET')}
                  </span>
                ) : manualTasks > 0 && attempt.score >= attempt.passingScore
                    ? t('CÒN CÂU CẦN TỰ ĐỐI CHIẾU', 'SOME TASKS NEED A MANUAL CHECK')
                    : attempt.totalTasks === 0
                      ? t('ĐỀ NÀY CẦN TỰ ĐỐI CHIẾU', 'THIS EXAM NEEDS A MANUAL CHECK')
                      : t('CHƯA ĐẠT NGƯỠNG ĐIỂM CHUẨN', 'BELOW THE PASSING SCORE')}
              </h3>
              <p>
                {sessionLabel({ ...attempt, label: attempt.formatLabel }, attempt.config?.lang ?? 'vi', lang)} · MOS {attempt.version} · {t(`Hoàn thành ${attempt.passedTasks}/${attempt.totalTasks} nhiệm vụ trong`, `${attempt.passedTasks}/${attempt.totalTasks} tasks correct in`)} {formatDuration(attempt.durationSec)}
                  {manualTasks > 0 && ` · ${t(`${manualTasks} câu cần tự đối chiếu, không tính vào điểm`, `${manualTasks} tasks to check manually, not scored`)}`}
              </p>
            </div>
          </div>

          <div className="mos-report-score-wrap">
            <div className="mos-score-ring" aria-hidden="true">
              <svg viewBox="0 0 92 92" width="84" height="84">
                <circle className="mos-ring-track" cx="46" cy="46" r={RING_R} />
                <circle
                  className={`mos-ring-fill ${verdict}`}
                  cx="46"
                  cy="46"
                  r={RING_R}
                  strokeDasharray={RING_C}
                  strokeDashoffset={dashOffset}
                />
              </svg>
              <div className="mos-ring-center">
                <strong>{displayScore}</strong>
                <span>/ {MOS_MAX_SCORE}</span>
              </div>
            </div>
            <div className="mos-report-score-meta">
              <span>{t('Chuẩn đạt', 'Passing score')}</span>
              <strong>{attempt.passingScore}{t(' đ', '')}</strong>
            </div>
          </div>
        </div>

        <div className="mos-gauge" aria-label={t(`Điểm số ${attempt.score} trên ${MOS_MAX_SCORE}`, `Score ${attempt.score} out of ${MOS_MAX_SCORE}`)}>
          <div className="mos-gauge-track">
            <div
              className={`mos-gauge-fill ${verdict}`}
              style={{ width: `${ringReady ? scorePct : 0}%` }}
            />
            <div className="mos-gauge-marker" style={{ left: `${passPct}%` }}>
              <span>{t('Ngưỡng đạt', 'Pass mark')} {attempt.passingScore}</span>
            </div>
          </div>
        </div>

        <div>
          <div className="mos-panel-head" style={{ marginBottom: 10 }}>
            <h3>{t('Phân tích theo miền kỹ năng (Section Analysis)', 'Section Analysis')}</h3>
            <span>{new Date(attempt.completedAt).toLocaleString(t('vi-VN', 'en-GB'))}</span>
          </div>
          <div className="mos-domain-list" style={{ ['--mos-accent' as string]: track.accent }}>
            {attempt.domains.map((domain) => (
              <div key={domain.domainId} className="mos-domain-row">
                <div className="mos-domain-top">
                  <strong>{domain.code} · {t(domain.name, domainNames.get(domain.domainId) ?? domain.name)}</strong>
                  <span>{domain.passedCount}/{domain.totalCount} ({domain.percent}%)</span>
                </div>
                <div className="mos-domain-bar">
                  <i style={{ width: `${ringReady ? domain.percent : 0}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>

        <div>
          <div className="mos-panel-head" style={{ marginBottom: 10 }}>
            <h3>{t('Chi tiết chấm tự động & Đáp án từng bước', 'Grading Details & Step-by-step Answers')}</h3>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {failedTaskIds.length > 0 && (
                <button type="button" className="mos-btn" onClick={toggleAllFailed}>
                  <BookOpenCheck size={14} /> {allFailedOpen ? t('Thu gọn đáp án', 'Collapse answers') : t(`Mở đáp án ${failedTaskIds.length} câu sai`, `Show answers for ${failedTaskIds.length} missed tasks`)}
                </button>
              )}
            </div>
          </div>
          <div className="mos-audit-list">
            {attempt.projects.map((project) => {
              const fullProject = projectById(project.projectId, customProjects);
              return (
                <div key={project.projectId} className="mos-audit-proj">
                  <div className="mos-audit-proj-head">
                    <strong>{t(project.projectTitle, fullProject?.titleEn ?? project.projectTitle)} · {project.passedCount}/{project.totalCount} {t('câu đạt', 'tasks passed')}{project.manualCount ? ` · ${project.manualCount} ${t('câu tự đối chiếu', 'to check manually')}` : ''}</strong>
                    <button type="button" className="mos-btn" disabled={!fullProject} title={fullProject ? undefined : t('Dự án này không còn trên máy', 'This project is no longer on this device')} onClick={() => onRetryProject(project.projectId)}>
                      <RotateCcw size={14} /> {t('Luyện lại dự án này', 'Practice this project again')}
                    </button>
                  </div>
                  {project.tasks.map((task, idx) => {
                    const taskDef = fullProject?.tasks.find((item) => item.id === task.taskId);
                    const solution = taskDef ? solutionForTask(taskDef, fullProject, lang) : null;
                    const isOpen = Boolean(openSolutions[task.taskId]);
                    return (
                      <div key={task.taskId} className={`mos-audit-item ${isOpen ? 'is-expanded' : ''}`}>
                        <div className="mos-audit-row">
                          {task.manual
                            ? <HelpCircle size={18} style={{ flex: 'none', marginTop: 2, color: 'var(--ws-muted)' }} />
                            : task.passed
                            ? <CheckCircle2 size={18} color="#15803d" style={{ flex: 'none', marginTop: 2 }} />
                            : <XCircle size={18} color="#dc2626" style={{ flex: 'none', marginTop: 2 }} />}
                          <div className="mos-audit-row-main">
                            <strong>{t('Câu', 'Task')} {idx + 1}: {t(task.title, task.titleEn ?? taskDef?.titleEn ?? task.title)}</strong>
                            <span>{t(task.detail, gradeDetailEn(task, taskDef ?? { ...task, instruction: task.titleEn ?? task.title }))}</span>
                          </div>
                          {solution && (
                            <button
                              type="button"
                              className={`mos-audit-sol-btn ${isOpen ? 'is-open' : ''}`}
                              aria-expanded={isOpen}
                              onClick={() => toggleSolution(task.taskId)}
                            >
                              <BookOpenCheck size={13} />
                              <span>{isOpen ? t('Ẩn đáp án', 'Hide answer') : t('Xem đáp án', 'Show answer')}</span>
                              <ChevronDown size={14} className="mos-chevron" />
                            </button>
                          )}
                        </div>
                        {solution && (
                          <div className={`mos-accordion ${isOpen ? 'is-open' : ''}`}>
                            <div className="mos-accordion-inner">
                              <div className="mos-audit-sol-wrap">
                                <MosSolutionCard solution={solution} lang={lang} compact />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <footer className="mos-modal-foot">
        <button type="button" className="mos-btn" onClick={() => window.print()}>
          <Printer size={15} /> {t('In phiếu điểm', 'Print report')}
        </button>
        {failedTaskIds.length > 0 && onReviewFailed && (
          <button type="button" className="mos-btn" onClick={() => onReviewFailed(failedTaskIds)}>
            <Target size={15} /> {t(`Ôn ngay ${failedTaskIds.length} câu vừa sai`, `Review ${failedTaskIds.length} missed tasks`)}
          </button>
        )}
        <button type="button" className="mos-btn" onClick={onRetake}>
          <RotateCcw size={15} /> {t('Thi lại bài này', 'Retake this exam')}
        </button>
        <button type="button" className="mos-btn mos-btn-primary" onClick={onClose}>
          {t('Về trang Ôn thi MOS', 'Back to MOS practice')}
        </button>
      </footer>
    </MosDialog>
  );
}
