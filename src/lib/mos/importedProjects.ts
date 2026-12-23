import type { FileContent } from '../storage';
import { domainsForTrack } from './grader';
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

function foldAscii(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim();
}

function extractSearchableContent(content: FileContent): string {
  if (content.kind === 'doc') {
    const raw: unknown = content.json;
    const body = typeof raw === 'string' ? raw.replace(/<[^>]+>/g, ' ') : JSON.stringify(raw);
    return foldAscii(`${body} ${content.page.header} ${content.page.footer} ${content.page.watermark ?? ''} ${JSON.stringify(content.page.properties ?? {})}`);
  }
  if (content.kind === 'sheet') {
    return foldAscii(JSON.stringify(content.workbook.sheets));
  }
  if (content.kind === 'slide') {
    return foldAscii(JSON.stringify(content.presentation));
  }
  return '';
}

function buildImportedTaskCheck(
  starterFingerprint: string,
  starterSearchText: string,
  item: ParsedQuestionItem,
): MosTask['check'] {
  const tokenTargets = item.copyTokens.filter((token) => {
    const folded = foldAscii(token);
    return folded.length >= 3 && !starterSearchText.includes(folded);
  });

  return (content: FileContent) => {
    const currentFingerprint = JSON.stringify(content);
    const modified = currentFingerprint !== starterFingerprint;
    if (tokenTargets.length > 0) {
      const text = extractSearchableContent(content);
      const matched = tokenTargets.filter((token) => text.includes(foldAscii(token)));
      if (matched.length === tokenTargets.length) {
        return { passed: true, detail: `Đã phát hiện nội dung yêu cầu (${matched.join(', ')}).` };
      }
      if (modified && matched.length > 0) {
        return { passed: true, detail: `Đã cập nhật tệp và khớp từ khoá “${matched[0]}”.` };
      }
      return {
        passed: false,
        detail: `Chưa tìm thấy chuỗi yêu cầu: ${tokenTargets.map((t) => `“${t}”`).join(', ')}.`,
      };
    }
    return modified
      ? { passed: true, detail: 'Đã ghi nhận thay đổi trên tệp dự án nhập ngoài (đối chiếu thủ công với đề gốc).' }
      : { passed: false, detail: 'Tệp dự án chưa có thay đổi nào so với bản gốc.' };
  };
}

export function buildImportedProject(source: ImportedProjectSource): MosProject {
  const { id, track, level, order, examLabel, projectLabel, fileName, scenario, items, starter } = source;
  const trackDomains = domainsForTrack(track);
  const starterFingerprint = JSON.stringify(starter);
  const starterSearchText = extractSearchableContent(starter);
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
    hint: `Thực hiện trực tiếp yêu cầu trên tệp “${fileName}”. Đánh dấu Mark Completed khi hoàn tất.`,
    points: 20,
    check: buildImportedTaskCheck(starterFingerprint, starterSearchText, item),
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
