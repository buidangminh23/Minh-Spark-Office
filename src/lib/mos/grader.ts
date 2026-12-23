import bundledCatalog from './catalog-v1.json';
import { parseMosCatalog, type MosCatalog } from './catalog';
import type { FileContent } from '../storage';
import { buildGeneratedExcelBank } from './excelExamBank';
import { MOS_EXCEL_EXPERT_PROJECTS } from './excelExpertProjects';
import { MOS_EXCEL_ASSOCIATE_PROJECTS } from './excelProjects';
import { buildGeneratedPptBank } from './pptExamBank';
import { MOS_PPT_EXPERT_PROJECTS } from './pptExpertProjects';
import { MOS_PPT_ASSOCIATE_PROJECTS } from './pptProjects';
import type {
  MosAttemptRecord,
  MosDomain,
  MosDomainScore,
  MosExamFormat,
  MosExamNumber,
  MosExamSetMeta,
  MosLang,
  MosLevel,
  MosProject,
  MosProjectGrade,
  MosSessionConfig,
  MosTaskGrade,
  MosTrackId,
  MosTrackMeta,
  MosVersion,
  MosVersionMeta,
} from './types';
import { buildGeneratedWordBank } from './wordExamBank';
import { MOS_WORD_EXPERT_PROJECTS } from './wordExpertProjects';
import { MOS_WORD_ASSOCIATE_PROJECTS } from './wordProjects';

export const MOS_MAX_SCORE = 1000;
export const MOS_PASSING_SCORE = 700;
export let MOS_EXAM_NUMBERS: ReadonlyArray<MosExamNumber>;

export const MOS_VERSIONS: ReadonlyArray<MosVersionMeta> = [
  {
    id: '365',
    label: 'Microsoft 365 Apps',
    short: 'MOS 365',
    uiSummary: 'Office 365 Fluent UI + Compass 365 Navy',
    submitLabel: 'Submit Project',
    projectFormat: 'of',
  },
  {
    id: '2019',
    label: 'Office 2019',
    short: 'MOS 2019',
    uiSummary: 'Office 2019 Colorful + Thanh xanh chuẩn phòng thi',
    submitLabel: 'Grade Project',
    projectFormat: 'slash',
  },
  {
    id: '2016',
    label: 'Office 2016',
    short: 'MOS 2016',
    uiSummary: 'Office 2016 Colorful + Thanh xám thép cổ điển',
    submitLabel: 'Submit Project',
    projectFormat: 'of',
  },
];

export function versionMeta(version: MosVersion): MosVersionMeta {
  return MOS_VERSIONS.find((item) => item.id === version) ?? MOS_VERSIONS[0];
}

export const MOS_LEVELS: ReadonlyArray<{ id: MosLevel; label: string; detail: string }> = [
  { id: 'associate', label: 'Associate', detail: '7 dự án / 35 nhiệm vụ mỗi đề (50 phút)' },
  { id: 'expert', label: 'Expert', detail: '5 dự án / 25 nhiệm vụ mỗi đề (50 phút)' },
];

export const MOS_FORMAT_LABELS: Record<MosExamFormat, string> = {
  'certiport-exam': 'Thi thử chuẩn Certiport',
  'guided-training': 'Luyện tập có hướng dẫn',
  'speed-sprint': 'Thi nhanh tốc độ',
  'domain-focus': 'Luyện theo miền kỹ năng',
  'single-project': 'Thực hành dự án lẻ',
  'weak-review': 'Ôn lại câu chưa đạt',
  custom: 'Đề thi tuỳ chỉnh',
};

const EXAM_CODES: Record<MosVersion, Record<MosTrackId, Record<MosLevel, string>>> = {
  '365': {
    word: { associate: 'MO-110', expert: 'MO-111' },
    excel: { associate: 'MO-210', expert: 'MO-211' },
    powerpoint: { associate: 'MO-310', expert: 'MO-310+' },
  },
  '2019': {
    word: { associate: 'MO-100', expert: 'MO-101' },
    excel: { associate: 'MO-200', expert: 'MO-201' },
    powerpoint: { associate: 'MO-300', expert: 'MO-300+' },
  },
  '2016': {
    word: { associate: '77-725', expert: '77-726' },
    excel: { associate: '77-727', expert: '77-728' },
    powerpoint: { associate: '77-729', expert: '77-729+' },
  },
};

export function examCodeFor(track: MosTrackId, version: MosVersion, level: MosLevel): string {
  return EXAM_CODES[version][track][level];
}

