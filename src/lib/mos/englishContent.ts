import type { MosTask, MosTaskSolution, MosTrackId } from './types';

const SHARED_PHRASES: Record<string, string> = {
  'Đề nhập ngoài': 'Imported exam',
  'Chèn chú thích cuối': 'Insert Endnote',
  'Chèn chú thích': 'Insert Footnote',
  'Chèn danh mục hình': 'Insert Table of Figures',
  'Chèn chỉ mục': 'Insert Index',
  'Chèn nhãn': 'Insert Caption',
  'Đánh dấu mục': 'Mark Entry',
  'Quản lý nguồn': 'Manage Sources',
  'Kiểu trích dẫn': 'Citation Style',
  'Mục lục tự động 1': 'Automatic Table 1',
  'Mục lục': 'Table of Contents',
  'Thư mục': 'Bibliography',
  'Bộ kiểu tài liệu': 'Style Set',
  'Bộ kiểu': 'Style Set',
  'Giãn đoạn': 'Paragraph Spacing',
  'Giãn dòng': 'Line Spacing',
  'Viền trang': 'Page Borders',
  'Màu trang': 'Page Color',
  'Màu tô sáng chữ': 'Text Highlight Color',
  'Hình mờ bản quyền': 'Copyright Watermark',
  'Hình mờ': 'Watermark',
  'Thông tin mô tả': 'Properties',
  'Thông tin': 'Info',
  'Từ khoá': 'Keywords',
  'Danh sách việc cần làm': 'Task List',
  'Danh sách đánh số': 'Numbered List',
  'Đánh số': 'Numbering',
  'Dấu đầu dòng': 'Bullets',
  'Dấu trang': 'Bookmark',
  'Chữ hoa lớn': 'Drop Cap',
  'Hộp thoại Đoạn văn': 'Paragraph dialog',
  'Đoạn văn': 'Paragraph dialog',
  'Giữ cùng trang với đoạn sau': 'Keep with next',
  'Giữ với đoạn sau': 'Keep with next',
  'Sang trang trước đoạn này': 'Page break before',
  'Sang trang trước đoạn': 'Page break before',
  'Trang đầu khác': 'Different first page',
  'Trang chẵn/lẻ khác nhau': 'Different odd and even pages',
  'Chẵn/lẻ khác nhau': 'Different odd and even pages',
  'Kiểu số trang: La Mã': 'Number format: Roman',
  'Định dạng số trang La Mã': 'Number format: Roman',
  'Bắt đầu từ': 'Start at',
  'Đầu/chân trang': 'Header & Footer',
  'Đầu trang & Chân trang': 'Header & Footer',
  'Chân trang': 'Footer',
  'Đối xứng': 'Mirrored',
  'Số dòng': 'Line Numbers',
  'Liên tục': 'Continuous',
  'Ngắt từ': 'Hyphenation',
  'Ngắt': 'Breaks',
  'Tự động': 'Automatic',
  'Trang bìa': 'Cover Page',
  'Bảng': 'Table',
  'Trích dẫn': 'Quote',
  'Đường kẻ': 'Horizontal Line',
  'Hộp chữ': 'Text Box',
  'Công thức': 'Equation',
  'Liên kết': 'Link',
  'Chỉ số dưới': 'Subscript',
  'Căn giữa': 'Center',
  'Căn đều': 'Justify',
  'Nghiêng': 'Italic',
  'Đậm': 'Bold',
  'Kiểu': 'Styles',
  'Thay thế': 'Replace',
  'Hướng': 'Orientation',
  'Ngang': 'Landscape',
  'Hẹp': 'Narrow',
  'Lề': 'Margins',
  'Hai cột': 'Two Columns',
  'Ba cột': 'Three Columns',
  'Cột': 'Columns',
  'Khổ': 'Size',
  'Gọn': 'Compact',
  'Khít': 'Tight',
  'Màu': 'Colors',
  'Phông': 'Fonts',
  'Hiệu ứng': 'Effects',
  'Chủ đề': 'Themes',
  'Trang chủ': 'Home',
  'Tham chiếu': 'References',
  'Bố cục': 'Layout',
  'Thiết kế': 'Design',
  'Chèn': 'Insert',
  'Xem lại': 'Review',
  'Tệp': 'File',
  'Bình luận mới': 'New Comment',
  'Khoá': 'Lock',
  'bật': 'turn on',
  'trang': 'page',
  'Trang': 'Page',
};

