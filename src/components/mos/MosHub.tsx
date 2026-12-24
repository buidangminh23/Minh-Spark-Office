import { readContentManifest } from '../../lib/contentFeed';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Award,
  BookOpen,
  BookOpenCheck,
  Clock,
  FolderOpen,
  GraduationCap,
  HelpCircle,
  Languages,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Target,
  Timer,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import { drillsForTrack } from '../../lib/mos/drills';
import { copyText } from '../../lib/shellActions';
import { getLanguage } from '../../lib/i18n/language';
import { moveTabFocus } from '../../lib/tabList';
import { importErrorMessage } from '../../lib/importErrors';
import { DIFFICULTY_EN } from '../../lib/mos/englishContent';
import { addImportedPacks, keepImportedProjects, readImportedPacks, readImportedProjects, removeImportedPack } from '../../lib/mos/importedDraft';
import { importedSourcesFor } from '../../lib/mos/importedProjects';
import { importMosExamPacks, MosImportError, type ImportedExamGroup, type ImportedMosPack } from '../../lib/mos/examPackImport';
import {
  activateMosCatalog,
  buildPresetSession,
  bundledMosBank,
  currentMosCatalog,
  prepareMosCatalog,
  domainsForTrack,
  examCodeFor,
  examSetsForSelection,
  MOS_LEVELS,
  MOS_PASSING_SCORE,
  MOS_TRACKS,
  MOS_VERSIONS,
  projectById,
  projectsForVersion,
  sessionInLanguage,
  sessionLabel,
  trackMeta,
  versionMeta,
} from '../../lib/mos/grader';
import {
  persistMosDraft,
  examSetReadiness,
  listMosDrafts,
  loadMosProgress,
  newMosSessionId,
  recordMosAttempt,
  recordMosDrill,
  sameMosExam,
  saveMosProgress,
  versionTrackReadiness,
} from '../../lib/mos/progress';
import { solutionForTask } from '../../lib/mos/solutions';
import type {
  MosAttemptRecord,
  MosDrillMode,
  MosDrillSummary,
  MosExamNumber,
  MosLang,
  MosLevel,
  MosMode,
  MosProgress,
  MosProject,
  MosSavedDraft,
  MosSessionConfig,
  MosTrackId,
  MosVersion,
} from '../../lib/mos/types';
import { newFileId } from '../../lib/fileIds';
import { useWorkspace, type FileContent, type FileMeta } from '../../lib/storage';
import { useAccount } from '../Authentication';
import { SuiteLogo } from '../SuiteLogo';
import { useUi } from '../ui';
import { MosDialog } from './MosDialog';
import { MosDrillModal } from './MosDrillModal';
import { MosExamRunner } from './MosExamRunner';
import { MosScoreReport } from './MosScoreReport';
import { MosSolutionCard } from './MosSolutionCard';
import './mos.css';

const HERO_RING_R = 34;
const HERO_RING_C = 2 * Math.PI * HERO_RING_R;

type LoadedLibrary = {
  bank: ReturnType<typeof prepareMosCatalog>;
  draftProjects: MosProject[];
  packs: ImportedMosPack[];
};

type ActiveSession = { id: string; config: MosSessionConfig; draft: MosSavedDraft | null };

export function MosHub() {
  const { user } = useAccount();
  const uid = user?.uid ?? null;
  const [readyFor, setReadyFor] = useState<string | null | undefined>(undefined);
  const [library, setLibrary] = useState<LoadedLibrary>({ bank: bundledMosBank, draftProjects: [], packs: [] });
  useEffect(() => {
    let mounted = true;
    async function load() {
      const sessionIds = listMosDrafts(uid).flatMap((draft) => draft.sessionId ?? []);
      const [published, draftProjects, packs] = await Promise.all([
        readContentManifest('mos-v1', prepareMosCatalog),
        readImportedProjects(uid, sessionIds),
        readImportedPacks(uid),
      ]);
      if (!mounted) return;
      const bank = published ?? bundledMosBank;
      activateMosCatalog(bank);
      setLibrary({ bank, draftProjects, packs });
      setReadyFor(uid);
    }
    void load();
    return () => { mounted = false; };
  }, [uid]);
  return readyFor === uid ? <MosLibrary key={uid ?? ''} library={library} /> : <p role="status">{getLanguage() === 'en' ? 'Opening the MOS exam library…' : 'Đang mở thư viện đề MOS…'}</p>;
}

