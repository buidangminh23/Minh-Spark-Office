import type { JSONContent } from '@tiptap/react';
import JSZip from 'jszip';
import { basePage, type DocContent, type FileContent, type SheetContent, type SlideContent } from '../storage';
import { buildImportedProject, type ParsedQuestionItem } from './importedProjects';
import type { MosLang, MosLevel, MosProject, MosTrackId, MosVersion } from './types';

export type { ParsedQuestionItem };

export type ParsedQuestionDoc = {
  scenario: string;
  tasks: ParsedQuestionItem[];
};

export type ImportedExamGroup = {
  id: string;
  label: string;
  projects: MosProject[];
};

export type ImportedMosPack = {
  id: string;
  name: string;
  track: MosTrackId;
  version: MosVersion;
  level: MosLevel;
  groups: ImportedExamGroup[];
  projects: MosProject[];
  warnings: string[];
};

type RawPackEntry = {
  path: string;
  name: string;
  readBuffer: () => Promise<ArrayBuffer>;
};

const STRONG_QUESTION_RE = /(?<![a-z])(?:bo\s*cau\s*hoi|cau\s*hoi|questions?|de\s*bai|yeu\s*cau)(?![a-z])/;
const WEAK_QUESTION_RE = /(?<![a-z])(?:tasks?|huong\s*dan|instructions?|overview)(?![a-z])/;
const EXAM_NUMBER_RE = /(?<![a-z])(?:exam|bo\s*de|de\s*thi|de|test)\s*#?\s*\d{1,3}(?!\d)/g;
const SKIPPED_DOCUMENT_RE = /\.(doc|docm|dot|dotx|rtf|odt|pdf|xls|xlsb|xltx|csv|ods|ppt|pptm|pps|ppsx|potx|odp)$/i;
const OFFICE_EXT_RE = /\.(docx|xlsx|xlsm|pptx)$/i;
const TEXT_EXT_RE = /\.(txt|md)$/i;

function foldName(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/[_-]+/g, ' ');
}

function canHoldQuestions(name: string): boolean {
  return /\.docx$/i.test(name) || TEXT_EXT_RE.test(name);
}

function normalizePath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/{2,}/g, '/');
}

export function extractCopyTokens(text: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const re = /“([^“”\n]+)”|(?<!\d)"([^"\n]+)"|‘([^‘’\n]+)’(?!\p{L})/gu;
  let match: RegExpExecArray | null = re.exec(text);
  while (match) {
    const token = (match[1] ?? match[2] ?? match[3]).trim();
    if (token.length >= 2 && token.length <= 72 && !seen.has(token)) {
      seen.add(token);
      found.push(token);
    }
    match = re.exec(text);
  }
  return found.slice(0, 6);
}