export const MOS_TRACKS: ReadonlyArray<MosTrackMeta> = [
  {
    id: 'word',
    examCode: 'MO-110 / MO-100 / 77-725',
    title: 'MOS Word',
    subtitle: 'Thực hành trực tiếp trên 23 Docs',
    editorKind: 'doc',
    appName: '23 Docs',
    examMinutes: 50,
    passingScore: MOS_PASSING_SCORE,
    accent: '#2563eb',
    officeColor: '#2b579a',
    supportsExpert: true,
  },
  {
    id: 'excel',
    examCode: 'MO-210 / MO-200 / 77-727',
    title: 'MOS Excel',
    subtitle: 'Thực hành trực tiếp trên 23 Sheets',
    editorKind: 'sheet',
    appName: '23 Sheets',
    examMinutes: 50,
    passingScore: MOS_PASSING_SCORE,
    accent: '#16a34a',
    officeColor: '#217346',
    supportsExpert: true,
  },
  {
    id: 'powerpoint',
    examCode: 'MO-310 / MO-300 / 77-729',
    title: 'MOS PowerPoint',
    subtitle: 'Thực hành trực tiếp trên 23 Slides',
    editorKind: 'slide',
    appName: '23 Slides',
    examMinutes: 50,
    passingScore: MOS_PASSING_SCORE,
    accent: '#ea580c',
    officeColor: '#b7472a',
    supportsExpert: true,
  },
];

export const MOS_DOMAINS: ReadonlyArray<MosDomain> = [
  { id: 'word-manage', track: 'word', code: '1.0', name: 'Quản lý tài liệu & Thiết lập trang', nameEn: 'Manage Documents' },
  { id: 'word-format', track: 'word', code: '2.0', name: 'Định dạng văn bản, đoạn văn & kiểu', nameEn: 'Insert & Format Text, Paragraphs, and Sections' },
  { id: 'word-tables', track: 'word', code: '3.0', name: 'Bảng biểu, danh sách & đối tượng', nameEn: 'Manage Tables and Lists' },
  { id: 'word-refs', track: 'word', code: '4.0', name: 'Tham chiếu, mục lục & kiểm duyệt', nameEn: 'Create and Manage References & Review' },
  { id: 'excel-manage', track: 'excel', code: '1.0', name: 'Quản lý sổ tính & trang tính', nameEn: 'Manage Worksheets and Workbooks' },
  { id: 'excel-format', track: 'excel', code: '2.0', name: 'Định dạng dữ liệu, gộp ô & in ấn', nameEn: 'Manage Data Cells and Ranges' },
  { id: 'excel-formulas', track: 'excel', code: '3.0', name: 'Công thức thống kê & tính có điều kiện', nameEn: 'Perform Operations by Using Formulas and Functions' },
  { id: 'excel-lookup', track: 'excel', code: '4.0', name: 'Hàm logic, chuỗi & tra cứu nâng cao', nameEn: 'Advanced Logic, Text, and Lookup Functions' },
  { id: 'ppt-manage', track: 'powerpoint', code: '1.0', name: 'Quản lý bài thuyết trình & trang chiếu', nameEn: 'Manage Presentations and Slides' },
  { id: 'ppt-content', track: 'powerpoint', code: '2.0', name: 'Chèn bảng, biểu đồ, SmartArt & hình', nameEn: 'Insert Tables, Charts, SmartArt, and Shapes' },
  { id: 'ppt-motion', track: 'powerpoint', code: '3.0', name: 'Hiệu ứng chuyển tiếp & hoạt hình', nameEn: 'Apply Transitions and Animations' },
  { id: 'ppt-deliver', track: 'powerpoint', code: '4.0', name: 'Trình chiếu, Slide Master & kiểm duyệt', nameEn: 'Manage Slide Shows, Masters, and Review' },
];

function tagCanonicalExam1<T extends MosProject>(list: ReadonlyArray<T>): T[] {
  return list.map((project) => ({
    ...project,
    version: project.version ?? ('365' as const),
    examNumber: project.examNumber ?? (1 as const),
  }));
}

let activeCatalog: MosCatalog;
export let ALL_MOS_PROJECTS: ReadonlyArray<MosProject>;
let projectIndex: Map<string, MosProject>;

