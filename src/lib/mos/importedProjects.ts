import type { FileContent } from '../storage';
import { domainsForTrack } from './grader';
import { includesWords, normaliseText, QUOTE, structureExpectations, type Expectation } from './importedStructure';
import type { MosLevel, MosProject, MosTask, MosTrackId } from './types';

export type ParsedQuestionItem = {
  title: string;
  instruction: string;
  copyTokens: string[];
};

export type ImportedProjectSource = {
  id: string;
  track: MosTrackId;
  level: MosLevel;
  order: number;
  examLabel: string;
  projectLabel: string;
  fileName: string;
  scenario: string;
  items: ParsedQuestionItem[];
  starter: FileContent;
};

const sources = new WeakMap<MosProject, ImportedProjectSource>();

const TYPE_VERB = '(?:type|enter|insert the text|add the text|write|nhập|gõ|ghi|điền)';
const TYPED_TEXT = new RegExp(`^${TYPE_VERB}(?:\\s+(?:the\\s+)?(?:text|word|words|phrase|value|number|nội dung|chữ|từ|cụm từ|văn bản|giá trị|số))?\\s*:?\\s*${QUOTE}\\s*\\.?$`, 'iu');
const CELL = '(?:cell|ô)\\s+\\$?([a-z]{1,3})\\$?(\\d{1,7})';
const TEXT_IN_CELL = new RegExp(`(?:(?:${TYPE_VERB}|and|và)\\s+)?${QUOTE}\\s+(?:in|into|to|vào|tại|ở|trong)\\s+${CELL}`, 'giu');
const CELL_WITH_TEXT = new RegExp(`(?:in|at|tại|ở|trong)\\s+${CELL}\\s*,?\\s*${TYPE_VERB}\\s+${QUOTE}`, 'giu');
const SHEET_RENAME = new RegExp(`^(?:rename|đổi tên)\\s+(?:the\\s+)?(?:active\\s+|current\\s+)?(?:(?:work)?sheet|trang tính)(?:\\s+(?:“[^“”]+”|"[^"]+"|\\w+))?\\s+(?:to|as|thành)\\s+${QUOTE}\\s*\\.?$`, 'iu');
const STRUCTURAL_KEYS = new Set(['type', 'id', 'kind', 'styles', 's']);

