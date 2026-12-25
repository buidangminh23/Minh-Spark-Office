import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  BookOpenCheck,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Flag,
  HelpCircle,
  PanelBottom,
  Pause,
  Play,
  Send,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { copyText } from '../../lib/shellActions';
import { flushOpenDocuments, saveActiveDocumentForExit, useDocumentCloser } from '../../lib/documentCloser';
import { loadEditor, loadedEditors } from '../../lib/editorModules';
import {
  domainsForTrack,
  examCodeFor,
  gradeExamAttempt,
  gradeSingleTask,
  projectById,
  sessionInLanguage,
  tasksForProjectInSession,
  trackMeta,
  versionMeta,
} from '../../lib/mos/grader';
import { cappedDuration, createExamClock, shortcutKey } from '../../lib/mos/examClock';
import { createDraftGate } from '../../lib/mos/draftGate';
import { leaveExam } from '../../lib/mos/leaveExam';
import { moveTabFocus } from '../../lib/tabList';
import { gradeDetailEn, taskHintEn, taskRibbonPathEn } from '../../lib/mos/englishContent';
import { solutionForTask } from '../../lib/mos/solutions';
import { MOS_EXAM_DOC_PREFIX } from '../../lib/mos/types';
import type {
  MosAttemptRecord,
  MosLang,
  MosProject,
  MosSavedDraft,
  MosSessionConfig,
  MosTaskGrade,
} from '../../lib/mos/types';
import type { DocContent, FileContent, FileMeta, SheetContent, SlideContent } from '../../lib/storage';
import { useUi } from '../ui';
import { MosDialog } from './MosDialog';
import { MosSolutionCard } from './MosSolutionCard';

const DRAFT_SAVE_MS = 20_000;
const FONT_STEPS = [14, 16, 18] as const;