export function prepareMosCatalog(raw: unknown) {
  const catalog = parseMosCatalog(raw);
  const { seeds, exams, overrides, assignments } = catalog;
  const projects: MosProject[] = [
    ...tagCanonicalExam1(MOS_WORD_ASSOCIATE_PROJECTS),
    ...tagCanonicalExam1(MOS_WORD_EXPERT_PROJECTS),
    ...buildGeneratedWordBank(seeds.word, exams, assignments),
    ...tagCanonicalExam1(MOS_EXCEL_ASSOCIATE_PROJECTS),
    ...tagCanonicalExam1(MOS_EXCEL_EXPERT_PROJECTS),
    ...buildGeneratedExcelBank(seeds.excel, exams, assignments),
    ...tagCanonicalExam1(MOS_PPT_ASSOCIATE_PROJECTS),
    ...tagCanonicalExam1(MOS_PPT_EXPERT_PROJECTS),
    ...buildGeneratedPptBank(seeds.powerpoint, exams, assignments),
  ];
  const pending = new Set(Object.keys(overrides));
  if (pending.size) {
    for (let i = 0; i < projects.length; i++) {
      const project = projects[i];
      const tasks = project.tasks.map(task => {
        if (!pending.delete(task.id)) return task;
        return { ...task, ...overrides[task.id] };
      });
      pending.delete(project.id);
      projects[i] = { ...project, ...overrides[project.id], tasks } as MosProject;
    }
    if (pending.size) throw new Error('Unknown project or task in MOS catalog');
  }
  const index = new Map(projects.map(project => [project.id, project]));
  if (Object.keys(assignments).some(id => !index.has(id))) throw new Error('Unknown MOS seed assignment');
  return { catalog, projects, index };
}

export function activateMosCatalog(prepared: ReturnType<typeof prepareMosCatalog>) {
  activeCatalog = prepared.catalog;
  MOS_EXAM_NUMBERS = activeCatalog.exams;
  ALL_MOS_PROJECTS = prepared.projects;
  projectIndex = prepared.index;
}

export function currentMosCatalog() {
  return activeCatalog;
}

export const bundledMosBank = prepareMosCatalog(bundledCatalog);
activateMosCatalog(bundledMosBank);

export function trackMeta(track: MosTrackId): MosTrackMeta {
  return MOS_TRACKS.find((item) => item.id === track) ?? MOS_TRACKS[0];
}

export function domainsForTrack(track: MosTrackId): MosDomain[] {
  return MOS_DOMAINS.filter((item) => item.track === track);
}

export function projectsForExam(
  track: MosTrackId,
  version: MosVersion,
  level: MosLevel,
  examNumber: MosExamNumber,
): MosProject[] {
  return ALL_MOS_PROJECTS
    .filter(
      (project) =>
        project.track === track &&
        (project.version ?? '365') === version &&
        project.level === level &&
        (project.examNumber ?? 1) === examNumber,
    )
    .sort((a, b) => a.order - b.order);
}

export function projectsForVersion(
  track: MosTrackId,
  version: MosVersion,
  level?: MosLevel,
): MosProject[] {
  return ALL_MOS_PROJECTS.filter(
    (project) =>
      project.track === track &&
      (project.version ?? '365') === version &&
      (!level || project.level === level),
  );
}

export function examSetsForSelection(
  track: MosTrackId,
  version: MosVersion,
  level: MosLevel,
): MosExamSetMeta[] {
  const code = examCodeFor(track, version, level);
  return MOS_EXAM_NUMBERS.map((examNumber) => {
    const projects = projectsForExam(track, version, level, examNumber);
    const meta = activeCatalog.titles[track][version][examNumber];
    return {
      id: `${track}-${version}-${level}-e${examNumber}`,
      examNumber,
      track,
      version,
      level,
      examCode: code,
      title: meta.vi,
      titleEn: meta.en,
      subtitle: meta.subVi,
      subtitleEn: meta.subEn,
      projects,
      totalTasks: projects.reduce((sum, p) => sum + p.tasks.length, 0),
      minutes: 50,
    };
  });
}

export function projectsForTrack(
  track: MosTrackId,
  level?: MosLevel,
  options?: { version?: MosVersion; examNumber?: MosExamNumber | 'all' },
): MosProject[] {
  const targetVersion = options?.version ?? '365';
  const targetExam = options?.examNumber ?? 1;
  const list = ALL_MOS_PROJECTS.filter((project) => {
    if (project.track !== track) return false;
    if ((project.version ?? '365') !== targetVersion) return false;
    if (targetExam !== 'all' && (project.examNumber ?? 1) !== targetExam) return false;
    if (level && project.level !== level) return false;
    return true;
  });
  return list.sort((a, b) => ((a.examNumber ?? 1) - (b.examNumber ?? 1)) || (a.order - b.order));
}