function plainHtml(value: string): string {
  if (!/<[a-z!/]/i.test(value)) return value;
  return value
    .replace(/<\/?(?:p|div|h[1-6]|li|ul|ol|table|tr|td|th|br|section|blockquote)(?=[\s/>])[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

function collectText(value: unknown, out: string[]): void {
  if (typeof value === 'string') out.push(plainHtml(value));
  else if (typeof value === 'number') out.push(String(value));
  else if (Array.isArray(value)) {
    if (value.length > 0 && value.every((item) => item && typeof item === 'object' && (item as { type?: unknown }).type === 'text')) {
      out.push(value.map((item) => String((item as { text?: unknown }).text ?? '')).join(''));
      return;
    }
    for (const item of value) collectText(item, out);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) if (!STRUCTURAL_KEYS.has(key)) collectText(item, out);
  }
}

function searchableText(content: FileContent): string {
  const out: string[] = [];
  if (content.kind === 'doc') collectText([content.json, content.page], out);
  if (content.kind === 'sheet') collectText([Object.values(content.workbook.sheets).map((sheet) => [sheet?.name, sheet?.cellData]), content.printSettings?.header, content.printSettings?.footer], out);
  if (content.kind === 'slide') collectText(content.presentation, out);
  return normaliseText(out.join('\n'));
}

function dateSerials(text: string): number[] {
  const [, first, second, third] = /^(\d{1,4})[/-](\d{1,2})[/-](\d{2,4})$/.exec(text) ?? [];
  if (!first) return [];
  const orders = first.length === 4 ? [[first, second, third]] : [[third, first, second], [third, second, first]];
  return orders.flatMap(([year, month, day]) => {
    const fullYear = Number(year) < 100 ? 2000 + Number(year) : Number(year);
    const date = new Date(Date.UTC(fullYear, Number(month) - 1, Number(day)));
    return date.getUTCMonth() === Number(month) - 1 && date.getUTCDate() === Number(day) ? [date.getTime() / 86_400_000 + 25_569] : [];
  });
}

function typedNumbers(token: string): number[] {
  const text = token.trim().replace(/^([-+]?)[$€£¥₫]\s*/, '$1').replace(/\s*(?:₫|đ|vnd)$/i, '');
  const percent = text.endsWith('%');
  const digits = percent ? text.slice(0, -1).trim() : text;
  const readings: string[] = [];
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i.test(digits)) readings.push(digits);
  if (/^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(digits)) readings.push(digits.replaceAll(',', ''));
  if (/^[-+]?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(digits)) readings.push(digits.replaceAll('.', '').replace(',', '.'));
  if (/^[-+]?\d+,\d+$/.test(digits)) readings.push(digits.replace(',', '.'));
  return [...readings.map((reading) => Number(reading) / (percent ? 100 : 1)), ...dateSerials(text)];
}

type SheetCell = { v?: unknown; f?: string } | undefined;

function cellHolds(cell: SheetCell, token: string): boolean {
  if (token.startsWith('=')) return Boolean(cell?.f) && normaliseText(cell!.f!).replace(/\s/g, '') === normaliseText(token).replace(/\s/g, '');
  if (cell?.v === undefined || cell.v === null || cell.v === '') return false;
  if (normaliseText(String(cell.v)) === normaliseText(token)) return true;
  const value = Number(cell.v);
  return Number.isFinite(value) && typedNumbers(token).some((number) => Math.abs(number - value) <= 1e-9 * Math.max(1, Math.abs(number)));
}

const sheetsOf = (content: FileContent) => (content.kind === 'sheet' ? Object.values(content.workbook.sheets).filter(Boolean) : []);
const quoted = (parts: readonly (string | undefined)[]) => parts.find((part) => part !== undefined)!.trim();

function columnIndex(letters: string): number {
  return [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

function cellExpectations(instruction: string): Expectation[] {
  const found: Expectation[] = [];
  const expect = (token: string, letters: string, row: string) => {
    found.push({
      label: `${token} (${letters.toUpperCase()}${row})`,
      met: (content) => sheetsOf(content).some((sheet) => cellHolds(sheet.cellData?.[Number(row) - 1]?.[columnIndex(letters)], token)),
    });
    return ' ';
  };
  const rest = instruction
    .replace(TEXT_IN_CELL, (_, a, b, c, letters, row) => expect(quoted([a, b, c]), letters, row))
    .replace(CELL_WITH_TEXT, (_, letters, row, a, b, c) => expect(quoted([a, b, c]), letters, row));
  return /[\p{L}\p{N}]/u.test(rest.replace(/(?<!\p{L})(?:and|và)(?!\p{L})/giu, ' ')) ? [] : found;
}

function expectationsFor(starter: FileContent, item: ParsedQuestionItem): Expectation[] {
  const instruction = item.instruction.trim();
  const structure = structureExpectations(starter, instruction);
  if (structure.length > 0) return structure;
  if (starter.kind === 'sheet') {
    const cells = cellExpectations(instruction);
    if (cells.length > 0) return cells;
    const renamed = SHEET_RENAME.exec(instruction);
    if (renamed) {
      const name = quoted(renamed.slice(1));
      return [{ label: name, met: (content) => sheetsOf(content).some((sheet) => normaliseText(sheet.name) === normaliseText(name)) }];
    }
  }
  const typed = TYPED_TEXT.exec(instruction);
  if (!typed) return [];
  const token = quoted(typed.slice(1));
  if (starter.kind === 'sheet') {
    return [{ label: token, met: (content) => sheetsOf(content).some((sheet) => Object.values(sheet.cellData ?? {}).some((row) => Object.values(row ?? {}).some((cell) => cellHolds(cell, token)))) }];
  }
  return [{ label: token, met: (content) => includesWords(searchableText(content), token) }];
}

function buildImportedTaskCheck(starter: FileContent, item: ParsedQuestionItem): MosTask['check'] {
  const expected = expectationsFor(starter, item);
  const gradable = expected.length > 0 && !expected.every(({ met }) => met(starter));
  const list = (items: readonly Expectation[]) => items.map(({ label }) => `“${label}”`).join(', ');

  return (content: FileContent) => {
    if (!gradable) {
      return {
        passed: false,
        manual: true,
        detail: 'Câu này máy không tự chấm được. Hãy tự đối chiếu bài làm với đề gốc.',
        detailEn: 'This task cannot be graded automatically. Compare your file with the original exam.',
      };
    }
    const missing = expected.filter(({ met }) => !met(content));
    if (missing.length > 0) return { passed: false, detail: `Chưa tìm thấy nội dung yêu cầu: ${list(missing)}.`, detailEn: `Required text not found: ${list(missing)}.` };
    return { passed: true, detail: `Đã tìm thấy nội dung yêu cầu: ${list(expected)}.`, detailEn: `Required text found: ${list(expected)}.` };
  };
}

export function buildImportedProject(source: ImportedProjectSource): MosProject {
  const { id, track, level, order, examLabel, projectLabel, fileName, scenario, items, starter } = source;
  const trackDomains = domainsForTrack(track);
  const title = `${projectLabel} · ${fileName.replace(/\.[^.]+$/, '')}`;
  const tasks: MosTask<FileContent>[] = items.map((item, idx) => ({
    id: `${id}-t${idx + 1}`,
    domainId: trackDomains[idx % trackDomains.length]?.id ?? trackDomains[0].id,
    title: item.title,
    titleEn: item.title,
    instruction: item.instruction,
    instructionEn: item.instruction,
    copyTokens: item.copyTokens,
    ribbonPath: `Đề nhập ngoài · ${examLabel} / ${projectLabel}`,
    ribbonPathEn: `Imported exam · ${examLabel} / ${projectLabel}`,
    hint: `Thực hiện trực tiếp yêu cầu trên tệp “${fileName}”. Đánh dấu Mark Completed khi hoàn tất.`,
    hintEn: `Carry out the instructions directly in “${fileName}”, then select Mark Completed.`,
    points: 20,
    check: buildImportedTaskCheck(starter, item),
  }));
  const project = {
    id,
    track,
    level,
    kind: starter.kind,
    order,
    title,
    titleEn: title,
    fileName,
    scenario,
    scenarioEn: scenario,
    minutes: 8,
    difficulty: 'Trung bình' as const,
    createStarter: () => structuredClone(starter),
    tasks,
  } as MosProject;
  sources.set(project, source);
  return project;
}

export function importedSourcesFor(projectIds: readonly string[], projects: readonly MosProject[]): ImportedProjectSource[] {
  return projects.flatMap((project) => {
    const source = projectIds.includes(project.id) ? sources.get(project) : undefined;
    return source ? [source] : [];
  });
}