function formatHms(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function coverPageBehind(overlay: HTMLElement): () => void {
  const covered: HTMLElement[] = [];
  for (let layer = overlay; layer.parentElement && layer.parentElement !== document.body; layer = layer.parentElement) {
    for (const sibling of layer.parentElement.children) {
      if (sibling === layer || !(sibling instanceof HTMLElement) || sibling.inert || sibling.matches('.toasts, input')) continue;
      sibling.inert = true;
      covered.push(sibling);
    }
  }
  return () => covered.forEach((element) => { element.inert = false; });
}

function makeTempMeta(project: MosProject): FileMeta {
  const now = Date.now();
  return {
    id: `${MOS_EXAM_DOC_PREFIX}${project.id}`,
    name: project.fileName,
    kind: project.kind,
    createdAt: now,
    updatedAt: now,
    openedAt: now,
    starred: false,
    deletedAt: null,
    size: 4096,
    preview: project.title,
  };
}

function withoutTasks<T>(marks: Record<string, T>, project: MosProject): Record<string, T> {
  const ids = new Set(project.tasks.map((task) => task.id));
  return Object.fromEntries(Object.entries(marks).filter(([id]) => !ids.has(id)));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function renderInstructionWithCopyTokens(
  text: string,
  tokens: string[] | undefined,
  copiedToken: string | null,
  copyTitle: string,
  onCopy: (token: string) => void,
): { nodes: ReactNode; matchedCount: number } {
  const unique = [...new Set((tokens ?? []).map((t) => t.trim()).filter((t) => t.length >= 2))]
    .sort((a, b) => b.length - a.length);
  if (unique.length === 0) return { nodes: text, matchedCount: 0 };

  const pattern = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'g');
  const parts = text.split(pattern);
  if (parts.length === 1) return { nodes: text, matchedCount: 0 };

  const tokenSet = new Set(unique);
  let matchedCount = 0;
  const nodes = parts.map((part, idx) => {
    if (tokenSet.has(part)) {
      matchedCount += 1;
      const isCopied = copiedToken === part;
      return (
        <button
          key={`${idx}-${part}`}
          type="button"
          className={`mos-copy-token ${isCopied ? 'is-copied' : ''}`}
          title={copyTitle}
          onClick={() => onCopy(part)}
        >
          {part}
        </button>
      );
    }
    return <Fragment key={idx}>{part}</Fragment>;
  });
  return { nodes, matchedCount };
}

export function MosExamRunner({
  config,
  sessionId,
  initialDraft,
  customProjects,
  onSaveDraft,
  onClearDraft,
  onCancel,
  onFinish,
  onSaveCopyToWorkspace,
}: {
  config: MosSessionConfig;
  sessionId: string;
  initialDraft?: MosSavedDraft | null;
  customProjects?: ReadonlyArray<MosProject>;
  onSaveDraft: (draft: MosSavedDraft) => Promise<boolean>;
  onClearDraft: () => void;
  onCancel: () => void;
  onFinish: (attempt: MosAttemptRecord) => void;
  onSaveCopyToWorkspace: (name: string, content: FileContent) => void;
}) {
  const ui = useUi();
  const track = trackMeta(config.track);
  const versionInfo = versionMeta(config.version);
  const examCode = examCodeFor(config.track, config.version, config.level);
  const domains = useMemo(() => domainsForTrack(config.track), [config.track]);

  const projects = useMemo(
    () => config.projectIds.map((id) => projectById(id, customProjects)).filter((p): p is MosProject => Boolean(p)),
    [config.projectIds, customProjects],
  );

  const [started, setStarted] = useState(Boolean(initialDraft) || config.mode !== 'exam');
  const [lang, setLang] = useState<MosLang>(initialDraft?.config.lang ?? config.lang ?? 'vi');
  const t = (vi: string, en: string) => (lang === 'en' ? en : vi);
  const [editorReady, setEditorReady] = useState(() => Boolean(loadedEditors[track.editorKind]));
  const [editorError, setEditorError] = useState(false);
  const [projectIndex, setProjectIndex] = useState(() => Math.min(initialDraft?.projectIndex ?? 0, Math.max(0, projects.length - 1)));
  const [activeTab, setActiveTab] = useState<'overview' | number>(initialDraft?.activeTab ?? 0);
  const [taskSlideDir, setTaskSlideDir] = useState<'none' | 'next' | 'prev'>('none');
  const [consoleHeight, setConsoleHeight] = useState(config.version === '365' ? 236 : 220);
  const [fontIndex, setFontIndex] = useState(0);
  const [showHint, setShowHint] = useState(false);
  const [solutionDrawerOpen, setSolutionDrawerOpen] = useState(false);
  const solutionButtonRef = useRef<HTMLButtonElement>(null);
  const runnerRef = useRef<HTMLDivElement>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [completedTasks, setCompletedTasks] = useState<Record<string, boolean>>(initialDraft?.completedTasks ?? {});
  const [reviewTasks, setReviewTasks] = useState<Record<string, boolean>>(initialDraft?.reviewTasks ?? {});
  const [liveChecks, setLiveChecks] = useState<Record<string, MosTaskGrade>>({});
  const [resetEpochs, setResetEpochs] = useState<Record<string, number>>({});
  const [elapsedSec, setElapsedSec] = useState(initialDraft?.elapsedSec ?? 0);
  const [submitting, setSubmitting] = useState(false);
  const [copiedToken, setCopiedToken] = useState<string | null>(null);
  const [initialDocs, setInitialDocs] = useState<Record<string, FileContent>>(() =>
    Object.fromEntries(projects.map((p) => [p.id, initialDraft?.docs[p.id] ? structuredClone(initialDraft.docs[p.id]) : p.createStarter()])),
  );

  const docsRef = useRef<Record<string, FileContent>>({});
  const elapsedRef = useRef(initialDraft?.elapsedSec ?? 0);
  const [gate] = useState(() => createDraftGate(Boolean(initialDraft)));
  const editedDocs = useRef(new Set(Object.keys(initialDraft?.docs ?? {})));
  const saveWarned = useRef(false);

  useEffect(() => {
    for (const project of projects) {
      if (!docsRef.current[project.id] && initialDocs[project.id]) {
        docsRef.current[project.id] = initialDocs[project.id];
      }
    }
  }, [projects, initialDocs]);

  useEffect(() => {
    elapsedRef.current = elapsedSec;
  }, [elapsedSec]);

  const currentProject = projects[projectIndex] ?? projects[0];
  const currentTasks = useMemo(
    () => (currentProject ? tasksForProjectInSession(currentProject, config.focusTaskIds) : []),
    [currentProject, config.focusTaskIds],
  );
  const currentTask = typeof activeTab === 'number' ? currentTasks[activeTab] ?? currentTasks[0] : null;
  const currentResetEpoch = currentProject ? (resetEpochs[currentProject.id] ?? 0) : 0;

  const currentMeta = useMemo(
    () => (currentProject ? makeTempMeta(currentProject) : null),
    [currentProject],
  );
  const currentInitialContent = currentProject ? (initialDocs[currentProject.id] ?? null) : null;

  useEffect(() => {
    if (loadedEditors[track.editorKind]) return;
    let alive = true;
    loadEditor(track.editorKind).then(
      () => { if (alive) setEditorReady(true); },
      () => { if (alive) setEditorError(true); },
    );
    return () => { alive = false; };
  }, [track.editorKind]);

  useEffect(() => {
    if (!started || !editorReady || currentProject?.kind !== 'doc') return;
    const resetScroll = () => {
      const ws = document.querySelector('.mos-runner .doc-workspace, .mos-runner .doc-canvas');
      if (ws) ws.scrollTop = 0;
    };
    const t1 = setTimeout(resetScroll, 120);
    const t2 = setTimeout(resetScroll, 420);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [started, editorReady, currentProject?.id, currentProject?.kind, currentResetEpoch]);

  const buildSnapshot = useCallback((): Record<string, FileContent> => {
    const snapshot: Record<string, FileContent> = {};
    for (const project of projects) {
      snapshot[project.id] = docsRef.current[project.id] ?? initialDocs[project.id] ?? project.createStarter();
    }
    return snapshot;
  }, [projects, initialDocs]);

  const saveDraft = () => onSaveDraft({
    sessionId,
    config: sessionInLanguage(config, lang),
    projectIndex,
    activeTab,
    elapsedSec: elapsedRef.current,
    completedTasks,
    reviewTasks,
    docs: Object.fromEntries(Object.entries(buildSnapshot()).filter(([id]) => editedDocs.current.has(id))),
    savedAt: Date.now(),
  });

  const autosave = async () => {
    if (!started || !gate.canSave()) return true;
    const saved = await saveDraft();
    if (saved) {
      saveWarned.current = false;
    } else if (!saveWarned.current) {
      saveWarned.current = true;
      ui.toast(t('Không tự lưu được bài thi vì bộ nhớ của trình duyệt đã đầy. Hãy giải phóng dung lượng.', 'The exam could not be saved automatically because browser storage is full. Free up some space.'), true);
    }
    return saved;
  };
  const latestAutosave = useRef(autosave);
  useLayoutEffect(() => {
    latestAutosave.current = autosave;
  });
  useDocumentCloser(() => latestAutosave.current());

  useLayoutEffect(() => () => {
    flushOpenDocuments();
    void latestAutosave.current();
  }, []);

  useEffect(() => {
    void latestAutosave.current();
  }, [completedTasks, reviewTasks, projectIndex, activeTab]);

  useEffect(() => {
    const save = () => { void latestAutosave.current(); };
    const saveWhenHidden = () => { if (document.visibilityState === 'hidden') save(); };
    const timer = setInterval(save, DRAFT_SAVE_MS);
    const saveBeforeClosing = () => {
      flushOpenDocuments();
      save();
    };
    window.addEventListener('pagehide', saveBeforeClosing);
    document.addEventListener('visibilitychange', saveWhenHidden);
    return () => {
      clearInterval(timer);
      window.removeEventListener('pagehide', saveBeforeClosing);
      document.removeEventListener('visibilitychange', saveWhenHidden);
    };
  }, []);

  const submitExam = useCallback(async (autoByTimeout = false) => {
    if (gate.isSubmitted()) return;
    gate.submit();
    setSubmitting(true);
    try {
      await saveActiveDocumentForExit().catch(() => false);
      const snapshot = buildSnapshot();
      const attempt = gradeExamAttempt({
        config: sessionInLanguage(config, lang),
        contentsByProjectId: snapshot,
        durationSec: cappedDuration(elapsedRef.current, config.timeLimitSec),
        customProjects,
      });
      onClearDraft();
      if (autoByTimeout) ui.toast(lang === 'en' ? 'Time is up. The exam was submitted and graded automatically.' : 'Hết thời gian làm bài. Hệ thống đã tự động nộp bài và chấm điểm.');
      onFinish(attempt);
    } catch {
      gate.reopen();
      ui.toast(lang === 'en' ? 'The exam could not be submitted. Your work is kept, so submit again.' : 'Chưa nộp được bài. Bài làm vẫn được giữ, hãy bấm nộp lại.', true);
    } finally {
      setSubmitting(false);
    }
  }, [buildSnapshot, config, customProjects, gate, lang, onClearDraft, onFinish, ui]);

  useEffect(() => {
    if (!started || submitting) return;
    const clock = createExamClock(elapsedRef.current);
    const timer = setInterval(() => {
      const next = Math.max(elapsedRef.current, clock.elapsed());
      elapsedRef.current = next;
      setElapsedSec(next);
      if (config.timeLimitSec !== null && next >= config.timeLimitSec) {
        clearInterval(timer);
        void submitExam(true);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [started, submitting, config.timeLimitSec, submitExam]);

  const handleEditorSave = useCallback(async (_meta: FileMeta, nextContent: FileContent) => {
    if (currentProject && gate.accepts(currentProject.id, currentResetEpoch)) {
      docsRef.current[currentProject.id] = structuredClone(nextContent);
      editedDocs.current.add(currentProject.id);
      gate.touch();
      setLiveChecks((prev) => (currentProject.tasks.some((task) => prev[task.id]) ? withoutTasks(prev, currentProject) : prev));
      void latestAutosave.current();
    }
    return true;
  }, [currentProject, currentResetEpoch, gate]);

  const handleCopyToken = useCallback(async (token: string) => {
    const copied = await copyText(token);
    ui.toast(copied ? `${lang === 'en' ? 'Copied' : 'Đã sao chép'}: ${token}` : lang === 'en' ? 'The text could not be copied. Select it and copy it manually.' : 'Chưa sao chép được văn bản. Hãy chọn chữ và sao chép thủ công.', !copied);
    if (!copied) return false;
    setCopiedToken(token);
    setTimeout(() => {
      setCopiedToken((prev) => (prev === token ? null : prev));
    }, 1600);
    return true;
  }, [lang, ui]);

  const selectTabWithDir = useCallback((nextTab: 'overview' | number, animate = true) => {
    if (!animate) {
      setTaskSlideDir('none');
    } else {
      const curRank = activeTab === 'overview' ? -1 : activeTab;
      const nextRank = nextTab === 'overview' ? -1 : nextTab;
      setTaskSlideDir(nextRank > curRank ? 'next' : nextRank < curRank ? 'prev' : 'none');
    }
    setActiveTab(nextTab);
    setShowHint(false);
  }, [activeTab]);

  const switchProject = useCallback(async (nextIndex: number, nextTab: 'overview' | number = 0) => {
    if (nextIndex < 0 || nextIndex >= projects.length) return;
    await saveActiveDocumentForExit().catch(() => false);
    if (currentProject && docsRef.current[currentProject.id]) {
      const savedCopy = structuredClone(docsRef.current[currentProject.id]);
      setInitialDocs((prev) => ({ ...prev, [currentProject.id]: savedCopy }));
    }
    setTaskSlideDir(nextIndex > projectIndex ? 'next' : 'prev');
    setProjectIndex(nextIndex);
    setActiveTab(nextTab);
    setShowHint(false);
  }, [currentProject, projectIndex, projects.length]);

  const handleRestartProject = async () => {
    if (!currentProject) return;
    const answer = await ui.ask({
      title: t('Restart Project — Đặt lại dự án', 'Restart Project'),
      message: t(
        `Khôi phục tệp “${currentProject.fileName}” về trạng thái ban đầu? Mọi thao tác và dấu hoàn thành trong dự án này sẽ bị xoá.`,
        `Restore “${currentProject.fileName}” to its original state? All work and completion marks in this project will be removed.`,
      ),
      confirmText: t('Đặt lại', 'Reset'),
      cancelText: t('Huỷ', 'Cancel'),
      danger: true,
    });
    if (!answer || gate.isSubmitted()) return;
    const fresh = currentProject.createStarter();
    gate.restart(currentProject.id);
    docsRef.current[currentProject.id] = fresh;
    setInitialDocs((prev) => ({ ...prev, [currentProject.id]: fresh }));
    setResetEpochs((prev) => ({ ...prev, [currentProject.id]: (prev[currentProject.id] ?? 0) + 1 }));
    editedDocs.current.delete(currentProject.id);
    setLiveChecks((prev) => withoutTasks(prev, currentProject));
    setCompletedTasks((prev) => withoutTasks(prev, currentProject));
    setReviewTasks((prev) => withoutTasks(prev, currentProject));
    ui.toast(t(`Đã khôi phục “${currentProject.fileName}” về bản gốc`, `“${currentProject.fileName}” was restored to the original`));
  };

  const handleSaveProject = async () => {
    if (!currentProject) return;
    await saveActiveDocumentForExit().catch(() => false);
    const content = docsRef.current[currentProject.id] ?? initialDocs[currentProject.id] ?? currentProject.createStarter();
    onSaveCopyToWorkspace(currentProject.fileName, structuredClone(content));
  };

  const handlePauseAndSaveDraft = async () => {
    const outcome = await leaveExam({ isSubmitted: gate.isSubmitted, flushEdits: saveActiveDocumentForExit, save: saveDraft });
    if (outcome === 'unsaved') {
      ui.toast(t('Không lưu tạm được bài thi vì bộ nhớ của trình duyệt đã đầy. Hãy giải phóng dung lượng rồi thử lại trước khi thoát.', 'The exam could not be saved because browser storage is full. Free up some space and try again before leaving.'), true);
      return;
    }
    if (outcome !== 'left') return;
    ui.toast(t('Đã lưu tạm bài thi MOS. Bạn có thể bấm Tiếp tục bất cứ lúc nào.', 'The exam is paused and saved. You can resume it at any time.'));
    gate.leave();
    onCancel();
  };

  const handleCheckCurrentTask = useCallback(async () => {
    if (!currentProject || !currentTask) return;
    await saveActiveDocumentForExit().catch(() => false);
    const content = docsRef.current[currentProject.id] ?? initialDocs[currentProject.id] ?? currentProject.createStarter();
    const result = gradeSingleTask(currentProject, currentTask.id, content);
    setLiveChecks((prev) => ({ ...prev, [currentTask.id]: result }));
    if (!result.manual) setCompletedTasks((prev) => ({ ...prev, [currentTask.id]: result.passed }));
    if (result.passed) ui.toast(lang === 'en' ? `Passed: ${currentTask.titleEn ?? currentTask.title}` : `Đạt: ${currentTask.title}`);
    else ui.toast(lang === 'en' ? gradeDetailEn(result, currentTask) : result.detail, !result.manual);
  }, [currentProject, currentTask, initialDocs, lang, ui]);

  const handleGradeProject = async () => {
    await saveActiveDocumentForExit().catch(() => false);
    if (projectIndex + 1 < projects.length) {
      const nextLabel = versionInfo.projectFormat === 'slash'
        ? `${projectIndex + 1} / ${projects.length}`
        : `${projectIndex + 1} of ${projects.length}`;
      const ok = await ui.ask({
        title: `${versionInfo.submitLabel} · Project ${nextLabel}`,
        message: t(
          `Lưu bài làm dự án “${currentProject?.title}” và chuyển sang Dự án ${projectIndex + 2}? Bạn vẫn có thể quay lại từ nút Summary.`,
          `Save your work on “${currentProject?.titleEn ?? currentProject?.title}” and go to Project ${projectIndex + 2}? You can come back from the Summary button.`,
        ),
        confirmText: t('Chuyển dự án', 'Next project'),
        cancelText: t('Huỷ', 'Cancel'),
      });
      if (ok) void switchProject(projectIndex + 1, 0);
      return;
    }
    setSummaryOpen(true);
  };

  const handleExit = async () => {
    const askToLeave = (keeps: boolean) => ui.ask({
      title: t('Thoát phòng thi MOS', 'Leave the MOS exam'),
      message: keeps
        ? t('Bài làm được giữ lại thành bài tạm dừng để làm tiếp sau và chưa được chấm điểm. Thoát phòng thi?', 'Your work is kept as a paused exam that you can resume later. It is not graded yet. Leave the exam?')
        : t('Chưa có thay đổi nào trong bài làm nên không có gì để lưu. Thoát phòng thi?', 'Nothing has been changed in this exam, so there is nothing to save. Leave the exam?'),
      confirmText: t('Thoát', 'Leave'),
      cancelText: t('Ở lại', 'Stay'),
    });
    const outcome = await leaveExam({
      isSubmitted: gate.isSubmitted,
      flushEdits: saveActiveDocumentForExit,
      confirm: async () => Boolean(await askToLeave(gate.isWorthKeeping())),
      save: async () => !gate.isWorthKeeping() || saveDraft(),
    });
    if (outcome === 'unsaved') {
      ui.toast(t('Không lưu được bài làm vì bộ nhớ của trình duyệt đã đầy. Hãy giải phóng dung lượng rồi thử lại.', 'Your work could not be saved because browser storage is full. Free up some space and try again.'), true);
      return;
    }
    if (outcome !== 'left') return;
    gate.leave();
    onCancel();
  };

  const toggleCompleted = useCallback((taskId: string) => {
    gate.touch();
    setCompletedTasks((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  }, [gate]);

  const toggleReview = useCallback((taskId: string) => {
    gate.touch();
    setReviewTasks((prev) => ({ ...prev, [taskId]: !prev[taskId] }));
  }, [gate]);

  const isLastTaskInProject = typeof activeTab === 'number' && activeTab >= currentTasks.length - 1;
  const isLastProject = projectIndex >= projects.length - 1;

  const goPrevTask = useCallback((animate = true) => {
    if (typeof activeTab === 'number') {
      selectTabWithDir(activeTab === 0 ? 'overview' : activeTab - 1, animate);
    }
  }, [activeTab, selectTabWithDir]);

  const goNextTask = useCallback((animate = true) => {
    if (activeTab === 'overview') {
      selectTabWithDir(0, animate);
    } else if (!isLastTaskInProject) {
      selectTabWithDir(activeTab + 1, animate);
    } else if (!isLastProject) {
      void switchProject(projectIndex + 1, 0);
    }
  }, [activeTab, isLastProject, isLastTaskInProject, projectIndex, selectTabWithDir, switchProject]);

  useEffect(() => {
    if (!started || summaryOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      const key = shortcutKey(event);
      if (key === 'arrowleft') {
        event.preventDefault();
        goPrevTask(false);
      } else if (key === 'arrowright') {
        event.preventDefault();
        goNextTask(false);
      } else if (key === 'm' && currentTask) {
        event.preventDefault();
        toggleCompleted(currentTask.id);
      } else if (key === 'r' && currentTask) {
        event.preventDefault();
        toggleReview(currentTask.id);
      } else if (key === 'h' && config.allowHints) {
        event.preventDefault();
        setShowHint((v) => !v);
      } else if (key === 'k' && config.allowLiveCheck && currentTask) {
        event.preventDefault();
        void handleCheckCurrentTask();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [started, summaryOpen, goPrevTask, goNextTask, currentTask, config.allowHints, config.allowLiveCheck, handleCheckCurrentTask, toggleCompleted, toggleReview]);

  useEffect(() => {
    if (!started || !runnerRef.current) return;
    return coverPageBehind(runnerRef.current);
  }, [started]);

  const startResize = (event: React.PointerEvent) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = consoleHeight;
    const onMove = (moveEvent: PointerEvent) => {
      const delta = startY - moveEvent.clientY;
      setConsoleHeight(Math.max(176, Math.min(440, startHeight + delta)));
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  };

  const remainingSec = config.timeLimitSec !== null ? Math.max(0, config.timeLimitSec - elapsedSec) : null;
  const timerWarn = remainingSec !== null && remainingSec <= 300 && remainingSec > 60;
  const timerUrgent = remainingSec !== null && remainingSec <= 60;
  const totalSessionTasks = projects.reduce((sum, p) => sum + tasksForProjectInSession(p, config.focusTaskIds).length, 0);
  const completedSessionCount = projects.reduce(
    (sum, p) => sum + tasksForProjectInSession(p, config.focusTaskIds).filter((t) => completedTasks[t.id] || liveChecks[t.id]?.passed).length,
    0,
  );
  const currentSolution = useMemo(
    () => (currentTask ? solutionForTask(currentTask, currentProject, lang) : null),
    [currentTask, currentProject, lang],
  );

  const DocEditor = loadedEditors.doc;
  const SheetEditor = loadedEditors.sheet;
  const SlideEditor = loadedEditors.slide;

  if (!started) {
    return (
      <MosDialog
        label={t('Hướng dẫn trước khi bắt đầu bài thi MOS', 'Before you start the MOS exam')}
        title={`${t('Phòng thi mô phỏng', 'Mock exam room')} ${versionInfo.short} · ${track.title} (${examCode})`}
        closeLabel={t('Huỷ', 'Cancel')}
        closeOnBackdrop={false}
        onClose={onCancel}
      >
        <div className="mos-modal-body">
          <div className="mos-briefing-grid">
            <div className="mos-briefing-cell">
              <span>{t('Mã kỳ thi', 'Exam code')}</span>
              <strong>{examCode} · {versionInfo.short}</strong>
            </div>
            <div className="mos-briefing-cell">
              <span>{t('Thời gian làm bài', 'Time limit')}</span>
              <strong>{config.timeLimitSec ? `${Math.round(config.timeLimitSec / 60)} ${t('phút', 'minutes')}` : t('Không giới hạn', 'No limit')}</strong>
            </div>
            <div className="mos-briefing-cell">
              <span>{t('Quy mô đề thi', 'Exam size')}</span>
              <strong>{projects.length} {t('dự án', 'projects')} · {totalSessionTasks} {t('nhiệm vụ', 'tasks')}</strong>
            </div>
            <div className="mos-briefing-cell">
              <span>{t('Điểm chuẩn đạt', 'Passing score')}</span>
              <strong>{config.passingScore} / 1000</strong>
            </div>
          </div>

          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: 15 }}>{t('Giao diện đúng phiên bản', 'Layout of')} {versionInfo.label}</h3>
            <ul className="mos-rules-list">
              <li>{t('Khung soạn thảo và thanh câu hỏi phía dưới theo đúng giao diện', 'The editor and the question bar below follow the layout of')} <strong>{track.appName} · {t(versionInfo.uiSummary, versionInfo.uiSummaryEn)}</strong>.</li>
              <li>{t('Bấm trực tiếp vào các cụm chữ gạch chân chấm (Click-to-Copy) trong đề bài để sao chép chính xác tên cột, nhãn chân trang hoặc URL.', 'Select a phrase with a dotted underline (Click-to-Copy) in the instructions to copy the exact column name, footer label, or URL.')}</li>
              <li>{t('Phím tắt:', 'Shortcuts:')} <strong>Alt + ←/→</strong> {t('chuyển câu', 'change task')}, <strong>Alt + M</strong> {t('đánh dấu hoàn thành', 'mark as complete')}, <strong>Alt + R</strong> {t('cắm cờ xem lại', 'mark for review')}.</li>
              <li>{config.allowHints
                  ? t('Chế độ này bật nút ? (Gợi ý Ribbon), ngăn Đáp án chi tiết từng bước và Kiểm tra câu ngay.', 'This mode turns on the ? button (ribbon hints), the step-by-step Solution panel, and Check Task.')
                  : t('Chế độ thi thử ẩn gợi ý khi làm bài; sau khi nộp bài sẽ mở khoá toàn bộ Đáp án chi tiết từng bước trên Phiếu điểm.', 'The mock exam hides hints while you work. After you submit, the score report shows every step-by-step answer.')}</li>
            </ul>
          </div>
        </div>
        <footer className="mos-modal-foot">
          <button type="button" className="mos-btn" onClick={onCancel}>{t('Quay lại', 'Back')}</button>
          <button type="button" className="mos-btn mos-btn-primary" onClick={() => setStarted(true)}>
            <Play size={15} /> {t('Bắt đầu làm bài', 'Start the exam')}
          </button>
        </footer>
      </MosDialog>
    );
  }

  const domainMap = new Map(domains.map((d) => [d.id, d]));
  const currentCheck = currentTask ? liveChecks[currentTask.id] : undefined;
  const isDone = currentTask ? Boolean(completedTasks[currentTask.id]) : false;
  const isReview = currentTask ? Boolean(reviewTasks[currentTask.id]) : false;
  const fontSize = FONT_STEPS[fontIndex];

  const activeProjectTitle = currentProject
    ? (lang === 'en' ? (currentProject.titleEn ?? currentProject.title) : currentProject.title)
    : '';
  const activeProjectScenario = currentProject
    ? (lang === 'en' ? (currentProject.scenarioEn ?? currentProject.scenario) : currentProject.scenario)
    : '';
  const activeTaskTitle = currentTask
    ? (lang === 'en' ? (currentTask.titleEn ?? currentTask.title) : currentTask.title)
    : '';
  const activeTaskInstruction = currentTask
    ? (lang === 'en' ? (currentTask.instructionEn ?? currentTask.instruction) : currentTask.instruction)
    : '';
  const activeDomain = currentTask ? domainMap.get(currentTask.domainId) : undefined;
  const activeDomainLabel = activeDomain ? (lang === 'en' ? activeDomain.nameEn : activeDomain.name) : '';

  const copyTokens = (currentTask?.copyTokens ?? []).filter((token) => config.allowHints
    || (!token.startsWith('=') && (currentTask?.instruction.includes(token) || currentTask?.instructionEn?.includes(token))));
  const renderedInstruction = currentTask
    ? renderInstructionWithCopyTokens(activeTaskInstruction, copyTokens, copiedToken, t('Bấm để sao chép nhanh (Click-to-Copy)', 'Click to copy'), handleCopyToken)
    : { nodes: '', matchedCount: 0 };

  const hasFeedbackOverlay = Boolean((config.allowHints && showHint) || (config.allowLiveCheck && currentCheck));
  const hasCopyBar = copyTokens.length > 0;
  const minConsoleHeight = hasFeedbackOverlay
    ? (config.version === '365' ? 328 : 294)
    : hasCopyBar
      ? (config.version === '365' ? 258 : 238)
      : consoleHeight;
  const effectiveConsoleHeight = Math.max(consoleHeight, minConsoleHeight);
  const projectCounter = versionInfo.projectFormat === 'slash'
    ? `Project ${projectIndex + 1} / ${projects.length}`
    : `Project ${projectIndex + 1} of ${projects.length}`;
  const timerString = remainingSec !== null ? formatHms(remainingSec) : formatHms(elapsedSec);
  const taskSwapKey = `${currentProject?.id ?? 'none'}:${String(activeTab)}`;
  const taskAnimClass = taskSlideDir === 'next' ? 'is-slide-next' : taskSlideDir === 'prev' ? 'is-slide-prev' : '';

  const prevButton = (
    <button
      type="button"
      className="mos-real-btn is-nav"
      disabled={activeTab === 'overview'}
      onClick={() => goPrevTask(true)}
    >
      {config.version === '2016' ? '◀ Previous' : config.version === '365' ? '← Previous Task' : 'Previous Task'}
    </button>
  );

  const nextButton = (
    <button
      type="button"
      className="mos-real-btn is-nav"
      disabled={isLastTaskInProject && isLastProject}
      onClick={() => goNextTask(true)}
    >
      {isLastTaskInProject && !isLastProject
        ? (config.version === '2016' ? 'Next Project ▶' : 'Next Project')
        : (config.version === '2016' ? 'Next ▶' : config.version === '365' ? 'Next Task →' : 'Next Task')}
    </button>
  );

  const completeButton = (
    <button
      type="button"
      className={`mos-real-btn is-complete ${isDone ? 'is-on' : ''}`}
      disabled={!currentTask}
      aria-pressed={isDone}
      onClick={() => {
        if (currentTask) toggleCompleted(currentTask.id);
      }}
    >
      {isDone && <Check size={14} />}
      {config.version === '365' ? 'Mark as Complete' : 'Mark Completed'}
    </button>
  );

  const reviewButton = (
    <button
      type="button"
      className={`mos-real-btn is-review ${isReview ? 'is-on' : ''}`}
      disabled={!currentTask}
      aria-pressed={isReview}
      onClick={() => {
        if (currentTask) toggleReview(currentTask.id);
      }}
    >
      {isReview && <Flag size={13} />}
      {config.version === '2019' ? 'Mark for review' : 'Mark for Review'}
    </button>
  );

  const solutionButton = config.allowHints && currentTask ? (
    <button
      ref={solutionButtonRef}
      type="button"
      className={`mos-real-btn is-solution ${solutionDrawerOpen ? 'is-on' : ''}`}
      aria-pressed={solutionDrawerOpen}
      onClick={() => setSolutionDrawerOpen((v) => !v)}
    >
      <BookOpenCheck size={14} /> {lang === 'en' ? 'Solution' : 'Đáp án'}
    </button>
  ) : null;

  const checkButton = config.allowLiveCheck && currentTask ? (
    <button
      type="button"
      className="mos-real-btn is-check"
      onClick={() => void handleCheckCurrentTask()}
    >
      <ShieldCheck size={14} /> {lang === 'en' ? 'Check Task' : 'Kiểm tra câu'}
    </button>
  ) : null;

  return (
    <div
      ref={runnerRef}
      className="mos-runner"
      data-mos-version={config.version}
      data-mos-app={config.track}
      role="application"
      aria-label={`${t('Phòng thi', 'Exam room')} ${track.title} ${versionInfo.short}`}
    >
      <div className="mos-runner-stage">
        {editorError ? (
          <div className="mos-editor-loading">{t('Không tải được trình soạn thảo cho phòng thi.', 'The exam editor could not be loaded.')}</div>
        ) : !editorReady || !currentProject || !currentMeta || !currentInitialContent ? (
          <div className="mos-editor-loading">{t('Đang khởi tạo', 'Starting')} {track.appName} {t('cho dự án', 'for')} “{activeProjectTitle}”…</div>
        ) : currentProject.kind === 'doc' && DocEditor ? (
          <DocEditor
            key={`${currentProject.id}:${currentResetEpoch}`}
            meta={currentMeta}
            content={currentInitialContent as DocContent}
            onSave={handleEditorSave}
            onRename={() => undefined}
            onBack={() => void handleExit()}
          />
        ) : currentProject.kind === 'sheet' && SheetEditor ? (
          <SheetEditor
            key={`${currentProject.id}:${currentResetEpoch}`}
            meta={currentMeta}
            content={currentInitialContent as SheetContent}
            onSave={handleEditorSave}
            onRename={() => undefined}
            onBack={() => void handleExit()}
          />
        ) : currentProject.kind === 'slide' && SlideEditor ? (
          <SlideEditor
            key={`${currentProject.id}:${currentResetEpoch}`}
            meta={currentMeta}
            content={currentInitialContent as SlideContent}
            onSave={handleEditorSave}
            onRename={() => undefined}
            onBack={() => void handleExit()}
          />
        ) : (
          <div className="mos-editor-loading">{t('Đang tải trình soạn thảo…', 'Loading the editor…')}</div>
        )}

        {config.allowHints && currentSolution && currentTask && (
          <aside
            className={`mos-solution-drawer ${solutionDrawerOpen ? 'is-open' : ''}`}
            aria-label={t('Đáp án chi tiết từng bước', 'Step-by-step solution')}
            inert={!solutionDrawerOpen}
          >
            <div className="mos-solution-drawer-head">
              <div>
                <strong>{t('Đáp án chi tiết', 'Detailed solution')} · Task {(typeof activeTab === 'number' ? activeTab : 0) + 1}</strong>
                <span>{activeTaskTitle}</span>
              </div>
              <button
                type="button"
                className="mos-modal-close"
                aria-label={t('Đóng đáp án chi tiết', 'Close solution')}
                onClick={() => {
                  setSolutionDrawerOpen(false);
                  solutionButtonRef.current?.focus();
                }}
              >
                <X size={16} />
              </button>
            </div>
            <div className="mos-solution-drawer-body">
              <MosSolutionCard solution={currentSolution} lang={lang} onCopy={handleCopyToken} />
            </div>
          </aside>
        )}
      </div>

      <div className="mos-splitter" onPointerDown={startResize} title={t('Kéo để chỉnh chiều cao khung đề thi', 'Drag to resize the question pane')} />

      <section className="mos-console" style={{ height: effectiveConsoleHeight }} aria-label={`${t('Khung câu hỏi', 'Question pane')} ${versionInfo.short}`}>
        <div className="mos-compass-bar">
          <div className="mos-compass-left">
            {config.version === '365' && <span className="mos-compass-ver">MOS 365</span>}
            {config.version === '2016' && <span className="mos-compass-ver">MOS 2016</span>}
            <button
              type="button"
              className="mos-compass-icon-btn"
              aria-label={config.allowHints ? t('Gợi ý thao tác', 'Task hint') : t('Hướng dẫn phòng thi', 'Exam room help')}
              aria-pressed={showHint}
              title={config.allowHints ? t('Bật/tắt gợi ý đường dẫn Ribbon (Alt+H)', 'Show or hide the ribbon hint (Alt+H)') : t('Hướng dẫn phòng thi', 'Exam room help')}
              onClick={() => {
                if (config.allowHints) setShowHint((v) => !v);
                else ui.toast(t('Đang ở chế độ Thi thử: gợi ý được ẩn giống phòng thi Certiport.', 'Mock exam mode: hints are hidden, as in a Certiport exam.'));
              }}
            >
              <HelpCircle size={15} />
            </button>
            <button
              type="button"
              className="mos-compass-icon-btn"
              aria-label={t('Đổi cỡ chữ câu hỏi', 'Change question text size')}
              title={t('Thay đổi cỡ chữ đề bài (AA)', 'Change question text size (AA)')}
              onClick={() => setFontIndex((i) => (i + 1) % FONT_STEPS.length)}
            >
              AA
            </button>
            <button
              type="button"
              className="mos-compass-icon-btn"
              aria-label={t('Mở danh sách dự án', 'Open project list')}
              title={t('Mở bảng Summary chuyển nhanh dự án', 'Open Summary to switch projects')}
              onClick={() => setSummaryOpen(true)}
            >
              <PanelBottom size={15} />
            </button>
            <span className="mos-compass-proj">{projectCounter}</span>
            <span className="mos-compass-code">{examCode}</span>
            <button
              type="button"
              className="mos-compass-lang"
              title={t('Chuyển ngôn ngữ đề bài Tiếng Việt / English', 'Switch exam language: Vietnamese / English')}
              onClick={() => setLang((prev) => (prev === 'vi' ? 'en' : 'vi'))}
            >
              {lang === 'vi' ? 'VI' : 'EN'}
            </button>
          </div>

          <div className="mos-compass-center">
            <span className={`mos-compass-timer ${timerUrgent ? 'is-urgent' : timerWarn ? 'is-warn' : ''}`} aria-live="off">
              {config.version === '2016' ? `${remainingSec !== null ? 'Time Remaining: ' : 'Elapsed: '}${timerString}` : timerString}
            </span>
            {config.version === '365' && (
              <span className="mos-compass-progress-pill">
                {completedSessionCount}/{totalSessionTasks} Tasks
              </span>
            )}
          </div>

          <div className="mos-compass-right">
            <button type="button" className="mos-compass-link" onClick={() => setSummaryOpen(true)}>
              {config.version === '365' ? 'Go To Summary' : 'Summary'}
            </button>
            <button type="button" className="mos-compass-link" onClick={() => void handleRestartProject()}>
              Restart Project
            </button>
            <button
              type="button"
              className="mos-compass-link"
              title={t('Tạm dừng và lưu bản nháp để làm tiếp sau', 'Pause and save to resume later')}
              onClick={() => void handlePauseAndSaveDraft()}
            >
              <Pause size={13} /> {config.version === '365' ? 'Pause' : t('Tạm dừng', 'Pause')}
            </button>
            <button type="button" className="mos-compass-link" onClick={() => void handleSaveProject()}>
              {config.version === '2019' ? 'Save Project' : 'Save'}
            </button>
            <button type="button" className="mos-compass-link is-grade" disabled={submitting} onClick={() => void handleGradeProject()}>
              {isLastProject ? 'Finish Exam' : versionInfo.submitLabel}
            </button>
            <button type="button" className="mos-compass-icon-btn" aria-label={t('Thoát phòng thi', 'Leave exam')} title={t('Thoát phòng thi', 'Leave exam')} onClick={() => void handleExit()}>
              <X size={15} />
            </button>
          </div>
        </div>

        {currentProject && (
          <>
            <div className="mos-task-tabs-bar" role="tablist" onKeyDown={moveTabFocus} aria-label={t('Thẻ nhiệm vụ trong dự án', 'Project tasks')}>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'overview'}
                tabIndex={activeTab === 'overview' ? 0 : -1}
                className={`mos-task-tab ${activeTab === 'overview' ? 'is-active' : ''}`}
                onClick={() => selectTabWithDir('overview', true)}
              >
                Overview
              </button>
              {currentTasks.map((task, idx) => {
                const check = liveChecks[task.id];
                const done = completedTasks[task.id];
                const flagged = reviewTasks[task.id];
                const tabCls = [
                  'mos-task-tab',
                  activeTab === idx ? 'is-active' : '',
                  done || check?.passed ? 'is-marked-done' : flagged ? 'is-marked-review' : '',
                ].filter(Boolean).join(' ');
                return (
                  <button
                    key={task.id}
                    type="button"
                    role="tab"
                    aria-selected={activeTab === idx}
                    tabIndex={activeTab === idx ? 0 : -1}
                    className={tabCls}
                    onClick={() => selectTabWithDir(idx, true)}
                  >
                    {(check?.passed || done) && <Check size={13} className="mos-tab-status-done" />}
                    {!done && check && !check.passed && !check.manual && <XCircle size={13} className="mos-tab-status-fail" />}
                    {!done && (!check || check.manual) && flagged && <Flag size={12} className="mos-tab-status-review" />}
                    <span>Task {idx + 1}</span>
                  </button>
                );
              })}
            </div>

            <div className="mos-task-body" style={{ fontSize }}>
              <div key={taskSwapKey} className={`mos-task-inner ${taskAnimClass}`}>
                {activeTab === 'overview' || !currentTask ? (
                  <>
                    <div className="mos-task-meta-line">
                      <strong>Project {projectIndex + 1}: {activeProjectTitle}</strong>
                      <span className="mos-task-domain">{currentProject.fileName}</span>
                      <span>{currentTasks.length} Tasks</span>
                    </div>
                    <p className="mos-task-instruction">{activeProjectScenario}</p>
                  </>
                ) : (
                  <>
                    <div className="mos-task-meta-line">
                      <strong>Task {(typeof activeTab === 'number' ? activeTab : 0) + 1} · {activeTaskTitle}</strong>
                      {activeDomain && (
                        <span className="mos-task-domain">
                          {activeDomain.code} · {activeDomainLabel}
                        </span>
                      )}
                    </div>
                    <p className="mos-task-instruction">{renderedInstruction.nodes}</p>

                    {copyTokens.length > 0 && (
                      <div className="mos-copy-bar">
                        <span className="mos-copy-bar-label">{lang === 'en' ? 'Click to copy:' : 'Sao chép nhanh:'}</span>
                        {copyTokens.map((token) => (
                          <button
                            key={token}
                            type="button"
                            className={`mos-copy-chip ${copiedToken === token ? 'is-copied' : ''}`}
                            onClick={() => handleCopyToken(token)}
                          >
                            {copiedToken === token ? <Check size={11} /> : <Copy size={11} />} {token}
                          </button>
                        ))}
                      </div>
                    )}

                    {config.allowHints && showHint && (
                      <div className="mos-hint-box">
                        <span className="mos-hint-path">{lang === 'en' ? taskRibbonPathEn(currentTask, currentProject.track) : currentTask.ribbonPath}</span>
                        <div>{lang === 'en' ? taskHintEn(currentTask, currentProject.track) : currentTask.hint}</div>
                      </div>
                    )}

                    {config.allowLiveCheck && currentCheck && (
                      <div className={`mos-live-feedback ${currentCheck.manual ? 'is-manual' : currentCheck.passed ? 'is-pass' : 'is-fail'}`} role="status">
                        {currentCheck.manual ? <HelpCircle size={16} /> : currentCheck.passed ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
                        <span>{lang === 'en' ? gradeDetailEn(currentCheck, currentTask) : currentCheck.detail}</span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            <div className="mos-console-foot">
              {config.version === '2019' ? (
                <>
                  {prevButton}
                  {completeButton}
                  {reviewButton}
                  {nextButton}
                  {solutionButton}
                  {checkButton}
                </>
              ) : (
                <>
                  <div className="mos-foot-group">
                    {prevButton}
                    {nextButton}
                  </div>
                  <div className="mos-foot-group">
                    {completeButton}
                    {reviewButton}
                    {solutionButton}
                    {checkButton}
                  </div>
                </>
              )}
            </div>
          </>
        )}
      </section>

      {summaryOpen && (
        <MosDialog
          label={t('Summary — Tổng quan bài thi', 'Exam summary')}
          title={`Summary · ${track.title} (${examCode} · ${versionInfo.short})`}
          closeLabel={t('Đóng Summary', 'Close Summary')}
          className="mos-modal-lg"
          onClose={() => setSummaryOpen(false)}
        >
          <div className="mos-modal-body">
            {projects.map((proj, pIdx) => {
              const tasks = tasksForProjectInSession(proj, config.focusTaskIds);
              const doneCount = tasks.filter((t) => completedTasks[t.id] || liveChecks[t.id]?.passed).length;
              return (
                <div key={proj.id} className="mos-summary-proj">
                  <div className="mos-summary-proj-head">
                    <span>Project {pIdx + 1}: {lang === 'en' ? (proj.titleEn ?? proj.title) : proj.title} ({proj.fileName})</span>
                    <span>{doneCount}/{tasks.length} Completed</span>
                  </div>
                  <div className="mos-summary-tasks">
                    {tasks.map((task, tIdx) => {
                      const done = completedTasks[task.id] || liveChecks[task.id]?.passed;
                      const flagged = reviewTasks[task.id];
                      return (
                        <button
                          key={task.id}
                          type="button"
                          className="mos-summary-task"
                          onClick={() => {
                            setSummaryOpen(false);
                            void switchProject(pIdx, tIdx);
                          }}
                        >
                          {done
                            ? <CheckCircle2 size={15} className="mos-tab-status-done" style={{ flex: 'none' }} />
                            : flagged
                              ? <Flag size={14} className="mos-tab-status-review" style={{ flex: 'none' }} />
                              : <Circle size={14} color="#94a3b8" style={{ flex: 'none' }} />}
                          <span>Task {tIdx + 1}: {lang === 'en' ? (task.titleEn ?? task.title) : task.title}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          <footer className="mos-modal-foot">
            <button type="button" className="mos-btn" onClick={() => setSummaryOpen(false)}>{t('Quay lại bài thi', 'Back to exam')}</button>
            <button type="button" className="mos-btn mos-btn-primary" disabled={submitting} onClick={() => { setSummaryOpen(false); void submitExam(false); }}>
              <Send size={14} /> {t('Finish Exam & Chấm điểm', 'Finish Exam & Grade')}
            </button>
          </footer>
        </MosDialog>
      )}
    </div>
  );
}
