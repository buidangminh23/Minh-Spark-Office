import { withConversionExtension } from './conversionAliases';
import { excelCompatExtension } from './excelCompatFormats';
import { decodeTextFile, isOleContainer } from './importTarget';
import { decodeXmlEntities } from './miniXml';
import { openOfficeZip } from './openOfficeZip';

export type ExcelCompatFile = { name: string; bytes: Uint8Array<ArrayBuffer>; notice?: string };
type Row = [label: string, value: string];

const SECRET = /\b((?:[\w ]*password|pwd|access ?token|client ?secret|account ?key)\s*=\s*)("[^"]*"|'[^']*'|[^;]*)/gi;
const hideSecrets = (text: string) => text.replace(SECRET, (whole, key: string, value: string) => (value.trim() ? `${key}••••••` : whole));
const isZip = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

async function infoWorkbook(sheetName: string, rows: Row[], columns?: { title: string; values: string[] }) {
  const XLSX = await import('xlsx');
  const cells: string[][] = [['Mục', 'Giá trị'], ...rows.filter(([, value]) => value)];
  if (columns?.values.length) cells.push([], [columns.title], ...columns.values.map((value) => [value]));
  const sheet = XLSX.utils.aoa_to_sheet(cells);
  sheet['!cols'] = [{ wch: 32 }, { wch: 90 }];
  cells.forEach(([, value], r) => {
    if (r && value && value.length <= 2000 && /^https?:\/\/\S+$/i.test(value)) sheet[XLSX.utils.encode_cell({ r, c: 1 })].l = { Target: value };
  });
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, sheet, sheetName);
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
}

async function readWebQuery(bytes: Uint8Array) {
  const lines = decodeTextFile(bytes).replace(/^\uFEFF/, '').split(/\r\n?|\n/).map((line) => line.trim());
  const at = lines.findIndex((line) => /^(?:https?|ftp|file):/i.test(line));
  if (at < 0) throw new Error('Tệp IQY không có địa chỉ web để truy vấn.');
  const post = lines[at + 1] ?? '';
  const isOption = (line: string) => /^[A-Za-z]\w*\s*=/.test(line) && !line.includes('&');
  const hasPost = !!post && !isOption(post);
  const options = lines.slice(at + (hasPost ? 2 : 1)).filter(Boolean);
  const rows: Row[] = [
    ['Loại', 'Truy vấn web của Excel (.iqy)'],
    ['Địa chỉ', lines[at]],
    ['Dữ liệu gửi kèm (POST)', hasPost ? hideSecrets(post) : ''],
    ...options.map((line): Row => {
      const split = line.indexOf('=');
      return split > 0 ? [line.slice(0, split).trim(), hideSecrets(line).slice(split + 1).trim()] : [line, ' '];
    }),
  ];
  return infoWorkbook('Truy vấn web', rows);
}