const SLIDE_PHRASES: Record<string, string> = {
  'Khung Ghi chú dưới Slide': 'Notes pane under Slide',
  'Khung Ghi chú (Notes) Slide': 'Notes pane of Slide',
  'Khung Ghi chú ở Slide': 'Notes pane of Slide',
  'khung Ghi chú diễn giả bên dưới': 'the speaker notes pane below',
  'Kéo thả hình thu nhỏ': 'Drag the thumbnail of',
  'lên vị trí số 2 ở cột bên trái': 'to position 2 in the left pane',
  'xuống sau Slide 4 ở cột bên trái': 'below Slide 4 in the left pane',
  'bấm phím Delete hoặc chuột phải': 'press Delete or right-click',
  'sửa khung nội dung hoặc': 'edit the content box or',
  'Xoá trang chiếu': 'Delete Slide',
  'Chọn đối tượng trên': 'Select an object on',
  'Chọn đối tượng': 'Select an object',
  'Chọn trang': 'Select the slide',
  'chọn hiệu ứng': 'choose an effect',
  'Slide cuối': 'the last slide',
  'Chọn': 'Select',
  'Trang mới': 'New Slide',
  'Trang đầu': 'Home',
  'Tính năng': 'Features',
  'Hai nội dung': 'Two Content',
  'So sánh': 'Comparison',
  'Tiêu đề mục': 'Section Header',
  'Bài chiếu tùy biến': 'Custom Slide Show',
  'Bản cái ghi chú': 'Notes Master',
  'Bản cái phát tay': 'Handout Master',
  'Bố cục gốc': 'Slide Master',
  'trang/tờ': 'slides per page',
  'Bắt đầu: Cùng trước đó': 'Start: With Previous',
  'Sau trước đó': 'After Previous',
  'Sau trước': 'After Previous',
  'Biến đổi': 'Morph',
  'Thu phóng': 'Zoom',
  'Che phủ': 'Cover',
  'Mở ra': 'Uncover',
  'Tiết lộ': 'Reveal',
  'Mờ dần': 'Fade',
  'Đẩy': 'Push',
  'Lau': 'Wipe',
  'Tách': 'Split',
  'Biểu đồ': 'Chart',
  'Cột': 'Column',
  'Hình dạng': 'Shapes',
  'Phần': 'Section',
  'Thêm phần': 'Add Section',
  'Thời lượng': 'Duration',
  'ô “Sau:”': 'the “After” box',
  '(giây)': '(seconds)',
  'Áp dụng tất cả': 'Apply To All',
  'Chuyển tiếp': 'Transitions',
  'Hoạt hình': 'Animations',
  'Thiết lập trình chiếu': 'Set Up Slide Show',
  'Lặp liên tục đến khi bấm Esc': 'Loop continuously until Esc',
  'Lặp': 'Loop',
  'Trình chiếu': 'Slide Show',
  'Kích cỡ': 'Slide Size',
  'Chuẩn': 'Standard',
  'Định dạng nền': 'Format Background',
  'Định dạng Nền': 'Format Background',
  'Ẩn slide': 'Hide Slide',
  'Ẩn Slide': 'Hide Slide',
  'Chuột phải': 'Right-click',
  'Ghi chú': 'Notes',
  'Nhận xét mới': 'New Comment',
  'Xem': 'View',
  'hoặc': 'or',
};

const SHEET_PHRASES: Record<string, string> = {
  'rồi kéo xuống': 'then fill down to',
  'rồi sao chép xuống': 'then copy down to',
  'Nhấp đúp tab Sheet': 'Double-click the sheet tab',
  'Nhấp đúp thẻ Sheet1 ở dưới cùng': 'Double-click the Sheet1 tab at the bottom',
  'Nhấp đúp thẻ': 'Double-click the tab',
  'Nút + thêm Sheet': 'The + button (add a sheet)',
  'Nút + ở thanh trang tính phía dưới': 'The + button on the sheet bar at the bottom',
  'Nút + ở thanh trang tính': 'The + button on the sheet bar',
  'đổi tên thành': 'rename to',
  'Đổi tên tab': 'Rename the sheet tab',
  'gõ': 'type',
  'Trang TongHop6Thang': 'Sheet TongHop6Thang',
  'Gộp & Căn giữa': 'Merge & Center',
  'Gộp ô': 'Merge Cells',
  'Khổ Dọc (đổi sang Khổ Ngang)': 'Portrait (switch to Landscape)',
  'Khổ Ngang': 'Landscape',
  'Co giãn để vừa': 'Scale to Fit',
  'Vừa 1 trang': 'Fit to 1 page',
  'Lưới ô': 'Gridlines',
  'Cố định 2 dòng đầu': 'Freeze the top 2 rows',
  'Cố định cột đầu tiên': 'Freeze First Column',
  'Cố định tại vị trí con trỏ': 'Freeze at the active cell',
  'Cố định': 'Freeze Panes',
  '(tại B3)': '(at B3)',
  'Chọn': 'Select',
  'Thư viện (fx)': 'Function Library (fx)',
  'kèm đối số': 'with the argument',
  'Chuẩn MO': 'MO',
  'Định dạng số': 'Number Format',
  'Ô ': 'Cell ',
};