function MosLibrary({ library }: { library: LoadedLibrary }) {
  const { user } = useAccount();
  const storage = useWorkspace();
  const ui = useUi();
  const uid = user?.uid ?? null;

  const [track, setTrack] = useState<MosTrackId>('word');
  const [version, setVersion] = useState<MosVersion>('365');
  const [level, setLevel] = useState<MosLevel>('associate');
  const [examNumber, setExamNumber] = useState<MosExamNumber>(1);
  const [lang, setLang] = useState<MosLang>(getLanguage);
  const t = (vi: string, en: string) => (lang === 'en' ? en : vi);

  const [progressStore, setProgressStore] = useState<{ uid: string | null; data: MosProgress }>(() => ({
    uid,
    data: loadMosProgress(uid),
  }));
  const progress = progressStore.uid === uid ? progressStore.data : loadMosProgress(uid);
  const updateProgress = (next: MosProgress) => {
    setProgressStore({ uid, data: next });
    saveMosProgress(uid, next);
  };

  const [savedDrafts, setSavedDrafts] = useState(() => listMosDrafts(uid));
  const keptSessions = useRef(new Set<string>());
  const storeDraft = async (draft: MosSavedDraft) => {
    if (!persistMosDraft(uid, { ...draft, catalog: currentMosCatalog() })) return false;
    const sessionId = draft.sessionId;
    if (!sessionId || keptSessions.current.has(sessionId)) return true;
    const sources = importedSourcesFor(draft.config.projectIds, allCustomProjects);
    const kept = sources.length === 0 || await keepImportedProjects(uid, sources, sessionId);
    if (kept) keptSessions.current.add(sessionId);
    return kept;
  };
  const dropDraft = (sessionId: string) => {
    persistMosDraft(uid, null, sessionId);
    keptSessions.current.delete(sessionId);
    setSavedDrafts(listMosDrafts(uid));
    void keepImportedProjects(uid, [], sessionId);
  };

  const [importedPacks, setImportedPacks] = useState<ImportedMosPack[]>(library.packs);
  const [detachedProjects, setDetachedProjects] = useState<MosProject[]>(library.draftProjects);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [importingPack, setImportingPack] = useState(false);
  const [solutionModalProject, setSolutionModalProject] = useState<MosProject | null>(null);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [report, setReport] = useState<MosAttemptRecord | null>(null);
  const [drillModal, setDrillModal] = useState<MosDrillMode | null>(null);
  const [domainPickerOpen, setDomainPickerOpen] = useState(false);
  const [selectedDomains, setSelectedDomains] = useState<string[]>([]);
  const [customOpen, setCustomOpen] = useState(false);

  const [customMode, setCustomMode] = useState<MosMode>('exam');
  const [customProjects, setCustomProjects] = useState<string[]>([]);
  const [customMinutes, setCustomMinutes] = useState<number>(50);
  const [customHints, setCustomHints] = useState(false);
  const [customLiveCheck, setCustomLiveCheck] = useState(false);
  const [customPassScore, setCustomPassScore] = useState<number>(MOS_PASSING_SCORE);

  const allCustomProjects = useMemo(() => [...importedPacks.flatMap((pack) => pack.projects), ...detachedProjects], [importedPacks, detachedProjects]);
  const currentTrack = trackMeta(track);
  const currentVersion = versionMeta(version);
  const examCode = examCodeFor(track, version, level);
  const examSets = useMemo(() => examSetsForSelection(track, version, level), [track, version, level]);
  const activeExamSet = useMemo(
    () => examSets.find((item) => item.examNumber === examNumber) ?? examSets[0],
    [examSets, examNumber],
  );
  const visibleProjects = activeExamSet.projects;
  const allTrackProjects = useMemo(() => projectsForVersion(track, version), [track, version]);
  const domains = useMemo(() => domainsForTrack(track), [track]);
  const versionReadiness = useMemo(
    () => versionTrackReadiness(progress, track, version, level),
    [progress, track, version, level],
  );
  const readiness = useMemo(
    () => examSetReadiness(progress, track, version, level, examNumber),
    [progress, track, version, level, examNumber],
  );
  const trackAttempts = useMemo(
    () => progress.attempts.filter((item) => item.track === track).slice(0, 6),
    [progress.attempts, track],
  );
  const passedTaskSet = useMemo(() => new Set(progress.passedTaskIds), [progress.passedTaskIds]);
  const drillInfo = progress.drillStats[track];
  const drillCount = useMemo(() => drillsForTrack(track, level, version).length, [track, level, version]);

  const explainMissingProjects = () => {
    ui.toast(t(
      'Đề này không còn trên máy. Hãy nhập lại bộ đề rồi thử lại.',
      'This exam is no longer on this device. Import the exam pack again, then retry.',
    ), true);
  };

  const canOpen = (config: MosSessionConfig) => config.projectIds.length > 0
    && config.projectIds.every((id) => Boolean(projectById(id, allCustomProjects)));

  const launchSession = async (config: MosSessionConfig) => {
    activateMosCatalog(library.bank);
    if (!canOpen(config)) {
      explainMissingProjects();
      return;
    }
    const paused = listMosDrafts(uid).find((draft) => sameMosExam(draft.config, config));
    if (paused) {
      const answer = await ui.ask({
        title: t('Đề này đang có bài tạm dừng', 'This exam is already paused'),
        message: t(
          `Bài tạm dừng lúc ${savedTime(paused)} sẽ bị thay bằng bài làm mới. Muốn giữ bài cũ thì đóng hộp này và bấm Tiếp tục làm bài.`,
          `The exam paused at ${savedTime(paused)} will be replaced by the new one. To keep it, close this dialog and select Resume exam.`,
        ),
        confirmText: t('Bắt đầu lại', 'Start over'),
        cancelText: t('Giữ bài cũ', 'Keep the paused exam'),
        danger: true,
      });
      if (!answer) return;
    }
    setActiveSession({ id: paused?.sessionId ?? newMosSessionId(), config, draft: null });
  };

  const resumeDraft = (draft: MosSavedDraft) => {
    let bank = library.bank;
    if (draft.catalog) {
      try { bank = prepareMosCatalog(draft.catalog); } catch { bank = library.bank; }
    }
    activateMosCatalog(bank);
    if (!canOpen(draft.config)) {
      activateMosCatalog(library.bank);
      explainMissingProjects();
      return;
    }
    setActiveSession({ id: draft.sessionId ?? newMosSessionId(), config: draft.config, draft });
  };

  const confirmDropDraft = async (draft: MosSavedDraft) => {
    const answer = await ui.ask({
      title: t('Xoá bài tạm dừng', 'Delete paused exam'),
      message: t(`Bài làm “${sessionLabel(draft.config, draft.config.lang, lang)}” sẽ bị xoá và không khôi phục được.`, `Your work in “${sessionLabel(draft.config, draft.config.lang, lang)}” will be deleted and cannot be recovered.`),
      confirmText: t('Xoá', 'Delete'),
      cancelText: t('Huỷ', 'Cancel'),
      danger: true,
    });
    if (answer && draft.sessionId) dropDraft(draft.sessionId);
  };

  const savedTime = (draft: MosSavedDraft) => new Date(draft.savedAt).toLocaleString(t('vi-VN', 'en-GB'));

  const handleExamComplete = (attempt: MosAttemptRecord) => {
    updateProgress(recordMosAttempt(progress, attempt));
    if (attempt.config) setLang(attempt.config.lang);
    setActiveSession(null);
    setReport(attempt);
  };

  const closeReport = () => {
    activateMosCatalog(library.bank);
    setReport(null);
  };

  const reportSessionConfig = (attempt: MosAttemptRecord): MosSessionConfig => {
    if (attempt.config) return sessionInLanguage(attempt.config, lang);
    const training = attempt.mode === 'training';
    const focused = attempt.format === 'weak-review' || attempt.format === 'domain-focus';
    return {
      track: attempt.track,
      version: attempt.version,
      level: attempt.level,
      examNumber: attempt.examNumber,
      format: attempt.format,
      mode: attempt.mode,
      lang,
      projectIds: attempt.projectIds,
      timeLimitSec: training ? null : (attempt.format === 'speed-sprint' ? 15 : 50) * 60,
      allowHints: training,
      allowLiveCheck: training,
      passingScore: attempt.passingScore,
      ...(focused ? { focusTaskIds: attempt.projects.flatMap((project) => project.tasks.map((task) => task.taskId)) } : {}),
      label: sessionLabel({ ...attempt, label: attempt.formatLabel }, 'vi', lang),
    };
  };

  const handleDrillComplete = (summary: MosDrillSummary) => {
    updateProgress(recordMosDrill(progress, summary));
    ui.toast(t(`Đã lưu kết quả trắc nghiệm: ${summary.correct}/${summary.total} câu đúng`, `Quiz result saved: ${summary.correct}/${summary.total} correct`));
  };

  const openDomainPicker = () => {
    setSelectedDomains([domains[0]?.id].filter(Boolean));
    setDomainPickerOpen(true);
  };

  const openCustomBuilder = () => {
    setCustomMode('exam');
    setCustomProjects(visibleProjects.map((p) => p.id));
    setCustomMinutes(50);
    setCustomHints(false);
    setCustomLiveCheck(false);
    setCustomPassScore(MOS_PASSING_SCORE);
    setCustomOpen(true);
  };

  const startCustomSession = () => {
    if (customProjects.length === 0) {
      ui.toast(t('Hãy chọn ít nhất một dự án để bắt đầu.', 'Select at least one project to start.'), true);
      return;
    }
    setCustomOpen(false);
    void launchSession({
      track,
      version,
      level,
      format: 'custom',
      mode: customMode,
      lang,
      projectIds: customProjects,
      timeLimitSec: customMinutes > 0 ? customMinutes * 60 : null,
      allowHints: customHints,
      allowLiveCheck: customLiveCheck,
      passingScore: customPassScore,
      label: t(
        `Đề tuỳ chỉnh · ${customProjects.length} dự án${customMinutes > 0 ? ` (${customMinutes}p)` : ''}`,
        `Custom exam · ${customProjects.length} projects${customMinutes > 0 ? ` (${customMinutes} min)` : ''}`,
      ),
    });
  };

  const handleImportFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setImportingPack(true);
    try {
      const packs = await importMosExamPacks(Array.from(fileList), { version, level, lang });
      const [first] = packs;
      setImportedPacks((prev) => [...packs, ...prev]);
      setTrack(first.track);
      setVersion(first.version);
      setLevel(first.level);
      setImportModalOpen(false);
      const kept = await addImportedPacks(uid, packs);
      const projectCount = packs.reduce((sum, pack) => sum + pack.projects.length, 0);
      const skipped = first.warnings.length;
      ui.toast([
        t(`Đã nhập bộ đề “${first.name}”: ${projectCount} dự án.`, `Imported “${first.name}”: ${projectCount} projects.`),
        skipped > 0 ? t(`Có ${skipped} tệp cần xem lại, danh sách nằm trong thẻ bộ đề.`, `${skipped} files need attention. The list is on the exam pack card.`) : '',
        kept ? '' : t('Chưa lưu được bộ đề vào máy, tải lại trang sẽ mất.', 'The pack could not be saved on this device and will be lost after a reload.'),
      ].filter(Boolean).join(' '), skipped > 0 || !kept);
    } catch (error) {
      ui.toast(error instanceof MosImportError ? error.message : t(importErrorMessage(error), 'The files could not be opened. They may be damaged or in an unsupported format.'), true);
    } finally {
      setImportingPack(false);
      if (zipInputRef.current) zipInputRef.current.value = '';
      if (folderInputRef.current) folderInputRef.current.value = '';
    }
  };

  const detachPack = async (pack: ImportedMosPack) => {
    const answer = await ui.ask({
      title: t('Gỡ bộ đề đã nhập', 'Remove imported pack'),
      message: t(`Gỡ “${pack.name}” (${trackMeta(pack.track).title}) khỏi máy này? Phiếu điểm cũ vẫn được giữ.`, `Remove “${pack.name}” (${trackMeta(pack.track).title}) from this device? Past score reports are kept.`),
      confirmText: t('Gỡ bộ đề', 'Remove'),
      cancelText: t('Huỷ', 'Cancel'),
      danger: true,
    });
    if (!answer) return;
    if (!(await removeImportedPack(uid, pack.id))) {
      ui.toast(t('Chưa gỡ được bộ đề. Hãy thử lại.', 'The pack could not be removed. Try again.'), true);
      return;
    }
    setDetachedProjects((prev) => [...prev, ...pack.projects]);
    setImportedPacks((prev) => prev.filter((item) => item.id !== pack.id));
  };

  const launchImportedGroup = (pack: ImportedMosPack, group: ImportedExamGroup, mode: MosMode) => {
    void launchSession({
      track: pack.track,
      version: pack.version,
      level: pack.level,
      format: mode === 'exam' ? 'certiport-exam' : 'guided-training',
      mode,
      lang,
      projectIds: group.projects.map((p) => p.id),
      timeLimitSec: mode === 'exam' ? 50 * 60 : null,
      allowHints: mode === 'training',
      allowLiveCheck: mode === 'training',
      passingScore: MOS_PASSING_SCORE,
      label: `${pack.name} · ${group.label}`,
    });
  };

  const totalVisibleTasks = visibleProjects.reduce((sum, p) => sum + p.tasks.length, 0);
  const weakCount = readiness.weakTaskIds.length;
  const heroDashOffset = HERO_RING_C * (1 - versionReadiness.percent / 100);

  const handleSaveCopyToWorkspace = (name: string, content: FileContent) => {
    const now = Date.now();
    const meta: FileMeta = {
      id: newFileId(`${content.kind}-mos`),
      name,
      kind: content.kind,
      createdAt: now,
      updatedAt: now,
      openedAt: now,
      starred: false,
      deletedAt: null,
      size: JSON.stringify(content).length,
      preview: t('Bài thực hành ôn thi MOS', 'MOS practice file'),
    };
    void storage.saveFile(meta, structuredClone(content)).then(
      () => ui.toast(t(`Đã lưu bản sao “${name}” vào kho tài liệu Office 23`, `A copy of “${name}” was saved to your Office 23 files`)),
      () => ui.toast(t('Chưa lưu được bản sao bài làm.', 'The copy could not be saved.'), true),
    );
  };

  return (
    <div
      className="mos-page"
      style={{
        ['--mos-accent' as string]: currentTrack.accent,
        ['--mos-office' as string]: currentTrack.officeColor,
      }}
    >
      <section className="mos-hero" aria-label={t('Trung tâm luyện thi chứng chỉ MOS', 'MOS certification practice')}>
        <div className="mos-hero-glow" aria-hidden="true" />
        <div className="mos-hero-main">
          <div className="mos-hero-title-row">
            <SuiteLogo kind={currentTrack.editorKind} size={50} />
            <div>
              <div className="mos-hero-heading">
                <h1>{t('Ôn thi MOS', 'MOS Practice')} · {currentTrack.title}</h1>
                <span className="mos-hero-code">{examCode}</span>
              </div>
              <p>
                {currentVersion.label} · {level === 'expert' ? t('Expert chuyên sâu', 'Expert') : t('Associate chuẩn', 'Associate')} · {t(`${examSets.length} bộ đề riêng (${versionReadiness.totalTasks} nhiệm vụ có đáp án từng bước)`, `${examSets.length} separate exams (${versionReadiness.totalTasks} tasks with step-by-step answers)`)}
              </p>
            </div>
          </div>

          <div className="mos-hero-controls">
            <div className="mos-seg is-glass" role="tablist" onKeyDown={moveTabFocus} aria-label={t('Phiên bản kỳ thi MOS', 'MOS exam version')}>
              {MOS_VERSIONS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={version === item.id}
                  tabIndex={version === item.id ? 0 : -1}
                  className={version === item.id ? 'is-active' : ''}
                  onClick={() => setVersion(item.id)}
                >
                  {item.short}
                </button>
              ))}
            </div>

            <div className="mos-seg is-glass" role="tablist" onKeyDown={moveTabFocus} aria-label={t('Cấp độ kỳ thi MOS', 'MOS exam level')}>
              {MOS_LEVELS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={level === item.id}
                  tabIndex={level === item.id ? 0 : -1}
                  className={level === item.id ? 'is-active' : ''}
                  onClick={() => setLevel(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>

            <div className="mos-seg is-glass" role="tablist" onKeyDown={moveTabFocus} aria-label={t('Ngôn ngữ đề thi', 'Exam language')}>
              <button type="button" role="tab" aria-selected={lang === 'vi'} tabIndex={lang === 'vi' ? 0 : -1} className={lang === 'vi' ? 'is-active' : ''} onClick={() => setLang('vi')}>
                <Languages size={13} /> VI
              </button>
              <button type="button" role="tab" aria-selected={lang === 'en'} tabIndex={lang === 'en' ? 0 : -1} className={lang === 'en' ? 'is-active' : ''} onClick={() => setLang('en')}>
                EN
              </button>
            </div>

            <button type="button" className="mos-hero-ghost-btn" onClick={() => setImportModalOpen(true)}>
              <Upload size={14} /> {t('Nhập bộ đề từ máy', 'Import exam pack')}
            </button>
          </div>

          <div className="mos-hero-ctas">
            <button
              type="button"
              className="mos-hero-cta-primary"
              onClick={() => void launchSession(buildPresetSession('certiport-exam', { track, version, level, examNumber, lang }))}
            >
              <Award size={16} />
              <span>{t(`Vào phòng thi ${currentVersion.short} · Đề ${examNumber} (${visibleProjects.length} dự án · 50p)`, `Start ${currentVersion.short} · Exam ${examNumber} (${visibleProjects.length} projects · 50 min)`)}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </button>
            <button
              type="button"
              className="mos-hero-cta-secondary"
              onClick={() => void launchSession(buildPresetSession('guided-training', { track, version, level, examNumber, lang }))}
            >
              <BookOpenCheck size={16} />
              <span>{t(`Luyện Đề ${examNumber} + Đáp án từng bước`, `Practice Exam ${examNumber} + step-by-step answers`)}</span>
            </button>
          </div>
        </div>

        <div className="mos-hero-side">
          <div className="mos-hero-readiness">
            <div className="mos-hero-ring" aria-label={`${t('Tiến độ', 'Progress')} ${versionReadiness.percent}%`}>
              <svg viewBox="0 0 84 84" width="76" height="76">
                <circle className="mos-hero-ring-track" cx="42" cy="42" r={HERO_RING_R} />
                <circle
                  className="mos-hero-ring-fill"
                  cx="42"
                  cy="42"
                  r={HERO_RING_R}
                  strokeDasharray={HERO_RING_C}
                  strokeDashoffset={heroDashOffset}
                />
              </svg>
              <strong>{versionReadiness.percent}%</strong>
            </div>
            <div className="mos-hero-metrics">
              <div>
                <span>{t('Điểm cao nhất', 'Best score')} ({currentVersion.short})</span>
                <strong>{versionReadiness.bestMock !== null ? `${versionReadiness.bestMock} / 1000` : t('Chưa thi', 'Not taken')}</strong>
              </div>
              <div>
                <span>{t(`Tổng ${examSets.length} đề`, `All ${examSets.length} exams`)} ({currentVersion.short})</span>
                <strong>{versionReadiness.passedTasks}/{versionReadiness.totalTasks} {t('câu', 'tasks')}</strong>
              </div>
              <div>
                <span>{t('Trắc nghiệm', 'Quiz')}</span>
                <strong>{drillInfo ? `${Math.round((drillInfo.correct / Math.max(1, drillInfo.total)) * 100)}%` : `${drillCount} ${t('câu', 'questions')}`}</strong>
              </div>
            </div>
          </div>

          <div className="mos-mini-preview" data-preview-version={version} aria-label={`${t('Xem trước giao diện', 'Layout preview')} ${currentVersion.short}`}>
            <div className="mos-mini-titlebar">
              <span className="mos-mini-dot" />
              <span className="mos-mini-file">{visibleProjects[0]?.fileName ?? 'Exam.docx'}</span>
              <span className="mos-mini-ver-tag">{currentVersion.short}</span>
            </div>
            <div className="mos-mini-ribbon">
              <span className="mos-mini-ribbon-card" />
            </div>
            <div className="mos-mini-stage">
              <span className="mos-mini-doc-sheet" />
            </div>
            <div className="mos-mini-console">
              <div className="mos-mini-console-bar">
                <span>{currentVersion.projectFormat === 'slash' ? `Project 1 / ${visibleProjects.length}` : `Project 1 of ${visibleProjects.length}`}</span>
                <span>00:50:00</span>
              </div>
              <div className="mos-mini-console-tabs">
                <i className="is-on" /><i /><i /><i />
              </div>
            </div>
          </div>
        </div>
      </section>

      {savedDrafts.map((draft) => (
        <div key={draft.sessionId} className="mos-draft-banner" role="region" aria-label={t('Bài thi đang tạm dừng', 'Paused exam')}>
          <div className="mos-draft-info">
            <Clock size={20} style={{ flex: 'none' }} />
            <div>
              <strong>{t('Đang có bài thi tạm dừng:', 'Paused exam:')} {sessionLabel(draft.config, draft.config.lang, lang)}</strong>
              <small>
                {trackMeta(draft.config.track).title} {draft.config.version} · {t('Đang ở', 'At')} Project {draft.projectIndex + 1}/{draft.config.projectIds.length} · {t('Lưu lúc', 'Saved')} {savedTime(draft)}
              </small>
            </div>
          </div>
          <div className="mos-draft-actions">
            <button type="button" className="mos-btn" onClick={() => void confirmDropDraft(draft)}>
              {t('Xoá bản nháp', 'Delete')}
            </button>
            <button type="button" className="mos-btn mos-btn-primary" onClick={() => resumeDraft(draft)}>
              <Play size={14} /> {t('Tiếp tục làm bài', 'Resume exam')}
            </button>
          </div>
        </div>
      ))}

      <div className="mos-tracks" role="tablist" onKeyDown={moveTabFocus} aria-label={t('Chọn môn chứng chỉ MOS', 'Choose a MOS subject')}>
        {MOS_TRACKS.map((item) => {
          const stat = versionTrackReadiness(progress, item.id, version, level);
          const code = examCodeFor(item.id, version, level);
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={track === item.id}
              tabIndex={track === item.id ? 0 : -1}
              className={`mos-track-btn ${track === item.id ? 'is-active' : ''}`}
              style={{ ['--mos-accent' as string]: item.accent }}
              onClick={() => setTrack(item.id)}
            >
              <SuiteLogo kind={item.editorKind} size={46} />
              <div className="mos-track-info">
                <div className="mos-track-top">
                  <strong>{item.title}</strong>
                  <span className="mos-code-pill">{code}</span>
                </div>
                <small>{t(item.subtitle, item.subtitleEn)} · {examSets.length} {t('đề', 'exams')} {currentVersion.short}</small>
                <div className="mos-track-progress">
                  <div className="mos-mini-bar"><i style={{ width: `${stat.percent}%` }} /></div>
                  <span>{stat.passedTasks}/{stat.totalTasks} {t('câu', 'tasks')}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      <section className="mos-exam-bank-panel" aria-label={t('Chọn bộ đề thi hoàn chỉnh theo phiên bản', 'Choose a complete exam')}>
        <div className="mos-panel-head">
          <div className="mos-exam-bank-title">
            <h2>{t('Chọn bộ đề hoàn chỉnh', 'Choose a complete exam')} · {currentVersion.short} ({examCode})</h2>
            <p>
              {t(
                `Tách biệt hoàn toàn bộ đề giữa MOS 2016, MOS 2019 và MOS 365 · Mỗi đề gồm ${visibleProjects.length} dự án (${totalVisibleTasks} nhiệm vụ) chuẩn 50 phút`,
                `MOS 2016, MOS 2019, and MOS 365 each have their own exams · Each exam has ${visibleProjects.length} projects (${totalVisibleTasks} tasks) in 50 minutes`,
              )}
            </p>
          </div>
          <span className="mos-exam-bank-summary">
            {t(`Hoàn tất ${versionReadiness.completedExams}/${examSets.length} đề · Đang mở Đề ${examNumber}`, `${versionReadiness.completedExams}/${examSets.length} exams completed · Exam ${examNumber} selected`)}
          </span>
        </div>

        <div className="mos-exam-cards-grid" role="tablist" onKeyDown={moveTabFocus} aria-label={t(`Danh sách ${examSets.length} đề thi hoàn chỉnh`, `${examSets.length} complete exams`)}>
          {examSets.map((set) => {
            const setStat = examSetReadiness(progress, track, version, level, set.examNumber);
            const isSelected = set.examNumber === examNumber;
            const rawTitle = lang === 'en' ? set.titleEn : set.title;
            const cleanTitle = rawTitle.replace(/^.*?·\s*/, '');
            const cleanSub = lang === 'en' ? set.subtitleEn : set.subtitle;
            return (
              <button
                key={set.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className={`mos-exam-card ${isSelected ? 'is-active' : ''}`}
                onClick={() => setExamNumber(set.examNumber)}
              >
                <div className="mos-exam-card-top">
                  <span className="mos-exam-num-pill">
                    {lang === 'en' ? `Exam ${String(set.examNumber).padStart(2, '0')}` : `Đề ${String(set.examNumber).padStart(2, '0')}`}
                  </span>
                  {setStat.bestMock !== null ? (
                    <span className={`mos-exam-score-pill ${setStat.bestMock >= MOS_PASSING_SCORE ? 'is-pass' : 'is-fail'}`}>
                      {setStat.bestMock}/1000
                    </span>
                  ) : isSelected ? (
                    <span className="mos-exam-active-pill">{lang === 'en' ? 'Selected' : 'Đang chọn'}</span>
                  ) : (
                    <span className="mos-exam-meta-pill">{set.projects.length}P · {set.totalTasks}T</span>
                  )}
                </div>

                <div className="mos-exam-card-body">
                  <strong>{cleanTitle}</strong>
                  <p>{cleanSub}</p>
                </div>

                <div className="mos-exam-card-foot">
                  <div className="mos-mini-bar"><i style={{ width: `${setStat.percent}%` }} /></div>
                  <span>{setStat.passedTasks}/{set.totalTasks} {lang === 'en' ? 'tasks' : 'câu'}</span>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      <section className="mos-launch-panel" aria-label={t('Chọn hình thức ôn luyện và thi thử', 'Choose a practice or exam mode')}>
        <div className="mos-modes-grid">
          <button
            type="button"
            className="mos-mode-item is-primary"
            onClick={() => void launchSession(buildPresetSession('certiport-exam', { track, version, level, examNumber, lang }))}
          >
            <div className="mos-mode-head">
              <span className="mos-mode-icon"><Award size={18} /></span>
              <span className="mos-mode-tag">{t(`Đề ${examNumber} · 50 phút · ${visibleProjects.length} dự án`, `Exam ${examNumber} · 50 minutes · ${visibleProjects.length} projects`)}</span>
            </div>
            <div className="mos-mode-body">
              <strong>{t('Thi thử chuẩn Certiport · Đề', 'Certiport-style mock exam · Exam')} {examNumber}</strong>
              <p>{t(
                `Đề thi hoàn chỉnh ${visibleProjects.length} dự án / ${totalVisibleTasks} nhiệm vụ của riêng ${currentVersion.short}, đếm ngược 50 phút, xuất Phiếu điểm kèm đáp án chi tiết.`,
                `A complete ${currentVersion.short} exam with ${visibleProjects.length} projects / ${totalVisibleTasks} tasks, a 50-minute countdown, and a score report with detailed answers.`,
              )}</p>
            </div>
            <div className="mos-mode-foot">
              <span>{t(`Vào phòng thi ${currentVersion.short} · Đề ${examNumber}`, `Start ${currentVersion.short} · Exam ${examNumber}`)}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </div>
          </button>

          <button
            type="button"
            className="mos-mode-item"
            onClick={() => void launchSession(buildPresetSession('guided-training', { track, version, level, examNumber, lang }))}
          >
            <div className="mos-mode-head">
              <span className="mos-mode-icon"><BookOpen size={18} /></span>
              <span className="mos-mode-tag">{t(`Đề ${examNumber} · Đáp án + Chấm ngay`, `Exam ${examNumber} · Answers + instant check`)}</span>
            </div>
            <div className="mos-mode-body">
              <strong>{t('Luyện tập có hướng dẫn · Đề', 'Guided practice · Exam')} {examNumber}</strong>
              <p>{t('Không giới hạn thời gian, mở ngăn Đáp án từng bước song song tài liệu, sao chép công thức Click-to-Copy và chấm đúng/sai ngay.', 'No time limit. Open step-by-step answers next to the document, copy formulas with one click, and check each task immediately.')}</p>
            </div>
            <div className="mos-mode-foot">
              <span>{t('Mở chế độ luyện Đề', 'Practice Exam')} {examNumber}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </div>
          </button>

          <button
            type="button"
            className="mos-mode-item"
            onClick={() => void launchSession(buildPresetSession('speed-sprint', { track, version, level, examNumber, lang, projectId: visibleProjects[0]?.id }))}
          >
            <div className="mos-mode-head">
              <span className="mos-mode-icon"><Zap size={18} /></span>
              <span className="mos-mode-tag">{t('15 phút · 1 dự án', '15 minutes · 1 project')}</span>
            </div>
            <div className="mos-mode-body">
              <strong>{t('Thi nhanh tốc độ', 'Speed sprint')}</strong>
              <p>{t('Rèn áp lực thời gian với 1 dự án hoàn chỉnh trong 15 phút, ẩn gợi ý, chấm tự động chuẩn 1000 điểm ngay khi nộp.', 'Train under time pressure: one complete project in 15 minutes, no hints, graded out of 1000 as soon as you submit.')}</p>
            </div>
            <div className="mos-mode-foot">
              <span>{t('Bắt đầu thi nhanh', 'Start the sprint')}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </div>
          </button>

          <button type="button" className="mos-mode-item" onClick={openDomainPicker}>
            <div className="mos-mode-head">
              <span className="mos-mode-icon"><Target size={18} /></span>
              <span className="mos-mode-tag">{t('4 miền kỹ năng', '4 skill domains')}</span>
            </div>
            <div className="mos-mode-body">
              <strong>{t('Luyện theo miền kỹ năng', 'Practice by skill domain')}</strong>
              <p>{t('Chọn đích danh một hoặc nhiều nhóm năng lực (công thức, tham chiếu, bố cục, hoạt hình…) để tập trung xử lý điểm yếu.', 'Pick one or more skill groups (formulas, references, layout, animations…) to work on your weak points.')}</p>
            </div>
            <div className="mos-mode-foot">
              <span>{t('Chọn miền kỹ năng', 'Choose skill domains')}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </div>
          </button>

          <button type="button" className="mos-mode-item" onClick={() => setDrillModal('practice')}>
            <div className="mos-mode-head">
              <span className="mos-mode-icon"><HelpCircle size={18} /></span>
              <span className="mos-mode-tag">{drillCount} {t('câu · Phím tắt & Bẫy', 'questions · Shortcuts & traps')}</span>
            </div>
            <div className="mos-mode-body">
              <strong>{t('Trắc nghiệm Ribbon & Phím tắt', 'Ribbon & Shortcut Quiz')}</strong>
              <p>{t('Ôn nhanh vị trí công cụ, cú pháp hàm và các bẫy đề thi phổ biến với 2 chế độ: Giải thích ngay hoặc Bấm giờ 5 phút.', 'Review tool locations, function syntax, and common exam traps in 2 modes: instant explanations or a 5-minute timer.')}</p>
            </div>
            <div className="mos-mode-foot">
              <span>{t('Mở bộ trắc nghiệm', 'Open the quiz')}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </div>
          </button>

          <button type="button" className="mos-mode-item" onClick={openCustomBuilder}>
            <div className="mos-mode-head">
              <span className="mos-mode-icon"><SlidersHorizontal size={18} /></span>
              <span className="mos-mode-tag">{t('Tuỳ chọn hoàn toàn', 'Fully customizable')}</span>
            </div>
            <div className="mos-mode-body">
              <strong>{t('Tuỳ chỉnh đề thi', 'Custom exam')}</strong>
              <p>{t('Tự chọn bộ dự án (Associate + Expert), thời lượng, bật/tắt gợi ý, chấm trực tiếp từng câu và nâng điểm chuẩn đạt lên 800–900.', 'Choose the projects (Associate + Expert), time limit, hints, and per-task checking, and raise the passing score to 800–900.')}</p>
            </div>
            <div className="mos-mode-foot">
              <span>{t('Thiết lập đề riêng', 'Set up your exam')}</span>
              <ArrowRight size={15} className="mos-arrow-glide" />
            </div>
          </button>
        </div>
      </section>

      {importedPacks.length > 0 && (
        <section className="mos-panel" aria-label={t('Bộ đề MOS nhập từ máy', 'Imported MOS packs')}>
          <div className="mos-panel-head">
            <h2>{t('Bộ đề MOS đã nhập từ máy', 'Imported MOS packs')} ({importedPacks.length})</h2>
            <button type="button" className="mos-btn" onClick={() => setImportModalOpen(true)}>
              <Upload size={14} /> {t('Thêm bộ đề khác', 'Add another pack')}
            </button>
          </div>
          {importedPacks.map((pack) => (
            <div key={pack.id} className="mos-imported-card">
              <div className="mos-imported-head">
                <div>
                  <strong>{pack.name}</strong>
                  <div style={{ fontSize: 12.5, color: 'var(--ws-muted)', marginTop: 2 }}>
                    {trackMeta(pack.track).title} · MOS {pack.version} · {pack.projects.length} {t('dự án', 'projects')} ({pack.projects.reduce((s, p) => s + p.tasks.length, 0)} {t('nhiệm vụ', 'tasks')})
                  </div>
                </div>
                <button
                  type="button"
                  className="mos-btn"
                  onClick={() => void detachPack(pack)}
                >
                  <Trash2 size={14} /> {t('Gỡ bộ đề', 'Remove')}
                </button>
              </div>
              {pack.warnings.length > 0 && (
                <details className="mos-imported-warnings">
                  <summary>{t(`${pack.warnings.length} tệp bị bỏ qua hoặc cần xem lại`, `${pack.warnings.length} files skipped or needing attention`)}</summary>
                  <ul>{pack.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                </details>
              )}
              <div className="mos-imported-groups">
                {pack.groups.map((group) => (
                  <div key={group.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <button
                      type="button"
                      className="mos-btn mos-btn-primary"
                      onClick={() => launchImportedGroup(pack, group, 'exam')}
                    >
                      <Award size={13} /> {t('Thi thử', 'Mock exam')} {group.label} ({group.projects.length} {t('dự án', 'projects')})
                    </button>
                    <button
                      type="button"
                      className="mos-btn"
                      onClick={() => launchImportedGroup(pack, group, 'training')}
                    >
                      <Play size={13} /> {t('Luyện tập', 'Practice')}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      <div className="mos-split-cols">
        <section className="mos-panel" aria-label={t('Danh sách dự án thực hành', 'Practice projects')}>
          <div className="mos-panel-head">
            <h2>{lang === 'en' ? activeExamSet.titleEn : activeExamSet.title} ({visibleProjects.length} {t('dự án', 'projects')} · {totalVisibleTasks} {t('nhiệm vụ', 'tasks')})</h2>
            {weakCount > 0 && (
              <button
                type="button"
                className="mos-btn"
                onClick={() => void launchSession(buildPresetSession('weak-review', { track, version, level, examNumber, lang, weakTaskIds: readiness.weakTaskIds }))}
              >
                <RotateCcw size={14} /> {t(`Ôn ${weakCount} câu chưa đạt`, `Review ${weakCount} unfinished tasks`)}
              </button>
            )}
          </div>

          <div className="mos-project-list">
            {visibleProjects.map((project) => {
              const doneInProject = project.tasks.filter((t) => passedTaskSet.has(t.id)).length;
              return (
                <div key={project.id} className="mos-project-row">
                  <div className="mos-project-num" aria-hidden="true">
                    {String(project.order).padStart(2, '0')}
                  </div>
                  <div className="mos-project-main">
                    <div className="mos-project-title">
                      <strong>{lang === 'en' ? (project.titleEn ?? project.title) : project.title}</strong>
                      <span className={`mos-level-pill ${project.level === 'expert' ? 'is-expert' : ''}`}>
                        {project.level === 'expert' ? 'Expert' : t(project.difficulty, DIFFICULTY_EN[project.difficulty])}
                      </span>
                    </div>
                    <p className="mos-project-sub">{lang === 'en' ? (project.scenarioEn ?? project.scenario) : project.scenario}</p>
                    <div className="mos-project-meta">
                      <code>{project.fileName}</code>
                      <span><Clock size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />~{project.minutes} {t('phút', 'min')}</span>
                      <span className="mos-task-dots" title={t(`Đã đạt ${doneInProject}/${project.tasks.length} câu`, `${doneInProject}/${project.tasks.length} tasks passed`)}>
                        {project.tasks.map((task) => (
                          <i key={task.id} className={passedTaskSet.has(task.id) ? 'is-done' : ''} />
                        ))}
                        <span>{doneInProject}/{project.tasks.length}</span>
                      </span>
                    </div>
                  </div>
                  <div className="mos-project-actions">
                    <button
                      type="button"
                      className="mos-btn"
                      title={t('Xem đáp án chi tiết 5 nhiệm vụ của dự án này', 'Show detailed answers for this project')}
                      onClick={() => setSolutionModalProject(project)}
                    >
                      <BookOpenCheck size={13} /> {t('Đáp án', 'Answers')}
                    </button>
                    <button
                      type="button"
                      className="mos-btn"
                      onClick={() => void launchSession(buildPresetSession('single-project', { track, version, level, examNumber, lang, projectId: project.id }))}
                    >
                      <Play size={13} /> {t('Luyện tập', 'Practice')}
                    </button>
                    <button
                      type="button"
                      className="mos-btn mos-btn-primary"
                      onClick={() => void launchSession(buildPresetSession('speed-sprint', { track, version, level, examNumber, lang, projectId: project.id }))}
                    >
                      <Timer size={13} /> {t('Thi 15p', '15-min exam')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 20, minWidth: 0 }}>
          <section className="mos-panel" aria-label={t('Tiến độ theo miền kỹ năng', 'Progress by skill domain')}>
            <div className="mos-panel-head">
              <h2>{t('Miền kỹ năng chuẩn MOS', 'MOS skill domains')}</h2>
              <span>{currentTrack.title} · {level === 'expert' ? 'Expert' : 'Associate'}</span>
            </div>
            <div className="mos-domain-list">
              {domains.map((domain) => {
                const domainTasks = visibleProjects.flatMap((p) => p.tasks.filter((t) => t.domainId === domain.id));
                const passed = domainTasks.filter((t) => passedTaskSet.has(t.id)).length;
                const pct = domainTasks.length > 0 ? Math.round((passed / domainTasks.length) * 100) : 0;
                return (
                  <div key={domain.id} className="mos-domain-row">
                    <div className="mos-domain-top">
                      <strong>{domain.code} · {lang === 'en' ? domain.nameEn : domain.name}</strong>
                      <span>{passed}/{domainTasks.length}</span>
                    </div>
                    <div className="mos-domain-bar">
                      <i style={{ width: `${pct}%` }} />
                    </div>
                    <button
                      type="button"
                      className="mos-domain-action"
                      onClick={() => void launchSession(buildPresetSession('domain-focus', { track, version, level, examNumber, lang, domainIds: [domain.id] }))}
                    >
                      {t('Luyện riêng miền này →', 'Practice this domain →')}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="mos-panel" aria-label={t('Lịch sử làm bài MOS', 'MOS exam history')}>
            <div className="mos-panel-head">
              <h2>{t('Lịch sử phiếu điểm', 'Score history')}</h2>
              <span>{trackAttempts.length} {t('lượt gần đây', 'recent attempts')}</span>
            </div>
            {trackAttempts.length === 0 ? (
              <p className="mos-empty-note">{t(`Chưa có bài thi nào cho ${currentTrack.title}. Bắt đầu một bài thi thử hoặc dự án luyện tập để lưu phiếu điểm.`, `No attempts for ${currentTrack.title} yet. Start a mock exam or a practice project to save a score report.`)}</p>
            ) : (
              <div className="mos-history-list">
                {trackAttempts.map((item) => (
                  <button key={item.id} type="button" className="mos-history-row" onClick={() => setReport(item)}>
                    <div className="mos-history-left">
                      <strong>{sessionLabel({ ...item, label: item.formatLabel }, item.config?.lang ?? 'vi', lang)}</strong>
                      <small>
                        {item.examCode} · MOS {item.version} · {item.passedTasks}/{item.totalTasks} {t('câu', 'tasks')} · {new Date(item.completedAt).toLocaleDateString(t('vi-VN', 'en-GB'))}
                      </small>
                    </div>
                    <span className={`mos-score-chip ${item.passed ? 'is-pass' : 'is-fail'}`}>
                      {item.score}/1000{item.manualTasks ? ` +${item.manualTasks}?` : ''}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>

      {solutionModalProject && (
        <MosDialog
          label={t('Đáp án chi tiết dự án', 'Detailed project answers')}
          title={`${t('Đáp án chi tiết · Dự án', 'Detailed answers · Project')} ${solutionModalProject.order}: ${t(solutionModalProject.title, solutionModalProject.titleEn ?? solutionModalProject.title)}`}
          closeLabel={t('Đóng', 'Close')}
          className="mos-modal-lg"
          onClose={() => setSolutionModalProject(null)}
        >
          <div className="mos-modal-body">
            <div className="mos-sol-sheet-intro">
              <code>{solutionModalProject.fileName}</code>
              <span>{t(solutionModalProject.scenario, solutionModalProject.scenarioEn ?? solutionModalProject.scenario)}</span>
            </div>
            <div className="mos-sol-sheet-list">
              {solutionModalProject.tasks.map((task, idx) => (
                <div key={task.id} className="mos-sol-sheet-item">
                  <div className="mos-sol-sheet-head">
                    <span className="mos-sol-task-badge">Task {idx + 1}</span>
                    <div>
                      <strong>{t(task.title, task.titleEn ?? task.title)}</strong>
                      <p>{t(task.instruction, task.instructionEn ?? task.instruction)}</p>
                    </div>
                  </div>
                  <MosSolutionCard
                    lang={lang}
                    solution={solutionForTask(task, solutionModalProject, lang)}
                    onCopy={async (val) => {
                      const copied = await copyText(val);
                      ui.toast(copied ? `${t('Đã sao chép', 'Copied')}: ${val}` : t('Chưa sao chép được văn bản. Hãy chọn chữ và sao chép thủ công.', 'The text could not be copied. Select it and copy it manually.'), !copied);
                      return copied;
                    }}
                  />
                </div>
              ))}
            </div>
          </div>
          <footer className="mos-modal-foot">
            <button type="button" className="mos-btn" onClick={() => setSolutionModalProject(null)}>{t('Đóng', 'Close')}</button>
            <button
              type="button"
              className="mos-btn mos-btn-primary"
              onClick={() => {
                const target = solutionModalProject;
                setSolutionModalProject(null);
                void launchSession(buildPresetSession('single-project', { track, version, level, examNumber, lang, projectId: target.id }));
              }}
            >
              <Play size={14} /> {t('Thực hành dự án này ngay', 'Practice this project now')}
            </button>
          </footer>
        </MosDialog>
      )}

      {importModalOpen && (
        <MosDialog
          label={t('Nhập bộ đề thi MOS từ máy', 'Import a MOS exam pack')}
          title={t('Nhập bộ đề thi MOS từ máy (.zip / thư mục)', 'Import a MOS exam pack (.zip / folder)')}
          closeLabel={t('Đóng', 'Close')}
          onClose={() => setImportModalOpen(false)}
        >
          <div className="mos-modal-body">
            <div className="mos-import-drop">
              <FolderOpen size={30} color="var(--mos-accent)" />
              <strong>{t('Hỗ trợ trực tiếp cấu trúc bộ đề GMetrix / IIG / TeraBox', 'Works with GMetrix / IIG / TeraBox exam packs')}</strong>
              <p>
                {t('Tự động nhận diện thư mục dạng', 'Recognizes folders such as')} <code>Exam 1 / Project 1..7</code> {t('kèm tệp đề bài', 'with question files')} (<code>Bộ câu hỏi.docx</code>, <code>.txt</code>) {t('và tệp thực hành', 'and practice files')} (<code>.docx</code>, <code>.xlsx</code>, <code>.pptx</code>){t(' để thi ngay trên giao diện MOS 2016 / 2019 / 365.', ', ready to take in the MOS 2016 / 2019 / 365 layout.')}
              </p>
              <div className="mos-import-btns">
                <button
                  type="button"
                  className="mos-btn mos-btn-primary"
                  disabled={importingPack}
                  onClick={() => folderInputRef.current?.click()}
                >
                  <FolderOpen size={15} /> {importingPack ? t('Đang nạp bộ đề…', 'Importing…') : t('Chọn thư mục bộ đề', 'Choose a folder')}
                </button>
                <button
                  type="button"
                  className="mos-btn"
                  disabled={importingPack}
                  onClick={() => zipInputRef.current?.click()}
                >
                  <Upload size={15} /> {t('Chọn tệp .zip / tệp lẻ', 'Choose .zip or files')}
                </button>
              </div>
              <input
                ref={folderInputRef}
                type="file"
                multiple
                style={{ display: 'none' }}
                {...({ webkitdirectory: '' } as Record<string, string>)}
                onChange={(e) => void handleImportFiles(e.target.files)}
              />
              <input
                ref={zipInputRef}
                type="file"
                multiple
                accept=".zip,.docx,.xlsx,.xlsm,.pptx,.txt,.md"
                style={{ display: 'none' }}
                onChange={(e) => void handleImportFiles(e.target.files)}
              />
            </div>

            <ul className="mos-rules-list">
              <li>{t('Hỗ trợ các gói đề tải từ TeraBox như', 'Supports downloaded packs such as')} <strong>Word 2016 Demo 1</strong> (<code>Exam 1..3 / Project 1..7 / Bicycles.docx + Bộ câu hỏi.docx</code>) {t('hay', 'or')} <strong>pp2016</strong> (<code>Exam 1..3 / Project 1..7 / *.pptx</code>).</li>
              <li>{t('Tự động tách từng câu', 'Splits the text into')} <code>Task 1..5</code> {t('hoặc', 'or')} <code>Câu 1..5</code> {t('và tạo nút sao chép nhanh Click-to-Copy cho các cụm từ trong ngoặc kép.', 'and adds Click-to-Copy buttons for phrases in quotation marks.')}</li>
              <li>{t('Bộ đề được giữ trên máy này sau khi tải lại trang. Câu nào máy không chấm được sẽ ghi “tự đối chiếu” và không tính vào điểm.', 'Imported packs stay on this device after a reload. Tasks that cannot be graded are marked for a manual check and are not scored.')}</li>
            </ul>
          </div>
          <footer className="mos-modal-foot">
            <button type="button" className="mos-btn" onClick={() => setImportModalOpen(false)}>{t('Đóng', 'Close')}</button>
          </footer>
        </MosDialog>
      )}

      {domainPickerOpen && (
        <MosDialog
          label={t('Chọn miền kỹ năng ôn luyện', 'Choose skill domains to practice')}
          title={`${t('Chọn miền kỹ năng', 'Choose skill domains')} · ${currentTrack.title}`}
          closeLabel={t('Đóng', 'Close')}
          onClose={() => setDomainPickerOpen(false)}
        >
          <div className="mos-modal-body">
            <div className="mos-check-list">
              {domains.map((domain) => {
                const count = visibleProjects.flatMap((p) => p.tasks.filter((t) => t.domainId === domain.id)).length;
                const checked = selectedDomains.includes(domain.id);
                return (
                  <label key={domain.id} className="mos-check-item">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => setSelectedDomains((prev) => (e.target.checked ? [...prev, domain.id] : prev.filter((id) => id !== domain.id)))}
                    />
                    <div>
                      <strong>{domain.code} · {t(domain.name, domain.nameEn)}</strong>
                      <small>{count} {t('nhiệm vụ thực hành trực tiếp trên', 'hands-on tasks in')} {currentTrack.appName}</small>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>
          <footer className="mos-modal-foot">
            <button type="button" className="mos-btn" onClick={() => setDomainPickerOpen(false)}>{t('Huỷ', 'Cancel')}</button>
            <button
              type="button"
              className="mos-btn mos-btn-primary"
              disabled={selectedDomains.length === 0}
              onClick={() => {
                setDomainPickerOpen(false);
                void launchSession(buildPresetSession('domain-focus', { track, version, level, examNumber, lang, domainIds: selectedDomains }));
              }}
            >
              <GraduationCap size={15} /> {t('Bắt đầu luyện miền đã chọn', 'Practice the selected domains')}
            </button>
          </footer>
        </MosDialog>
      )}

      {customOpen && (
        <MosDialog
          label={t('Tuỳ chỉnh đề thi MOS', 'Custom MOS exam')}
          title={`${t('Tuỳ chỉnh đề thi', 'Custom exam')} · ${currentTrack.title} (${examCode})`}
          closeLabel={t('Đóng', 'Close')}
          onClose={() => setCustomOpen(false)}
        >
          <div className="mos-modal-body">
            <div className="mos-form-grid">
              <div className="mos-field">
                <label htmlFor="mos-custom-mode">{t('Chế độ phòng thi', 'Exam mode')}</label>
                <select
                  id="mos-custom-mode"
                  className="mos-select"
                  value={customMode}
                  onChange={(e) => {
                    const nextMode = e.target.value as MosMode;
                    setCustomMode(nextMode);
                    setCustomHints(nextMode === 'training');
                    setCustomLiveCheck(nextMode === 'training');
                    setCustomMinutes(nextMode === 'exam' ? 50 : 0);
                  }}
                >
                  <option value="exam">{t('Thi thử (Testing Mode)', 'Testing Mode')}</option>
                  <option value="training">{t('Luyện tập (Training Mode)', 'Training Mode')}</option>
                </select>
              </div>

              <div className="mos-field">
                <label htmlFor="mos-custom-time">{t('Giới hạn thời gian', 'Time limit')}</label>
                <select
                  id="mos-custom-time"
                  className="mos-select"
                  value={customMinutes}
                  onChange={(e) => setCustomMinutes(Number(e.target.value))}
                >
                  <option value={0}>{t('Không giới hạn thời gian', 'No time limit')}</option>
                  <option value={15}>{t('15 phút (Thi nhanh)', '15 minutes (Sprint)')}</option>
                  <option value={30}>{t('30 phút (Rút gọn)', '30 minutes (Short)')}</option>
                  <option value={50}>{t('50 phút (Chuẩn Certiport)', '50 minutes (Certiport standard)')}</option>
                  <option value={60}>{t('60 phút (Mở rộng)', '60 minutes (Extended)')}</option>
                </select>
              </div>

              <div className="mos-field">
                <label htmlFor="mos-custom-pass">{t('Ngưỡng điểm đạt (trên 1000)', 'Passing score (out of 1000)')}</label>
                <select
                  id="mos-custom-pass"
                  className="mos-select"
                  value={customPassScore}
                  onChange={(e) => setCustomPassScore(Number(e.target.value))}
                >
                  <option value={700}>{t('700 điểm (Chuẩn Certiport)', '700 points (Certiport standard)')}</option>
                  <option value={800}>{t('800 điểm (Mục tiêu khá giỏi)', '800 points (Strong)')}</option>
                  <option value={850}>{t('850 điểm (Mục tiêu xuất sắc)', '850 points (Excellent)')}</option>
                  <option value={900}>{t('900 điểm (Luyện điểm tuyệt đối)', '900 points (Near perfect)')}</option>
                </select>
              </div>

              <div className="mos-field">
                <span className="mos-field-label">{t('Quyền trợ giúp trong phòng thi', 'Help during the exam')}</span>
                <div className="mos-toggle-row" style={{ paddingTop: 6 }}>
                  <label className="mos-toggle">
                    <input type="checkbox" checked={customHints} onChange={(e) => setCustomHints(e.target.checked)} />
                    <span>{t('Cho phép gợi ý & đáp án', 'Allow hints & answers')}</span>
                  </label>
                  <label className="mos-toggle">
                    <input type="checkbox" checked={customLiveCheck} onChange={(e) => setCustomLiveCheck(e.target.checked)} />
                    <span>{t('Chấm trực tiếp từng câu', 'Check each task')}</span>
                  </label>
                </div>
              </div>
            </div>

            <div className="mos-field">
              <span className="mos-field-label">{t('Chọn các dự án đưa vào đề thi', 'Choose the projects in this exam')} ({customProjects.length}/{allTrackProjects.length})</span>
              <div className="mos-check-list">
                {allTrackProjects.map((project) => {
                  const checked = customProjects.includes(project.id);
                  return (
                    <label key={project.id} className="mos-check-item">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => setCustomProjects((prev) => (e.target.checked ? [...prev, project.id] : prev.filter((id) => id !== project.id)))}
                      />
                      <div>
                        <strong>[{t('Đề', 'Exam')} {project.examNumber ?? 1} · {project.level === 'expert' ? 'Expert' : 'Associate'}] {t('Dự án', 'Project')} {project.order}: {t(project.title, project.titleEn ?? project.title)}</strong>
                        <small>{project.fileName} · {project.tasks.length} {t('nhiệm vụ', 'tasks')} · {t(project.difficulty, DIFFICULTY_EN[project.difficulty])}</small>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
          <footer className="mos-modal-foot">
            <button type="button" className="mos-btn" onClick={() => setCustomOpen(false)}>{t('Huỷ', 'Cancel')}</button>
            <button type="button" className="mos-btn mos-btn-primary" disabled={customProjects.length === 0} onClick={startCustomSession}>
              <Play size={14} /> {t('Bắt đầu đề tuỳ chỉnh', 'Start custom exam')}
            </button>
          </footer>
        </MosDialog>
      )}

      {drillModal && (
        <MosDrillModal
          track={track}
          version={version}
          level={level}
          lang={lang}
          initialMode={drillModal}
          onClose={() => setDrillModal(null)}
          onComplete={handleDrillComplete}
        />
      )}

      {activeSession && (
        <MosExamRunner
          key={activeSession.id}
          config={activeSession.config}
          sessionId={activeSession.id}
          initialDraft={activeSession.draft}
          customProjects={allCustomProjects}
          onSaveDraft={storeDraft}
          onClearDraft={() => dropDraft(activeSession.id)}
          onCancel={() => {
            activateMosCatalog(library.bank);
            setSavedDrafts(listMosDrafts(uid));
            setActiveSession(null);
          }}
          onFinish={handleExamComplete}
          onSaveCopyToWorkspace={handleSaveCopyToWorkspace}
        />
      )}

      {report && (
        <MosScoreReport
          attempt={report}
          lang={lang}
          customProjects={allCustomProjects}
          onClose={closeReport}
          onRetryProject={(projectId) => {
            closeReport();
            void launchSession(buildPresetSession('single-project', {
              track: report.track,
              version: report.version,
              level: report.level,
              lang,
              projectId,
              customProjects: allCustomProjects,
            }));
          }}
          onReviewFailed={(failedTaskIds) => {
            closeReport();
            void launchSession(buildPresetSession('weak-review', {
              track: report.track,
              version: report.version,
              level: report.level,
              lang,
              weakTaskIds: failedTaskIds,
              customProjects: allCustomProjects,
            }));
          }}
          onRetake={() => {
            const target = reportSessionConfig(report);
            closeReport();
            void launchSession(target);
          }}
        />
      )}
    </div>
  );
}
