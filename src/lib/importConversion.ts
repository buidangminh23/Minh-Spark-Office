import type { ImportConversion } from './importTarget';
import { withConversionExtension } from './conversionAliases';
import type { ConversionOptions, ConversionResult } from './conversionTypes';

export type ImportConverter = (file: File, target: string, options: ConversionOptions) => Promise<ConversionResult>;

const VIETNAMESE_TEXT = /[À-ỹ]/;

export function importConversionError(fileName: string, conversion: ImportConversion, error: unknown): Error {
  const detail = error instanceof Error && VIETNAMESE_TEXT.test(error.message)
    ? error.message
    : `Hãy mở tệp bằng ứng dụng gốc, lưu lại dạng ${conversion.target.toUpperCase()} rồi thử lại.`;
  return new Error(`Không chuyển được tệp ${conversion.source.toUpperCase()} "${fileName}" sang ${conversion.target.toUpperCase()} để mở. ${detail}`, { cause: error });
}

export function encryptedFileError(error: unknown): Error {
  const unsupported = error instanceof Error && error.message.startsWith('UNSUPPORTED_');
  return new Error(unsupported
    ? 'Tệp dùng kiểu mã hoá chưa được hỗ trợ. Hãy gỡ mật khẩu trong ứng dụng gốc rồi mở lại.'
    : 'Tệp mã hoá bị hỏng hoặc tải về chưa đủ nên không giải mã được. Hãy lấy lại bản gốc rồi mở lại.', { cause: error });
}

export async function convertForImport(fileName: string, bytes: Uint8Array, conversion: ImportConversion, options: ConversionOptions = {}, convert?: ImportConverter): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const run = convert ?? (await import('./fileConversion')).convertFile;
    const source = new File([bytes as BlobPart], withConversionExtension(fileName, conversion.source));
    const result = await run(source, conversion.target, { fidelity: 'editable', ...options });
    const output = result.files[0]?.blob;
    if (result.files.length !== 1 || !output?.size) throw new Error('empty conversion output');
    return new Uint8Array(await output.arrayBuffer());
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw importConversionError(fileName, conversion, error);
  }
}