const PHRASES: Record<MosTrackId, Array<[string, string]>> = {
  word: orderPhrases(SHARED_PHRASES),
  powerpoint: orderPhrases({ ...SHARED_PHRASES, ...SLIDE_PHRASES }),
  excel: orderPhrases({ ...SHARED_PHRASES, ...SHEET_PHRASES }),
};

function orderPhrases(phrases: Record<string, string>): Array<[string, string]> {
  return Object.entries(phrases).sort((a, b) => b[0].length - a[0].length);
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function dropRepeatedName(value: string): string {
  return value.replace(/([A-Za-z][A-Za-z& ]*[A-Za-z]) \(([A-Za-z][A-Za-z& ]*)\)/g, (whole, name: string, repeated: string) => (
    name.toLowerCase().replace(/s\b/g, '').endsWith(repeated.toLowerCase().replace(/s\b/g, '')) ? name : whole
  ));
}

export function ribbonPathToEnglish(path: string, track: MosTrackId): string {
  const phrases = PHRASES[track];
  const lookup = new Map(phrases);
  const pattern = new RegExp(`(?<![\\p{L}“])(?:${phrases.map(([vi]) => escapePattern(vi)).join('|')})(?![\\p{L}])|“[^”]*”|"[^"]*"`, 'gu');
  const spaced = path.replace(/Ô (?=[A-Z]+\d)/g, 'Cell ');
  return dropRepeatedName(dropRepeatedName(spaced.replace(pattern, (match) => lookup.get(match) ?? match)));
}

type LocalisedTask = Pick<MosTask, 'title' | 'titleEn' | 'instruction' | 'instructionEn' | 'ribbonPath' | 'ribbonPathEn' | 'hint' | 'hintEn'>;

export function taskRibbonPathEn(task: LocalisedTask, track: MosTrackId): string {
  return task.ribbonPathEn ?? ribbonPathToEnglish(task.ribbonPath, track);
}

export function taskHintEn(task: LocalisedTask, track: MosTrackId): string {
  return task.hintEn ?? `Go to ${taskRibbonPathEn(task, track)}. ${task.instructionEn ?? task.instruction}`;
}

export function solutionEn(task: LocalisedTask, track: MosTrackId, fileName: string | undefined, solution: MosTaskSolution): MosTaskSolution {
  const ribbonPath = taskRibbonPathEn(task, track);
  return {
    ribbonPath,
    steps: [
      fileName ? `Work in “${fileName}” in the editor above.` : 'Work in the project file in the editor above.',
      ...ribbonPath.split(' · ').map((part) => `Go to ${part.trim()}.`),
      task.instructionEn ?? task.instruction,
      ...(solution.formulaOrValue ? [`Use this value exactly: ${solution.formulaOrValue}`] : []),
    ],
    formulaOrValue: solution.formulaOrValue,
    shortcut: solution.shortcut?.replace('khoá địa chỉ tuyệt đối $', 'lock an absolute reference with $').replace('chỉ tại F9', 'F9 only'),
    verifyTip: `Confirm that the file now shows this result: ${task.titleEn ?? task.title}.`,
  };
}

export function gradeDetailEn(
  grade: { passed: boolean; manual?: boolean; detailEn?: string },
  task: Pick<MosTask, 'title' | 'titleEn' | 'instruction' | 'instructionEn'>,
): string {
  if (grade.detailEn) return grade.detailEn;
  if (grade.manual) return 'This task cannot be graded automatically. Compare your file with the exam instructions.';
  return grade.passed
    ? `Correct: ${task.titleEn ?? task.title}.`
    : `Not correct yet. Required: ${task.instructionEn ?? task.instruction}`;
}

export const DIFFICULTY_EN: Record<string, string> = { 'Cơ bản': 'Basic', 'Trung bình': 'Intermediate', 'Nâng cao': 'Advanced' };