export function projectById(id: string, customProjects?: ReadonlyArray<MosProject>): MosProject | undefined {
  if (customProjects) {
    const found = customProjects.find((project) => project.id === id);
    if (found) return found;
  }
  return projectIndex.get(id);
}

export function buildPresetSession(
  format: Exclude<MosExamFormat, 'custom'>,
  options: {
    track: MosTrackId;
    version: MosVersion;
    level: MosLevel;
    examNumber?: MosExamNumber;
    lang?: MosLang;
    projectId?: string;
    domainIds?: string[];
    weakTaskIds?: string[];
    customProjects?: ReadonlyArray<MosProject>;
  },
): MosSessionConfig {
  const { track, version, level, customProjects } = options;
  const examNumber: MosExamNumber = options.examNumber ?? 1;
  const lang: MosLang = options.lang ?? 'vi';
  const available = projectsForExam(track, version, level, examNumber);
  const versionPool = projectsForVersion(track, version, level);
  const allTrack = ALL_MOS_PROJECTS.filter((p) => p.track === track);
  const examTag = options.examNumber ? ` · Đề ${examNumber}` : '';

  if (format === 'certiport-exam') {
    return {
      track,
      version,
      level,
      examNumber,
      format,
      mode: 'exam',
      lang,
      projectIds: available.map((p) => p.id),
      timeLimitSec: 50 * 60,
      allowHints: false,
      allowLiveCheck: false,
      passingScore: MOS_PASSING_SCORE,
      label: `${MOS_FORMAT_LABELS[format]}${examTag} (${examCodeFor(track, version, level)})`,
    };
  }

  if (format === 'guided-training') {
    return {
      track,
      version,
      level,
      examNumber,
      format,
      mode: 'training',
      lang,
      projectIds: available.map((p) => p.id),
      timeLimitSec: null,
      allowHints: true,
      allowLiveCheck: true,
      passingScore: MOS_PASSING_SCORE,
      label: `${MOS_FORMAT_LABELS[format]}${examTag} (${available.length} dự án)`,
    };
  }

  if (format === 'speed-sprint') {
    const picked = (options.projectId ? projectById(options.projectId, customProjects) : available[0]) ?? available[0];
    return {
      track,
      version,
      level,
      examNumber,
      format,
      mode: 'exam',
      lang,
      projectIds: [picked.id],
      timeLimitSec: 15 * 60,
      allowHints: false,
      allowLiveCheck: false,
      passingScore: MOS_PASSING_SCORE,
      label: `Thi nhanh 15 phút · ${picked.title}`,
    };
  }

  if (format === 'domain-focus') {
    const selectedDomains = options.domainIds && options.domainIds.length > 0 ? options.domainIds : [domainsForTrack(track)[0].id];
    const domainSet = new Set(selectedDomains);
    const matching = available.filter((project) => project.tasks.some((task) => domainSet.has(task.domainId)));
    const source = matching.length > 0
      ? matching
      : versionPool.filter((project) => project.tasks.some((task) => domainSet.has(task.domainId)));
    const focusTasks = source.flatMap((p) => p.tasks.filter((t) => domainSet.has(t.domainId)).map((t) => t.id));
    return {
      track,
      version,
      level,
      examNumber,
      format,
      mode: 'training',
      lang,
      projectIds: source.map((p) => p.id),
      timeLimitSec: null,
      allowHints: true,
      allowLiveCheck: true,
      passingScore: MOS_PASSING_SCORE,
      focusDomainIds: selectedDomains,
      focusTaskIds: focusTasks,
      label: `Luyện miền kỹ năng${examTag} (${focusTasks.length} câu)`,
    };
  }

  if (format === 'weak-review') {
    const weakSet = new Set(options.weakTaskIds ?? []);
    const pool = [...allTrack, ...(customProjects ?? []).filter((p) => p.track === track)];
    const matching = pool.filter((project) => project.tasks.some((task) => weakSet.has(task.id)));
    const targetProjects = matching.length > 0 ? matching : [available[0]];
    const targetTaskIds = matching.length > 0
      ? targetProjects.flatMap((p) => p.tasks.filter((t) => weakSet.has(t.id)).map((t) => t.id))
      : undefined;
    return {
      track,
      version,
      level,
      examNumber,
      format,
      mode: 'training',
      lang,
      projectIds: targetProjects.map((p) => p.id),
      timeLimitSec: null,
      allowHints: true,
      allowLiveCheck: true,
      passingScore: MOS_PASSING_SCORE,
      focusTaskIds: targetTaskIds,
      label: targetTaskIds ? `Ôn lại câu chưa đạt (${targetTaskIds.length} câu)` : 'Ôn luyện dự án ưu tiên',
    };
  }

  const single = (options.projectId ? projectById(options.projectId, customProjects) : available[0]) ?? available[0];
  return {
    track,
    version,
    level,
    examNumber,
    format: 'single-project',
    mode: 'training',
    lang,
    projectIds: [single.id],
    timeLimitSec: null,
    allowHints: true,
    allowLiveCheck: true,
    passingScore: MOS_PASSING_SCORE,
    label: single.title,
  };
}

