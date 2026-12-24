import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as lib from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { buildMediaTextResult, mediaTextRows, mediaTextTable, readPdfLines, type MediaPage, type MediaTextLine } from '../src/lib/mediaConversion';
import type { PageRule } from '../src/lib/mediaConversionTables';

type Mode = 'full' | 'head' | 'sides' | 'none';
type TableOptions = { x?: number; y?: number; pad?: number; gap?: number; align?: 'top' | 'middle' | 'bottom'; ruled?: number[]; right?: number[] };
const [SIZE, LEAD, LETTER] = [10, 12, 5];
const wide = (text: string) => text.length * LETTER;
const line = (text: string, x: number, y: number): MediaTextLine => ({ text, x, y, width: wide(text), height: SIZE });
const across = (x0: number, x1: number, y: number): PageRule => ({ x0, x1, y0: y, y1: y });
const down = (x: number, y0: number, y1: number): PageRule => ({ x0: x, x1: x, y0, y1 });

function wrap(text: string, width: number): string[] {
  const lines = [''];
  for (const word of text.split(' ')) {
    const last = lines[lines.length - 1];
    if (last && wide(`${last} ${word}`) > width) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

function drawn(cells: string[][], widths: number[], mode: Mode, { x = 40, y = 40, pad = 4, gap = 6, align = 'top', ruled = [], right = [] }: TableOptions = {}): { lines: MediaTextLine[]; rules: PageRule[] } {
  const edges = widths.reduce((all, width) => [...all, all[all.length - 1] + width], [x]);
  const tops = [y];
  const lines: MediaTextLine[] = [];
  for (const [index, row] of cells.entries()) {
    const wrapped = row.map((text, column) => text ? wrap(text, widths[column] - pad * 2) : []);
    const count = Math.max(...wrapped.map((entry) => entry.length));
    const top = tops[index] + gap / 2;
    for (const [column, entry] of wrapped.entries()) for (const [position, text] of entry.entries()) {
      const spare = (count - entry.length) * LEAD * { top: 0, middle: 0.5, bottom: 1 }[align];
      lines.push(line(text, right.includes(column) && index ? edges[column + 1] - pad - wide(text) : edges[column] + pad, top + spare + position * LEAD));
    }
    tops.push(top + count * LEAD + gap / 2);
  }
  const bottom = tops[tops.length - 1];
  const levels = { full: tops, head: [tops[0], tops[1], bottom], sides: [tops[0], bottom], none: [] }[mode];
  const rules = mode === 'none' ? [] : [...new Set([...levels, ...ruled.map((index) => tops[index])])].map((at) => across(x, edges[edges.length - 1], at)).concat(edges.map((edge) => down(edge, y, bottom)));
  return { lines, rules };
}

const table = (cells: string[][], widths: number[], mode: Mode, options?: TableOptions) => { const { lines, rules } = drawn(cells, widths, mode, options); return mediaTextTable(lines, rules); };
const HEAD = ['STT', 'Tên hàng', 'SL', 'Tiền'];
const ITEMS = [HEAD, ['1', 'Giấy A4', '2', '1.500.000'], ['2', 'Mực in', '3', '2.300.000'], ['3', 'Bút bi', '10', '40.000']];
const WIDTHS = [34, 170, 40, 54];
const LONG = 'Thi công móng bê tông cốt thép mác 250 cho trạm biến áp theo bản vẽ thiết kế đã được duyệt';

test('rows without a line between them stay separate records and amounts are never glued', () => {
  for (const count of [3, 4]) for (const mode of ['full', 'head', 'sides'] as const) assert.deepEqual(table(ITEMS.slice(0, count), WIDTHS, mode, { right: [2, 3] }), ITEMS.slice(0, count), `${mode} ${count}`);
  const cash = [['Ngày', 'Diễn giải', 'Thu', 'Chi'], ['01/12', 'Bán hàng', '500.000', ''], ['02/12', 'Mua giấy', '', '120.000'], ['03/12', 'Trả điện', '', '300.000'], ['04/12', 'Bán hàng', '700.000', ''], ['05/12', 'Mua mực', '', '90.000']];
  for (const mode of ['head', 'sides'] as const) assert.deepEqual(table(cash, [50, 150, 60, 60], mode), cash, mode);
  const bank = [['Ngày', 'Nội dung', 'Số tiền'], ['01/12', 'CK tiền hàng', '500.000'], ['', 'Mã GD 778899', ''], ['02/12', 'Phí', '1.100'], ['', 'Mã GD 112233', '']];
  assert.deepEqual(table(bank, [50, 160, 60], 'head'), bank);
  const lowercase = [['Tên hàng', 'Tiền'], ['giấy in khổ a4 loại dày trắng', '1.500.000'], ['mực in', '2.300.000'], ['bút bi', ''], ['thước kẻ', '']];
  assert.deepEqual(table(lowercase, [156, 60], 'head'), lowercase);
});

test('group and subtotal rows of an unruled table body keep their own row', () => {
  const rows = [['STT', 'Nội dung', 'SL', 'Tiền'], ['I', 'PHẦN XÂY DỰNG', '', ''], ['1', 'Đào đất', '10', '100'], ['2', 'Bê tông', '30', '300'], ['II', 'PHẦN ĐIỆN', '', ''], ['1', 'Lắp tủ', '5', '500'], ['', 'Cộng', '', '1500'], ['', 'Tổng cộng', '', '1620']];
  assert.deepEqual(table(rows, WIDTHS, 'head'), rows);
  assert.deepEqual(table(rows, WIDTHS, 'head', { ruled: [6, 7] }), rows);
  const plain = [['Hạng mục', 'Giá trị'], ['PHẦN ĐIỆN', ''], ['Kéo dây', '400'], ['PHẦN NƯỚC', ''], ['Lắp ống', '500']];
  assert.deepEqual(table(plain, [140, 60], 'head', { ruled: [4] }), plain);
});

test('wrapped descriptions rejoin their record whatever the vertical alignment', () => {
  const rows = [['STT', 'Hạng mục', 'ĐVT', 'Tiền'], ['1', LONG, 'm3', '125.500'], ['2', 'Kéo dây', 'm', '1.200'], ['3', 'Lắp đặt tủ điện hạ thế 400A kèm phụ kiện đấu nối đầy đủ', 'tủ', '2.000'], ['4', 'Thí nghiệm', 'lần', '1.000']];
  for (const align of ['top', 'middle', 'bottom'] as const) for (const mode of ['full', 'head', 'sides'] as const) for (const gap of [0, 6]) {
    assert.deepEqual(table(rows, [34, 170, 40, 54], mode, { align, gap, right: [3] }), rows, `${align} ${mode} ${gap}`);
  }
});

test('tables next to each other and notes next to a table share their rows', async () => {
  const left = [['Bên A', 'Công ty Một'], ['MST', '0101'], ['ĐT', '091'], ['Đ/c', 'Hà Nội']];
  const right = [['Bên B', 'Công ty Hai'], ['MST', '0202'], ['ĐT', '092'], ['Đ/c', 'Huế']];
  const both = (second: string[][], options: TableOptions) => { const [a, b] = [drawn(left, [50, 90], 'full'), drawn(second, [50, 90], 'full', { x: 300, ...options })]; return { lines: [...a.lines, ...b.lines], rules: [...a.rules, ...b.rules] }; };
  const joined = left.map((row, index) => [...row, ...right[index]]);
  const same = both(right, {});
  assert.deepEqual(mediaTextRows([...same.lines, line('Cảm ơn', 40, 160)], same.rules), [...joined, ['Cảm ơn']]);
  const shorter = both(right.slice(0, 2), {});
  assert.deepEqual(mediaTextTable(shorter.lines, shorter.rules), joined.map((row, index) => index < 2 ? row : [...row.slice(0, 2), '', '']));
  const uneven = both(right, { y: 47, gap: 19 });
  assert.deepEqual(mediaTextTable(uneven.lines, uneven.rules), [...left, ...right]);

  const goods = [['Tên', 'SL', 'Giá'], ['Ống', '2', '10'], ['Dây', '3', '20'], ['Cột', '4', '30']];
  const { lines, rules } = drawn(goods, [60, 60, 60], 'full', { x: 150 });
  const noted = [...lines, ...goods.map((_, index) => line(`Ghi chú ${index + 1}`, 40, 43 + index * 18))];
  const expected = goods.map((row, index) => [`Ghi chú ${index + 1}`, ...row]);
  assert.deepEqual(mediaTextTable(noted, rules), expected);
  const { files } = await buildMediaTextResult([{ width: 600, height: 800, lines: noted, rules }], 'docx', 't');
  const { default: JSZip } = await import('jszip');
  const xml = await (await JSZip.loadAsync(await files[0].blob.arrayBuffer())).file('word/document.xml')!.async('string');
  assert.deepEqual([xml.match(/<w:tbl>/g)?.length, xml.match(/<w:tr>/g)?.length, xml.match(/<w:tc>/g)?.length], [1, 4, 16]);
});

test('single-letter boxes of a form are read as one value next to their label', () => {
  const digits = drawn([[...'0101234567']], Array<number>(10).fill(18), 'full', { x: 130, gap: 8, pad: 6 });
  const lines = [line('Mã số thuế:', 40, 44), ...digits.lines, line('Họ tên: Nguyễn Văn A', 40, 80)];
  assert.deepEqual(mediaTextRows(lines, digits.rules), [['Mã số thuế:', '0101234567'], ['Họ tên: Nguyễn Văn A']]);
});

test('underlines and strike-throughs in tightly padded cells are not taken for borders', async () => {
  const pdf = await lib.PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const bytes = await readFile(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf', import.meta.url));
  const font = await pdf.embedFont(bytes);
  const page = pdf.addPage([600, 400]);
  const cells = [0, 1, 2].map((row) => [0, 1, 2].map((column) => [`Dòng ${row}${column} chữ dài để xuống`, 'dòng trong ô bảng này']));
  const right = 40 + 3 * 144;
  for (let row = 0; row <= 3; row += 1) page.drawLine({ start: { x: 40, y: 350 - row * 26 }, end: { x: right, y: 350 - row * 26 }, thickness: 0.5 });
  for (let column = 0; column <= 3; column += 1) page.drawLine({ start: { x: 40 + column * 144, y: 350 }, end: { x: 40 + column * 144, y: 272 }, thickness: 0.5 });
  for (const [row, entries] of cells.entries()) for (const [column, texts] of entries.entries()) for (const [index, text] of texts.entries()) {
    const [x, y] = [41 + column * 144, 350 - row * 26 - 10 - index * 12.8];
    page.drawText(text, { x, y, size: 11, font });
    const width = font.widthOfTextAtSize(`${text}${index ? '' : ' '}`, 11);
    if (column) page.drawRectangle({ x, y: y + (column === 1 ? -2 : 2.4), width, height: 0.6, color: lib.rgb(0, 0, 0) });
  }
  const doc = await getDocument({ data: await pdf.save(), useSystemFonts: false, fontExtraProperties: true }).promise;
  const { lines, rules } = await readPdfLines(doc, 1, false, false);
  await doc.loadingTask.destroy();
  assert.deepEqual(mediaTextTable(lines, rules), cells.map((row) => row.map((texts) => texts.join(' '))));
});

test('fully ruled cells with several wrapped lines stay in one row', () => {
  const rows = [['Trách nhiệm', 'Nghĩa vụ', 'Chế tài'], [LONG, 'Nhà thầu phải huy động đủ nhân lực và thiết bị thi công theo đúng tiến độ đã cam kết', 'Tiền phạt được khấu trừ trực tiếp vào đợt thanh toán kế tiếp của hợp đồng'], ['Bên giao thầu bàn giao mặt bằng sạch trước ngày khởi công theo kế hoạch đã duyệt', LONG, 'Hai bên ký biên bản nghiệm thu từng giai đoạn trước khi thi công tiếp'], ['Tổng cộng', '', '12.500.000']];
  for (const count of [2, 3, 4]) assert.deepEqual(table(rows.slice(0, count), [150, 150, 150], 'full'), rows.slice(0, count), String(count));
  const typed = [['Điều khoản cũ', 'Điều khoản mới'], ...[['Bên A giao hàng cho bên B', 'trong vòng 10 ngày kể từ', 'ngày ký hợp đồng này.'], ['Phạt vi phạm là tám phần', 'trăm giá trị phần vi phạm', 'của hợp đồng.']].map((entry) => [entry.join(' '), entry.join(' ')])];
  const lines = [line('Điều khoản cũ', 44, 43), line('Điều khoản mới', 244, 43), ...typed.slice(1).flatMap(([text], row) => (row ? [text.slice(0, 24), text.slice(25, 50), text.slice(51)] : [text.slice(0, 25), text.slice(26, 50), text.slice(51)]).flatMap((part, index) => [line(part, 44, 65 + row * 60 + index * 15), line(part, 244, 65 + row * 60 + index * 15)]))];
  assert.deepEqual(mediaTextTable(lines, [...[40, 60, 120, 180].map((y) => across(40, 440, y)), ...[40, 240, 440].map((x) => down(x, 40, 180))]), typed);
});

const WORDS = 'việc thi công lắp đặt thiết bị điện phải tuân thủ hồ sơ thiết kế và quy trình nghiệm thu đã được chủ đầu tư phê duyệt trước khi bàn giao đưa vào sử dụng'.split(' ');
const paragraph = (seed: number, count: number) => `Đoạn ${seed} ${Array.from({ length: count }, (_, index) => WORDS[(seed * 7 + index * 5) % WORDS.length]).join(' ')}.`;
function column(paragraphs: string[], x: number, y: number, width: number): MediaTextLine[] {
  let at = y;
  return paragraphs.flatMap((text) => {
    const lines = wrap(text, width).map((part, index) => line(part, x, at + index * LEAD));
    at += lines.length * LEAD + 4;
    return lines;
  });
}

test('prose set in two or three columns is read one column after the other', () => {
  const title = line('TIÊU ĐỀ CỦA BÀI VIẾT DÀI', 220, 20);
  const footer = line('Chân trang chạy hết chiều ngang của trang giấy này làm mốc cho các cột chữ phía trên', 40, 760);
  for (const [xs, width] of [[[40, 310], 230], [[40, 220, 400], 160]] as const) {
    const columns = xs.map((x, index) => column([0, 1, 2, 3].map((entry) => paragraph(index * 4 + entry, 20 + (entry + index) % 3 * 6)), x, 60, width));
    const lines = [title, ...columns.flat(), footer].sort((a, b) => a.y - b.y);
    assert.deepEqual(mediaTextRows(lines), [title, ...columns.flat(), footer].map(({ text }) => [text]), String(xs.length));
    const aligned = mediaTextTable(columns.flat().sort((a, b) => a.y - b.y));
    assert.deepEqual(aligned, columns.flat().map(({ text }) => [text]));
  }
});

test('two-column tables, forms and signatures are still read across', () => {
  const form = ['Họ và tên:', 'Ngày sinh:', 'Địa chỉ:', 'Điện thoại:', 'Chức vụ:', 'Đơn vị:', 'Email:', 'Ghi chú:'].map((label, index) => [label, `nội dung trả lời thứ ${index} của mẫu đơn`]);
  assert.deepEqual(table(form, [120, 260], 'none'), form);
  const signatures = [['ĐẠI DIỆN BÊN A', 'ĐẠI DIỆN BÊN B'], ['Giám đốc', 'Phó giám đốc'], ['Nguyễn Văn A', 'Trần Thị B']];
  assert.deepEqual(table(signatures, [250, 250], 'none', { gap: 28 }), signatures);
  const contract = Array.from({ length: 8 }, (_, index) => [paragraph(index, 14 + index % 3 * 9), paragraph(index + 9, 9 + index * 4 % 11)]);
  const { lines } = drawn(contract, [250, 250], 'none', { gap: 10 });
  const read = mediaTextRows(lines);
  assert.deepEqual(read.filter((row) => row[0].startsWith('Đoạn')).map((row) => row.map((text) => text.split(' ')[1])), contract.map((_, index) => [`${index}`, `${index + 9}`]));
});

test('pictures in a column of prose stay with that column', async () => {
  const [left, right] = [0, 1].map((index) => column([0, 1, 2, 3].map((entry) => paragraph(index * 4 + entry, 24)), 40 + index * 270, 60, 230));
  const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' });
  const page: MediaPage = { width: 600, height: 800, lines: [...left, ...right], pictures: [{ x: 320, y: 100, width: 100, height: 20, blob: png }] };
  const { files } = await buildMediaTextResult([page], 'html', 't');
  const html = await files[0].blob.text();
  const at = html.indexOf('<img');
  assert.ok(at > html.indexOf(left[left.length - 1].text) && at > html.indexOf('Đoạn 4') && at < html.indexOf('Đoạn 7'));
});

test('headers of a table without vertical lines stay above their right-aligned numbers', () => {
  const widths = [34, 150, 50, 80, 80];
  const goods = [['STT', 'Tên hàng', 'SL', 'Giá', 'Tiền'], ['1', 'Giấy A4', '10', '75.000', '1.750.000'], ['2', 'Mực in', '2', '450.000', '900.000'], ['3', 'Bút bi', '150', '4.000', '600.000']];
  assert.deepEqual(table(goods, widths, 'none', { right: [2, 3, 4] }), goods);
  const cash = [['Ngày', 'Diễn giải', 'Thu', 'Chi'], ['01/12', 'Bán hàng', '1.500.000', ''], ['02/12', 'Mua giấy', '', '120.000'], ['03/12', 'Bán hàng', '700.000', ''], ['04/12', 'Trả điện', '', '3.300.000']];
  assert.deepEqual(table(cash, [50, 150, 90, 90], 'none', { right: [2, 3] }), cash);
  const unnamed = goods.map((row, index) => index ? row : ['STT', 'Tên hàng', 'SL', '', 'Tiền']);
  assert.deepEqual(table(unnamed, widths, 'none', { right: [2, 3, 4] }), unnamed);
  const unused = [['STT', 'Tên hàng', 'SL', 'Tiền', 'Ghi chú'], ...goods.slice(1).map(([key, name, amount, , total]) => [key, name, amount, total, ''])];
  assert.deepEqual(table(unused, widths, 'none', { right: [2, 3] }), unused);
  const noted = [['Mã', 'SL', 'Tiền', 'Ghi chú'], ['A1', '1', '50.000', ''], ['A2', '2', '1.250.000', 'Mới'], ['A3', '3', '7.000', 'Đạt']];
  assert.deepEqual(table(noted, [50, 50, 90, 90], 'none', { right: [1, 2] }), noted);
  const close = [['Mã', 'Tên', 'Vay', 'Trả'], ['A1', 'Gốc', '911.159.508', '983.611.407'], ['A2', 'Lãi', '5.000', '7.000']];
  assert.deepEqual(table(close, [50, 60, 63, 90], 'none', { right: [2, 3] }), close);
  const once = [['Mã', 'Tên', 'Vay', 'Trả'], ['A1', 'Gốc', '911.159.508', '983.611.407'], ['', 'Ghi sổ', '', ''], ['A2', 'Lãi', '', '7.000'], ['A3', 'Phí', '5.000', '']];
  assert.deepEqual(table(once, [50, 60, 62, 62], 'none', { right: [2, 3] }), once);
});

test('a header spanning several columns stays above its own group without adding a column', () => {
  const lower = [['1', 'Giấy A4', '10', '1.750.000'], ['2', 'Mực in', '2', '900.000'], ['3', 'Bút bi', '150', '600.000']];
  const { lines } = drawn([['', '', 'SL', 'Tiền'], ...lower], [34, 150, 80, 80], 'none', { y: 58, right: [2, 3] });
  const read = mediaTextTable([line('STT', 44, 40), line('Tên hàng', 78, 40), line('Thực hiện', 272, 40), ...lines]);
  assert.deepEqual(read, [['STT', 'Tên hàng', 'Thực hiện', ''], ['', '', 'SL', 'Tiền'], ...lower]);
  const centred = mediaTextTable([line('STT', 44, 40), line('Tên hàng', 78, 40), line('Thực hiện', 282, 40), ...lines]);
  assert.deepEqual(centred, read);
});

test('a description that wraps before a proper noun stays in one record', () => {
  const rows = [['STT', 'Nội dung', 'ĐVT', 'Tiền'], ['1', 'Phí tư vấn giám sát của Công ty Điện lực Hà Nội', 'gói', '125.500'], ['2', 'Kéo dây', 'm', '1.200'], ['3', 'Tiếp khách đoàn kiểm tra tỉnh Quảng Ninh', 'lần', '2.000'], ['', 'Cộng', '', '128.700']];
  for (const align of ['top', 'middle', 'bottom'] as const) for (const mode of ['head', 'sides'] as const) assert.deepEqual(table(rows, [34, 170, 40, 54], mode, { align, right: [3] }), rows, `${align} ${mode}`);
  for (const align of ['top', 'bottom'] as const) assert.deepEqual(table(rows.slice(0, 3), [34, 170, 40, 54], 'head', { align, gap: 0, right: [3] }), rows.slice(0, 3), `${align} without spacing`);
});

test('a title after a full description stays a row of its own', () => {
  const full = 'Thay lọc gió và má phanh xe số 29C';
  for (const title of ['Thiết bị trạm biến áp', 'Phần thu hồi', 'PHẦN ĐIỆN', 'Tổng cộng']) for (const gap of [0, 2, 6]) {
    const rows = [['STT', 'Nội dung', 'ĐVT', 'Tiền'], ['1', full, 'bộ', '125.500'], ['', title, '', ''], ['2', full, 'bộ', '1.200'], ['3', 'Dầu máy', 'lít', '2.000']];
    assert.deepEqual(table(rows, [34, 182, 40, 54], 'head', { gap, right: [3] }), rows, `${title} ${gap}`);
    if (gap || title !== 'Thiết bị trạm biến áp') {
      const wrapping = [...rows, ['4', 'Vệ sinh toàn bộ khu vực thi công sau khi hoàn thành', 'lần', '3.000']];
      assert.deepEqual(table(wrapping, [34, 182, 40, 54], 'head', { gap, right: [3] }), wrapping, `${title} ${gap} next to a wrapped row`);
    }
  }
});