export function parseMosQuestionsText(rawText: string, projectNumber = 1, lang: MosLang = 'vi'): ParsedQuestionDoc {
  const say = (vi: string, en: string) => (lang === 'en' ? en : vi);
  const cleaned = rawText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00a0/g, ' ')
    .trim();

  if (!cleaned) {
    return {
      scenario: say(`Thực hành trực tiếp trên tệp dự án ${projectNumber}.`, `Work directly in the file of project ${projectNumber}.`),
      tasks: [
        {
          title: say('Hoàn thiện yêu cầu dự án', 'Complete the project requirements'),
          instruction: say('Mở tệp dự án phía trên và thực hiện đầy đủ các thao tác theo đề thi.', 'Open the project file above and carry out every step of the exam.'),
          copyTokens: [],
        },
      ],
    };
  }

  const lines = cleaned.split('\n').map((l) => l.trim()).filter(Boolean);
  const taskStartRe = /^(?:task|c[aâ]u(?:\s*h[oỏ]i)?|nhi[eệ]m\s*v[uụ]|y[eê]u\s*c[aầ]u)\s*(\d+)\s*(?:[:.)-]\s*(.*))?$/i;
  const numberedRe = /^(\d{1,2})\s*[.)]\s+(.+)$/;

  const headed = lines.filter((line) => taskStartRe.test(line)).length > 1;

  const scenarioLines: string[] = [];
  const rawTasks: Array<{ num: string; lines: string[] }> = [];

  for (const line of lines) {
    const explicit = taskStartRe.exec(line);
    if (explicit) {
      rawTasks.push({ num: explicit[1], lines: explicit[2] ? [explicit[2].trim()] : [] });
      continue;
    }
    const numbered = headed ? null : numberedRe.exec(line);
    if (numbered && Number(numbered[1]) <= 15 && (rawTasks.length > 0 || Number(numbered[1]) === 1)) {
      rawTasks.push({ num: numbered[1], lines: [numbered[2].trim()] });
      continue;
    }
    if (rawTasks.length === 0) {
      scenarioLines.push(line);
    } else {
      rawTasks[rawTasks.length - 1].lines.push(line);
    }
  }

  const tasks: ParsedQuestionItem[] = rawTasks
    .map((entry, idx) => {
      const instruction = entry.lines.join(' ').replace(/\s+/g, ' ').trim();
      if (!instruction) return null;
      const firstSentence = instruction.split(/[.!?](?:\s|$)/)[0]?.trim() ?? '';
      const title = firstSentence.length >= 6 && firstSentence.length <= 68
        ? firstSentence
        : `Task ${entry.num || idx + 1}`;
      return {
        title,
        instruction,
        copyTokens: extractCopyTokens(instruction),
      };
    })
    .filter((item): item is ParsedQuestionItem => Boolean(item));

  if (tasks.length === 0) {
    const paragraphs = cleaned.split(/\n{2,}/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const scenario = paragraphs.length > 1 ? paragraphs[0] : say(`Thực hành đề thi nhập ngoài — Project ${projectNumber}.`, `Imported exam practice — Project ${projectNumber}.`);
    const bodyItems = paragraphs.length > 1 ? paragraphs.slice(1) : paragraphs;
    return {
      scenario,
      tasks: bodyItems.slice(0, 10).map((instruction, idx) => ({
        title: `Task ${idx + 1}`,
        instruction,
        copyTokens: extractCopyTokens(instruction),
      })),
    };
  }

  const scenario = scenarioLines.join(' ').replace(/\s+/g, ' ').trim()
    || say(`Dự án ${projectNumber} nhập từ bộ đề MOS bên ngoài. Thực hiện lần lượt từng Task bên dưới trực tiếp trên tệp đề.`, `Project ${projectNumber} from an imported MOS exam. Complete each task below directly in the project file.`);

  return { scenario, tasks };
}

async function extractDocxPlainText(buffer: ArrayBuffer): Promise<string> {
  try {
    const mammothMod = await import('mammoth');
    const fn = typeof mammothMod.extractRawText === 'function'
      ? mammothMod.extractRawText
      : mammothMod.default?.extractRawText;
    if (typeof fn === 'function') {
      const result = await fn({ arrayBuffer: buffer });
      if (result.value && result.value.trim()) return result.value;
    }
  } catch {
  }
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) return '';
  return wordXmlPlainText(xml);
}