export function tasksForProjectInSession(project: MosProject, focusTaskIds?: string[]) {
  if (!focusTaskIds || focusTaskIds.length === 0) return project.tasks;
  const set = new Set(focusTaskIds);
  const filtered = project.tasks.filter((t) => set.has(t.id));
  return filtered.length > 0 ? filtered : project.tasks;
}

export function gradeSingleTask(project: MosProject, taskId: string, content: FileContent): MosTaskGrade {
  const task = project.tasks.find((item) => item.id === taskId);
  if (!task) {
    return {
      taskId,
      projectId: project.id,
      domainId: '',
      title: '',
      passed: false,
      earnedPoints: 0,
      maxPoints: 0,
      detail: 'Không tìm thấy nhiệm vụ cần chấm.',
    };
  }
  let result: { passed: boolean; detail: string };
  try {
    result = (task.check as (c: FileContent) => { passed: boolean; detail: string })(content);
  } catch {
    result = { passed: false, detail: 'Không chấm được nhiệm vụ này với nội dung hiện tại.' };
  }
  return {
    taskId: task.id,
    projectId: project.id,
    domainId: task.domainId,
    title: task.title,
    passed: result.passed,
    earnedPoints: result.passed ? task.points : 0,
    maxPoints: task.points,
    detail: result.detail,
  };
}

export function gradeProject(project: MosProject, content: FileContent, focusTaskIds?: string[]): MosProjectGrade {
  const selectedTasks = tasksForProjectInSession(project, focusTaskIds);
  const tasks = selectedTasks.map((task) => gradeSingleTask(project, task.id, content));
  const passedCount = tasks.filter((item) => item.passed).length;
  return {
    projectId: project.id,
    projectTitle: project.title,
    fileName: project.fileName,
    passedCount,
    totalCount: tasks.length,
    tasks,
  };
}

export function gradeExamAttempt(params: {
  config: MosSessionConfig;
  contentsByProjectId: Record<string, FileContent>;
  durationSec: number;
  customProjects?: ReadonlyArray<MosProject>;
}): MosAttemptRecord {
  const { config, contentsByProjectId, durationSec, customProjects } = params;
  const targetProjects = config.projectIds
    .map((id) => projectById(id, customProjects))
    .filter((item): item is MosProject => Boolean(item));

  const projects = targetProjects.map((project) => {
    const content = contentsByProjectId[project.id] ?? project.createStarter();
    return gradeProject(project, content, config.focusTaskIds);
  });

  const allTasks = projects.flatMap((p) => p.tasks);
  const earned = allTasks.reduce((sum, t) => sum + t.earnedPoints, 0);
  const max = allTasks.reduce((sum, t) => sum + t.maxPoints, 0);
  const score = max > 0 ? Math.round((earned / max) * MOS_MAX_SCORE) : 0;
  const passedTasks = allTasks.filter((t) => t.passed).length;
  const totalTasks = allTasks.length;

  const trackDomains = domainsForTrack(config.track);
  const domains: MosDomainScore[] = trackDomains
    .map((domain) => {
      const matched = allTasks.filter((task) => task.domainId === domain.id);
      if (matched.length === 0) return null;
      const domainPassed = matched.filter((task) => task.passed).length;
      return {
        domainId: domain.id,
        code: domain.code,
        name: domain.name,
        passedCount: domainPassed,
        totalCount: matched.length,
        percent: Math.round((domainPassed / matched.length) * 100),
      };
    })
    .filter((item): item is MosDomainScore => Boolean(item));

  return {
    id: `mos-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    track: config.track,
    version: config.version,
    level: config.level,
    examNumber: config.examNumber,
    format: config.format,
    formatLabel: config.label,
    mode: config.mode,
    examCode: examCodeFor(config.track, config.version, config.level),
    passingScore: config.passingScore,
    projectIds: targetProjects.map((p) => p.id),
    score,
    passed: score >= config.passingScore,
    passedTasks,
    totalTasks,
    durationSec: Math.max(1, Math.round(durationSec)),
    completedAt: Date.now(),
    domains,
    projects,
  };
}
