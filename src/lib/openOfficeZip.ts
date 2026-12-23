const OLE_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function isOleFile(buffer: ArrayBuffer) {
  const header = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, OLE_SIGNATURE.length));
  return OLE_SIGNATURE.every((byte, index) => header[index] === byte);
}

export async function openOfficeZip(buffer: ArrayBuffer) {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(buffer).catch((error) => {
    const password = isOleFile(buffer) || /encrypted/i.test(error instanceof Error ? error.message : '');
    throw new Error(password
      ? 'Tệp Office được đặt mật khẩu hoặc là định dạng cũ đã đổi phần mở rộng. Hãy gỡ mật khẩu hoặc lưu lại từ ứng dụng gốc.'
      : 'Tệp Office bị hỏng, tải về chưa đủ hoặc nội dung không khớp phần mở rộng. Hãy mở và lưu lại từ ứng dụng gốc.', { cause: error });
  });
  const files = Object.values(zip.files);
  if (files.length > 10_000) throw new Error('Tệp Office có quá nhiều thành phần.');
  let total = 0;
  for (const file of files) {
    const entry = file as unknown as { _data?: { uncompressedSize?: number } };
    total += entry._data?.uncompressedSize ?? 0;
    if (total > 200 * 1024 * 1024) throw new Error('Nội dung giải nén của tệp vượt giới hạn 200 MB.');
  }
  return zip;
}

export async function openSpreadsheetPackage(buffer: ArrayBuffer, extension: string) {
  const invalid = () => new Error('Nội dung tệp không khớp với định dạng ' + extension.toUpperCase() + '.');
  if (extension === 'xls') {
    const header = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024));
    const ole = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((byte, i) => header[i] === byte);
    const biff = header[0] === 9 && [0, 2, 4, 8].includes(header[1]);
    if (!ole && !biff && !/<(?:html|table|(?:\w+:)?Workbook)\b/i.test(new TextDecoder().decode(header))) throw invalid();
    return null;
  }
  if (!['xlsx', 'xlsm', 'xlsb', 'ods'].includes(extension)) return null;
  const zip = await openOfficeZip(buffer);
  if (extension === 'ods') {
    if (!zip.file('content.xml') || await zip.file('mimetype')?.async('string') !== 'application/vnd.oasis.opendocument.spreadsheet') throw invalid();
  } else {
    const suffix = extension === 'xlsb' ? 'bin' : 'xml';
    if (!zip.file('[Content_Types].xml') || !zip.file('xl/workbook.' + suffix) || !zip.file(/^xl\/worksheets\/[^/]+\.(?:xml|bin)$/i).length) throw invalid();
  }
  return zip;
}