export function wordXmlPlainText(xml: string): string {
  return xml
    .replace(/<w:p[^>]*>/g, '\n')
    .replace(/<w:br[^>]*\/>/g, '\n')
    .replace(/<w:tab[^>]*\/>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function detectVersionFromPath(paths: string[], fallback: MosVersion): MosVersion {
  const joined = paths.join(' ');
  if (/(?<!\d)2016(?!\d)|77-72[5-9]/i.test(joined)) return '2016';
  if (/(?<!\d)2019(?!\d)|mo-?[123]0[01](?!\d)/i.test(joined)) return '2019';
  if (/(?<!\d)365(?!\d)|mo-?[123]1[01](?!\d)/i.test(joined)) return '365';
  return fallback;
}

function detectLevelFromPath(paths: string[], fallback: MosLevel): MosLevel {
  const joined = paths.join(' ');
  if (/(?<![a-z])expert(?![a-z])|mo-?[123][01]1(?!\d)|77-72[68]/i.test(joined)) return 'expert';
  if (/(?<![a-z])associate(?![a-z])|mo-?[123][01]0(?!\d)|77-72[579]/i.test(joined)) return 'associate';
  return fallback;
}

function trackOfFile(name: string): MosTrackId | null {
  const lower = name.toLowerCase();
  if (lower.endsWith('.docx')) return 'word';
  if (lower.endsWith('.xlsx') || lower.endsWith('.xlsm')) return 'excel';
  return lower.endsWith('.pptx') ? 'powerpoint' : null;
}

function splitQuestionFiles(files: RawPackEntry[]): { questions: RawPackEntry[]; starters: RawPackEntry[] } {
  const matches = (entry: RawPackEntry, pattern: RegExp) => canHoldQuestions(entry.name) && pattern.test(foldName(entry.name));
  const office = files.filter((entry) => trackOfFile(entry.name));
  const texts = files.filter((entry) => TEXT_EXT_RE.test(entry.name));
  const strong = files.filter((entry) => matches(entry, STRONG_QUESTION_RE));
  const weak = files.filter((entry) => matches(entry, WEAK_QUESTION_RE));
  for (const named of [strong, weak]) {
    if (named.length === 0) continue;
    const questionTexts = named.filter((entry) => TEXT_EXT_RE.test(entry.name));
    const chosen = questionTexts.length > 0 ? questionTexts : named;
    const starters = office.filter((entry) => !chosen.includes(entry));
    if (starters.length > 0) return { questions: chosen, starters };
  }
  return { questions: texts, starters: office };
}

function projectNumberOf(entry: RawPackEntry): number | null {
  const name = foldName(entry.name).replace(/\.[^.]+$/, '').replace(/(?<!\d)(?:2016|2019|365)(?!\d)/g, ' ').replace(EXAM_NUMBER_RE, ' ');
  const bare = /(?<!\d)\d{1,3}(?!\d)/.exec(name);
  return projectNumberIn(name) ?? (bare ? Number(bare[0]) : null);
}

function stemWithin(starter: RawPackEntry, question: RawPackEntry): number {
  const stem = foldName(starter.name).replace(/\.[^.]+$/, '').trim();
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u');
  return stem && pattern.test(foldName(question.name)) ? stem.length : 0;
}

function pairQuestionFiles(starters: RawPackEntry[], questions: RawPackEntry[], folderOrder: number | null) {
  const owners = new Map(questions.map((question) => {
    const number = projectNumberOf(question);
    const lengths = starters.map((starter) => {
      const own = projectNumberOf(starter);
      return number !== null && own !== null && number !== own ? 0 : stemWithin(starter, question);
    });
    const longest = Math.max(0, ...lengths);
    const named = longest > 0
      ? starters.filter((_, index) => lengths[index] === longest)
      : starters.filter((starter) => number !== null && projectNumberOf(starter) === number);
    return [question, named] as const;
  }));
  const soleNumber = starters.length === 1 ? projectNumberOf(starters[0]) ?? folderOrder : null;
  const shared = questions.filter((question) => {
    if (owners.get(question)!.length > 0) return false;
    if (starters.length > 1) return projectNumberOf(question) === null;
    const named = projectNumberIn(foldName(question.name));
    return named === null || soleNumber === null || named === soleNumber;
  });
  return starters.map((starter) => {
    const own = questions.find((question) => owners.get(question)!.includes(starter));
    if (own) return { starter, question: own, fallback: false };
    const question = shared.length === 1 ? shared[0] : undefined;
    return { starter, question, fallback: Boolean(question) && (starters.length > 1 || ![null, soleNumber].includes(projectNumberOf(question!))) };
  });
}

async function convertStarterEntry(entry: RawPackEntry, track: MosTrackId): Promise<FileContent> {
  const buffer = await entry.readBuffer();
  if (track === 'word') {
    const { importDocxFull } = await import('../docxImport');
    const imported = await importDocxFull(buffer).catch(async () => {
      const { importDocx } = await import('../docxConvert');
      return { html: await importDocx(buffer), page: basePage() };
    });
    const docContent: DocContent = {
      kind: 'doc',
      json: imported.html as unknown as JSONContent,
      page: imported.page,
      comments: [],
    };
    return docContent;
  }
  if (track === 'excel') {
    const [{ importSpreadsheet }, { readPageBands }] = await Promise.all([import('../xlsxConvert'), import('../xlsxHeaderText')]);
    const workbook = await importSpreadsheet(buffer, entry.name);
    const sheetContent: SheetContent = {
      kind: 'sheet',
      workbook,
      printSettings: { orientation: 'portrait', paperSize: 'A4', margins: 'normal', fitToPage: false, showGridlines: true, ...await readPageBands(workbook).catch(() => ({})) },
    };
    return sheetContent;
  }
  const { importFromPptx } = await import('../pptxImport');
  const presentation = await importFromPptx(buffer, entry.name);
  const slideContent: SlideContent = { kind: 'slide', presentation };
  return slideContent;
}

function parseFolderKeys(relPath: string): { examLabel: string; projectKey: string; projectOrder: number | null } {
  const dirParts = relPath.split('/').filter(Boolean).slice(0, -1);
  let examLabel = 'Exam 1';
  let projectOrder: number | null = null;

  for (const part of dirParts) {
    const folded = foldName(part);
    const examMatch = /(?<![a-z])(?:exam|bo\s*de|de\s*thi|de|test)\s*#?\s*(\d{1,3})(?!\d)/.exec(folded);
    if (examMatch) examLabel = `Exam ${Number(examMatch[1])}`;
    projectOrder = projectNumberIn(folded) ?? projectOrder;
  }

  return { examLabel, projectKey: `${examLabel}::${dirParts.join('/') || 'root'}`, projectOrder };
}

function projectNumberIn(folded: string): number | null {
  const match = /(?<![a-z])(?:project|proj|du\s*an|bai|p)\s*#?\s*(\d{1,3})(?!\d)/.exec(folded);
  return match ? Number(match[1]) : null;
}

export class MosImportError extends Error {}

type Say = (vi: string, en: string) => string;
type CollectedPack = { packName: string; entries: RawPackEntry[]; warnings: string[] };

async function collectEntriesFromFiles(files: File[], say: Say): Promise<CollectedPack> {
  const entries: RawPackEntry[] = [];
  const warnings: string[] = [];
  const add = (path: string, readBuffer: RawPackEntry['readBuffer']) => {
    const name = path.split('/').pop() ?? path;
    if (!name || name.startsWith('~$') || name.startsWith('.') || path.includes('__MACOSX/')) return;
    if (OFFICE_EXT_RE.test(name) || TEXT_EXT_RE.test(name)) entries.push({ path, name, readBuffer });
    else if (SKIPPED_DOCUMENT_RE.test(name)) warnings.push(say(`Định dạng chưa hỗ trợ: ${path}`, `Unsupported format: ${path}`));
  };

  for (const file of files) {
    const path = normalizePath((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name);
    if (!path.toLowerCase().endsWith('.zip')) {
      add(path, () => file.arrayBuffer());
      continue;
    }
    try {
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      const prefix = files.length > 1 ? `${path.replace(/\.zip$/i, '')}/` : '';
      zip.forEach((relativePath, zipEntry) => {
        if (!zipEntry.dir) add(`${prefix}${normalizePath(relativePath)}`, () => zipEntry.async('arraybuffer'));
      });
    } catch (error) {
      if (files.length === 1) throw error;
      warnings.push(say(`Không mở được tệp nén: ${path}`, `Could not open the archive: ${path}`));
    }
  }

  const firstPath = (files[0] as File & { webkitRelativePath?: string })?.webkitRelativePath ?? '';
  const packName = (firstPath.includes('/') ? firstPath.split('/')[0] : files[0]?.name.replace(/\.[^.]+$/, '')) || say('Bộ đề MOS nhập ngoài', 'Imported MOS exam');
  return { packName, entries, warnings };
}

async function readQuestions(entry: RawPackEntry | undefined, order: number, warnings: string[], lang: MosLang): Promise<ParsedQuestionDoc> {
  if (!entry) return parseMosQuestionsText('', order, lang);
  try {
    const buffer = await entry.readBuffer();
    return parseMosQuestionsText(entry.name.toLowerCase().endsWith('.docx') ? await extractDocxPlainText(buffer) : new TextDecoder().decode(buffer), order, lang);
  } catch {
    warnings.push(`${lang === 'en' ? 'Could not read the question file' : 'Không đọc được tệp câu hỏi'}: ${entry.path}`);
    return parseMosQuestionsText('', order, lang);
  }
}

export async function importMosExamPacks(
  files: File[],
  defaults: { version: MosVersion; level: MosLevel; lang?: MosLang },
): Promise<ImportedMosPack[]> {
  const lang = defaults.lang ?? 'vi';
  const say: Say = (vi, en) => (lang === 'en' ? en : vi);
  const { packName, entries, warnings } = await collectEntriesFromFiles(files, say);
  if (entries.length === 0) {
    throw new MosImportError(`${say('Không tìm thấy tệp Office (.docx, .xlsx, .pptx) hoặc câu hỏi hợp lệ trong bộ đề đã chọn.', 'No Office file (.docx, .xlsx, .pptx) or valid question file was found in the selected pack.')}${warnings.length ? ` ${warnings[0]}` : ''}`);
  }

  const buckets = new Map<string, { examLabel: string; projectOrder: number | null; files: RawPackEntry[] }>();
  for (const entry of entries) {
    const { projectKey, examLabel, projectOrder } = parseFolderKeys(entry.path);
    const bucket = buckets.get(projectKey);
    if (bucket) bucket.files.push(entry);
    else buckets.set(projectKey, { examLabel, projectOrder, files: [entry] });
  }

  const starters = [...buckets.values()].flatMap((bucket) => {
    const split = splitQuestionFiles(bucket.files);
    if (split.starters.length === 0) warnings.push(say(`Không có tệp dự án đi kèm câu hỏi: ${bucket.files[0].path}`, `No project file next to the questions: ${bucket.files[0].path}`));
    const pairs = pairQuestionFiles(split.starters, split.questions, bucket.projectOrder);
    const used = new Set(pairs.map((pair) => pair.question));
    if (split.starters.length > 0) {
      for (const extra of split.questions) if (!used.has(extra)) warnings.push(say(`Tệp câu hỏi chưa dùng tới: ${extra.path}`, `Question file not used: ${extra.path}`));
    }
    for (const { starter, question, fallback } of pairs) {
      if (fallback) warnings.push(say(`${starter.path} dùng chung tệp câu hỏi ${question!.name}`, `${starter.path} uses the shared question file ${question!.name}`));
      else if (!question && split.questions.length > 0) warnings.push(say(`Không có tệp câu hỏi khớp với: ${starter.path}`, `No question file matches: ${starter.path}`));
    }
    return pairs.map(({ starter, question }) => ({
      starter,
      examLabel: bucket.examLabel,
      order: split.starters.length > 1 ? projectNumberIn(foldName(starter.name)) : bucket.projectOrder ?? projectNumberIn(foldName(starter.name)),
      question,
    }));
  });

  const stamp = Date.now().toString(36);
  const packs: ImportedMosPack[] = [];
  for (const track of ['word', 'excel', 'powerpoint'] as const) {
    const mine = starters
      .filter(({ starter }) => trackOfFile(starter.name) === track)
      .sort((a, b) => a.examLabel.localeCompare(b.examLabel, undefined, { numeric: true })
        || (a.order ?? Infinity) - (b.order ?? Infinity)
        || a.starter.path.localeCompare(b.starter.path, undefined, { numeric: true }));
    const paths = mine.map(({ starter }) => starter.path);
    const hints = [packName, ...paths];
    const level = detectLevelFromPath(hints, defaults.level);
    const groupMap = new Map<string, MosProject[]>();
    for (const [index, { starter, examLabel, question, order: numbered }] of mine.entries()) {
      const inExam = groupMap.get(examLabel) ?? [];
      const order = numbered ?? inExam.length + 1;
      let content: FileContent;
      try {
        content = await convertStarterEntry(starter, track);
      } catch {
        warnings.push(say(`Bỏ qua tệp lỗi định dạng: ${starter.path}`, `Skipped a damaged file: ${starter.path}`));
        continue;
      }
      const parsed = await readQuestions(question, order, warnings, lang);
      inExam.push(buildImportedProject({
        id: `imported-${track}-${stamp}-${index + 1}`,
        track,
        level,
        order,
        examLabel,
        projectLabel: `Project ${order}`,
        fileName: starter.name,
        scenario: parsed.scenario,
        items: parsed.tasks,
        starter: content,
      }));
      groupMap.set(examLabel, inExam);
    }
    if (groupMap.size === 0) continue;
    const groups = [...groupMap.entries()].map(([label, projects], index) => ({ id: `${stamp}-${track}-g${index + 1}`, label, projects }));
    packs.push({
      id: `pack-${stamp}-${track}`,
      name: packName,
      track,
      version: detectVersionFromPath(hints, defaults.version),
      level,
      groups,
      projects: groups.flatMap((group) => group.projects),
      warnings: [],
    });
  }

  if (packs.length === 0) {
    throw new MosImportError(`${say('Không tìm thấy dự án MOS phù hợp (.docx / .xlsx / .pptx) trong tệp hoặc thư mục đã chọn.', 'No usable MOS project (.docx / .xlsx / .pptx) was found in the selected files or folder.')}${warnings.length ? ` ${warnings[0]}` : ''}`);
  }
  packs.sort((a, b) => b.projects.length - a.projects.length);
  packs[0].warnings = warnings;
  return packs;
}
