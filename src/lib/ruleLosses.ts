export type RuleLosses = { rules: Set<string>; bars: Set<string>; icons: Set<string>; filters: Set<string>; tables: Set<string>; formats: Set<string>; arrows: Set<string> };

export const ruleLosses = (): RuleLosses => ({ rules: new Set(), bars: new Set(), icons: new Set(), filters: new Set(), tables: new Set(), formats: new Set(), arrows: new Set() });

const listed = (places: ReadonlySet<string>) => [...places].slice(0, 5).join(', ') + (places.size > 5 ? '…' : '');

export function lossWarnings({ rules, bars, icons, filters, tables, formats, arrows }: RuleLosses): string[] {
  return [
    rules.size && `Định dạng có điều kiện dùng công thức hoặc kiểu mà định dạng đích không lưu được đã bị bỏ ở: ${listed(rules)}.`,
    formats.size && `Định dạng có điều kiện vẫn được giữ, nhưng định dạng số trong quy tắc không lưu được ở: ${listed(formats)}.`,
    bars.size && `Thanh dữ liệu vẫn được giữ, nhưng màu phần âm, viền, trục và hướng thanh không lưu được ở: ${listed(bars)}.`,
    icons.size && `Bộ biểu tượng tuỳ chỉnh hoặc bộ sao, tam giác, ô vuông không lưu được ở: ${listed(icons)}.`,
    filters.size && `Một phần điều kiện bộ lọc không lưu được ở: ${listed(filters)}.`,
    tables.size && `Mỗi trang tính chỉ giữ được một bộ lọc. Bộ lọc của các bảng còn lại bị bỏ ở: ${listed(tables)}.`,
    arrows.size && `Bộ lọc vẫn được giữ, nhưng nút mũi tên trên hàng tiêu đề có thể không hiện đúng ở: ${listed(arrows)}.`,
  ].filter((text) => typeof text === 'string');
}
