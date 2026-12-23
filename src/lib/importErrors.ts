import { isChunkLoadError } from './staleChunk';

const VIETNAMESE_TEXT = /[À-ỹ]/;
const CORRUPT_ARCHIVE = /end of central directory|is this a zip file|corrupted zip|zip file|invalid (?:or )?unsupported zip|bad (?:zip|local file)|not a valid zip|unexpected end of|invalid signature|invalid pdf|no pdf header|failed to parse pdf|could not (?:be )?(?:decode|decoded)|cannot be decoded|unsupported image|bad (?:image|png|jpeg)|invalid (?:image|png|jpeg)/i;

export const CORRUPT_FILE_MESSAGE = 'Không đọc được tệp: tệp bị hỏng hoặc không đúng định dạng. Hãy mở bằng ứng dụng gốc, lưu lại rồi thử lại.';
export const GENERIC_OPEN_MESSAGE = 'Không thể mở tệp này. Tệp có thể bị hỏng hoặc không đúng định dạng.';
export const STORAGE_FULL_MESSAGE = 'Chưa tạo được tài liệu mới. Bộ nhớ trên máy có thể đã đầy, hãy giải phóng dung lượng rồi thử lại.';
export const EDITOR_UNREACHABLE_MESSAGE = 'Không tải được trình soạn thảo. Kiểm tra mạng rồi mở lại.';

export function importErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (message && VIETNAMESE_TEXT.test(message)) return message;
  if ((error as { name?: unknown } | null | undefined)?.name === 'QuotaExceededError') return STORAGE_FULL_MESSAGE;
  if (isChunkLoadError(error)) return EDITOR_UNREACHABLE_MESSAGE;
  if (!message.trim()) return GENERIC_OPEN_MESSAGE;
  return CORRUPT_ARCHIVE.test(message) ? CORRUPT_FILE_MESSAGE : GENERIC_OPEN_MESSAGE;
}