async function readDataConnection(bytes: Uint8Array) {
  const text = decodeTextFile(bytes);
  const element = (name: string) => decodeXmlEntities((new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i').exec(text)?.[1] ?? '').replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim();
  const meta = (name: string) => decodeXmlEntities(new RegExp(`<meta\\s+name=["']?${name}["']?\\s+content=["']([^"']*)`, 'i').exec(text)?.[1] ?? '').trim();
  const connection = element('ConnectionString');
  const type = decodeXmlEntities(/<(?:\w+:)?Connection\b[^>]*?\b(?:\w+:)?Type=["']([^"']*)/i.exec(text)?.[1] ?? '');
  const command = element('CommandText');
  if (!connection && !command && !type) throw new Error('Tệp ODC không có thông tin kết nối dữ liệu.');
  return infoWorkbook('Kết nối dữ liệu', [
    ['Loại', 'Kết nối dữ liệu Office (.odc)'],
    ['Tên', element('title')],
    ['Mô tả', element('Description')],
    ['Kiểu kết nối', type],
    ['Cơ sở dữ liệu', meta('Catalog')],
    ['Bảng', meta('Table')],
    ['Chuỗi kết nối', hideSecrets(connection)],
    ['Kiểu lệnh', element('CommandType')],
    ['Lệnh', command],
  ]);
}

function readLibraryExports(bytes: Uint8Array): { machine: string; names: string[] } {
  const invalid = () => new Error('Tệp XLL không phải thư viện Windows hợp lệ hoặc đã bị hỏng.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    const pe = view.getUint32(0x3c, true);
    if (view.getUint16(0, true) !== 0x5a4d || view.getUint32(pe, true) !== 0x4550) throw invalid();
    const machine = ({ 0x14c: '32 bit (x86)', 0x8664: '64 bit (x64)', 0xaa64: 'ARM64' } as Record<number, string>)[view.getUint16(pe + 4, true)] ?? '';
    const optional = pe + 24;
    const plus = view.getUint16(optional, true) === 0x20b;
    const sections = Array.from({ length: view.getUint16(pe + 6, true) }, (_, index) => {
      const at = optional + view.getUint16(pe + 20, true) + index * 40;
      return { size: Math.max(view.getUint32(at + 8, true), view.getUint32(at + 16, true)), rva: view.getUint32(at + 12, true), raw: view.getUint32(at + 20, true) };
    });
    const offset = (rva: number) => {
      const section = sections.find((item) => rva >= item.rva && rva < item.rva + item.size);
      if (!section) throw invalid();
      return rva - section.rva + section.raw;
    };
    const table = view.getUint32(optional + (plus ? 112 : 96), true);
    if (!table) return { machine, names: [] };
    const directory = offset(table);
    const count = Math.min(view.getUint32(directory + 24, true), 10_000);
    const list = count ? offset(view.getUint32(directory + 32, true)) : 0;
    const names = Array.from({ length: count }, (_, index) => {
      const start = offset(view.getUint32(list + index * 4, true));
      const end = bytes.indexOf(0, start);
      return new TextDecoder('latin1').decode(bytes.subarray(start, Math.min(end < 0 ? bytes.length : end, start + 512)));
    });
    return { machine, names };
  } catch (error) {
    throw error instanceof RangeError ? invalid() : error;
  }
}

async function readAddInLibrary(name: string, bytes: Uint8Array) {
  const { machine, names } = readLibraryExports(bytes);
  return infoWorkbook('Phần bổ trợ XLL', [
    ['Loại', 'Phần bổ trợ Excel dạng thư viện Windows (.xll)'],
    ['Tên tệp', name],
    ['Kiến trúc', machine],
    ['Chạy trong Office 23', 'Không. Mã máy trong tệp chỉ chạy được bên trong Microsoft Excel.'],
  ], { title: 'Hàm thư viện xuất ra', values: names });
}

async function readPackage(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<ExcelCompatFile> {
  const zip = await openOfficeZip(bytes.slice().buffer);
  const types = await zip.file('[Content_Types].xml')?.async('string') ?? '';
  if (zip.file('xl/workbook.bin')) return { name: withConversionExtension(name, 'xlsb'), bytes };
  if (!zip.file('xl/workbook.xml')) {
    if ((await zip.file('mimetype')?.async('string'))?.startsWith('application/vnd.oasis.opendocument.spreadsheet')) return { name: withConversionExtension(name, 'ods'), bytes };
    throw new Error('Tệp không chứa bảng tính Excel hợp lệ.');
  }
  const plain = types
    .replace(/application\/vnd\.ms-excel\.(?:addin|template)\.macroEnabled\.main\+xml/g, 'application/vnd.ms-excel.sheet.macroEnabled.main+xml')
    .replace('spreadsheetml.template.main+xml', 'spreadsheetml.sheet.main+xml');
  const extension = plain.includes('sheet.macroEnabled.main+xml') ? 'xlsm' : 'xlsx';
  if (plain === types) return { name: withConversionExtension(name, extension), bytes };
  zip.file('[Content_Types].xml', plain);
  return { name: withConversionExtension(name, extension), bytes: new Uint8Array(await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })) };
}

async function isWorkspaceList(bytes: Uint8Array) {
  let stream: ArrayLike<number> = bytes;
  if (isOleContainer(bytes)) {
    const { read } = await import('cfb');
    stream = read(bytes, { type: 'array' }).FileIndex.find((entry) => entry.type === 2 && /^(?:book|workbook)$/i.test(entry.name))?.content ?? [];
  }
  return stream[0] === 9 && stream[1] === 8 && stream[6] === 0 && stream[7] === 1;
}

export async function resolveExcelCompat(name: string, source: Uint8Array): Promise<ExcelCompatFile> {
  const bytes = new Uint8Array(source);
  const extension = excelCompatExtension(name);
  if (!extension) return { name, bytes };
  if (!bytes.length) throw new Error('Tệp trống, không có dữ liệu để mở.');
  const sheet = withConversionExtension(name, 'xlsx');
  if (extension === 'iqy') return { name: sheet, bytes: await readWebQuery(bytes), notice: 'Đã mở thông tin truy vấn web. Office 23 không tự tải dữ liệu từ địa chỉ trong tệp.' };
  if (extension === 'odc') return { name: sheet, bytes: await readDataConnection(bytes), notice: 'Đã mở thông tin kết nối. Office 23 không tự kết nối tới nguồn dữ liệu trong tệp.' };
  if (extension === 'xll') return { name: sheet, bytes: await readAddInLibrary(name, bytes), notice: 'Đã mở thông tin phần bổ trợ. Tệp XLL chỉ chạy được trong Microsoft Excel.' };
  if (isZip(bytes)) return readPackage(name, bytes);
  if (await isWorkspaceList(bytes)) throw new Error('Tệp XLW này chỉ ghi danh sách các sổ làm việc, không chứa dữ liệu. Hãy mở trực tiếp từng tệp Excel.');
  if (!isOleContainer(bytes) && bytes[0] !== 9) {
    const text = decodeTextFile(bytes);
    if (/<frameset\b|<x:WorksheetSource\b/i.test(text) && !/<table\b/i.test(text)) throw new Error('Tệp HTML này chỉ là trang khung. Dữ liệu nằm trong thư mục "_files" đi kèm; hãy mở tệp sheet001.htm trong thư mục đó hoặc lưu lại dạng XLSX.');
  }
  return { name: withConversionExtension(name, 'xls'), bytes };
}
