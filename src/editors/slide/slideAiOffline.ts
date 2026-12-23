import type { SlideElement } from '../../lib/slideTypes';
import { updateTextLinks } from '../../lib/slideTextLinks';

export const DICTIONARY: Record<string, string> = {
  'bài thuyết trình': 'presentation',
  'kế hoạch': 'action plan',
  'mục tiêu': 'objectives',
  'chiến lược': 'strategy',
  'giới thiệu': 'introduction',
  'tổng quan': 'overview',
  'nội dung chính': 'agenda',
  'kết luận': 'conclusion',
  'thảo luận': 'discussion & qa',
  'lộ trình': 'roadmap',
  'báo cáo': 'report',
  'tiến độ': 'progress',
  'doanh thu': 'revenue',
  'chi phí': 'costs',
  'lợi nhuận': 'profit',
  'tăng trưởng': 'growth',
  'thị trường': 'market share',
  'khách hàng': 'customers',
  'đối tác': 'partners',
  'sản phẩm': 'products',
  'dịch vụ': 'services',
  'giải pháp': 'solutions',
  'thách thức': 'challenges',
  'cơ hội': 'opportunities',
  'hiện trạng': 'current state',
  'tương lai': 'future vision',
  'cảm ơn quý vị đã lắng nghe': 'thank you for your attention',
  'người trình bày': 'presenter',
  'ngân sách': 'budget',
  'dự báo': 'forecast',
  'hiệu quả': 'efficiency',
  'chuyển đổi số': 'digital transformation',
  'tối ưu hóa': 'optimization',
};

export const REVERSE_DICTIONARY: Record<string, string> = Object.fromEntries(Object.entries(DICTIONARY).map(([vi, en]) => [en, vi]));

export type TranslateDirection = 'vi-en' | 'en-vi';

const WORD_EDGE_BEFORE = '(?<![\\p{L}\\p{N}])';
const WORD_EDGE_AFTER = '(?![\\p{L}\\p{N}])';

function escapeRegExp(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const patterns = new Map<TranslateDirection, RegExp>();

function patternFor(direction: TranslateDirection, dict: Record<string, string>) {
  let pattern = patterns.get(direction);
  if (!pattern) {
    const keys = Object.keys(dict).sort((a, b) => b.length - a.length).map(escapeRegExp);
    pattern = new RegExp(`${WORD_EDGE_BEFORE}(${keys.join('|')})${WORD_EDGE_AFTER}`, 'giu');
    patterns.set(direction, pattern);
  }
  return pattern;
}

export function translateText(source: string, direction: TranslateDirection): string {
  const dict = direction === 'vi-en' ? DICTIONARY : REVERSE_DICTIONARY;
  const pattern = patternFor(direction, dict);
  return source.normalize('NFC').replace(pattern, (match) => {
    const value = dict[match.toLowerCase()];
    if (value === undefined) return match;
    if (match === match.toUpperCase()) return value.toUpperCase();
    if (match[0] === match[0].toUpperCase()) return value.charAt(0).toUpperCase() + value.slice(1);
    return value;
  });
}

export function translateElement(el: SlideElement, direction: TranslateDirection): SlideElement {
  const next = { ...el };
  if (el.text) {
    next.text = translateText(el.text, direction);
    if (el.textLinks?.length && next.text !== el.text) next.textLinks = updateTextLinks(el.text, next.text, el.textLinks);
  }
  if (el.chartTitle) next.chartTitle = translateText(el.chartTitle, direction);
  if (el.chartCategories) next.chartCategories = el.chartCategories.map((item) => translateText(item, direction));
  if (el.chartSeries) next.chartSeries = el.chartSeries.map((series) => ({ ...series, name: translateText(series.name, direction) }));
  if (el.tableData) next.tableData = el.tableData.map((row) => row.map((cell) => translateText(cell, direction)));
  if (el.smartArtItems) next.smartArtItems = el.smartArtItems.map((item) => ({ ...item, title: translateText(item.title, direction), desc: translateText(item.desc, direction) }));
  return next;
}

export type ChatIntent = 'bg-dark' | 'bg-white' | 'bg-blue' | 'bg-gradient' | 'bold' | 'center' | 'code' | 'math' | 'chart' | 'lock' | 'theme' | 'unknown';

const hasWord = (text: string, word: string) => new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'u').test(text);

export function parseChatIntent(input: string): ChatIntent {
  const text = input.normalize('NFC').toLowerCase().trim();
  if (!text) return 'unknown';
  const mentionsBackground = hasWord(text, 'nền');
  if (text.includes('gradient')) return 'bg-gradient';
  if (text.includes('dark') || (mentionsBackground && (hasWord(text, 'đen') || hasWord(text, 'tối')))) return 'bg-dark';
  if (text.includes('white') || (mentionsBackground && (hasWord(text, 'trắng') || hasWord(text, 'sáng')))) return 'bg-white';
  if (text.includes('blue') || (mentionsBackground && hasWord(text, 'xanh'))) return 'bg-blue';
  if (text.includes('in đậm') || text.includes('bold')) return 'bold';
  if (text.includes('căn giữa') || text.includes('center')) return 'center';
  if (text.includes('code') || text.includes('mã nguồn')) return 'code';
  if (text.includes('toán') || text.includes('math') || text.includes('công thức')) return 'math';
  if (text.includes('biểu đồ') || text.includes('chart')) return 'chart';
  if (text.includes('khóa') || text.includes('khoá') || text.includes('lock')) return 'lock';
  if (text.includes('theme') || text.includes('chủ đề')) return 'theme';
  return 'unknown';
}

export function planDeckSlides(slideCount: number) {
  return {
    comparison: slideCount >= 5,
    chart: slideCount >= 5,
    roadmap: slideCount >= 8,
    depth: slideCount >= 8,
  };
}
