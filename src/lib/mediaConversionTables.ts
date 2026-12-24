export type PageRule = { x0: number; y0: number; x1: number; y1: number };
type Box = { x: number; y: number; width: number; height: number };
type Edge = { at: number; from: number; to: number; group: number };
export type RuledTable = {
  columns: number[];
  area: number;
  box: PageRule;
  contains: (box: Box) => boolean;
  locate: (box: Box) => { row: number; column: number; left: number; right: number };
};

const TOLERANCE = 3;
const MAX_EDGES = 600;
const STRIKE_TOP = 0.35;
const UNDERLINE_BOTTOM = 1.22;
const DECORATION_OVERRUN = 0.35;
const DECORATION_COVERAGE = 0.7;
const BORDER_REACH = 0.6;

function mergedEdges(edges: Omit<Edge, 'group'>[]): Edge[] {
  const lines: { at: number; edges: Omit<Edge, 'group'>[] }[] = [];
  for (const edge of [...edges].sort((a, b) => a.at - b.at)) {
    const last = lines.at(-1);
    if (last && edge.at - last.at <= TOLERANCE) last.edges.push(edge);
    else lines.push({ at: edge.at, edges: [edge] });
  }
  return lines.flatMap((line) => {
    const merged: Edge[] = [];
    for (const { from, to } of line.edges.sort((a, b) => a.from - b.from)) {
      const last = merged.at(-1);
      if (last && from - last.to <= TOLERANCE) last.to = Math.max(last.to, to);
      else merged.push({ at: line.at, from, to, group: -1 });
    }
    return merged;
  });
}

function boundaries(edges: Edge[], limits: number[]): number[] {
  const values = [...edges.map((edge) => edge.at), ...limits].sort((a, b) => a - b);
  return values.filter((value, index) => !index || value - values[index - 1] > TOLERANCE);
}

function buildTable(vertical: Edge[], horizontal: Edge[]): RuledTable | null {
  const left = Math.min(...vertical.map((edge) => edge.at), ...horizontal.map((edge) => edge.from));
  const right = Math.max(...vertical.map((edge) => edge.at), ...horizontal.map((edge) => edge.to));
  const top = Math.min(...horizontal.map((edge) => edge.at), ...vertical.map((edge) => edge.from));
  const bottom = Math.max(...horizontal.map((edge) => edge.at), ...vertical.map((edge) => edge.to));
  const xs = boundaries(vertical, [left, right]);
  const ys = boundaries(horizontal, [top, bottom]);
  if (xs.length < 3) return null;
  const index = (values: number[], at: number) => Math.max(0, values.findLastIndex((value) => value <= at + 0.01));
  const around = (edges: Edge[], at: number, across: number, limits: [number, number]) => {
    let [before, after] = limits;
    for (const edge of edges) {
      if (across < edge.from - 1 || across > edge.to + 1) continue;
      if (edge.at <= at) before = Math.max(before, edge.at);
      else after = Math.min(after, edge.at);
    }
    return [before, after];
  };
  return {
    columns: xs.slice(0, -1),
    area: (right - left) * (bottom - top),
    box: { x0: left, y0: top, x1: right, y1: bottom },
    contains: ({ x, y, width, height }) => x + width / 2 >= left && x + width / 2 <= right && y + height / 2 >= top && y + height / 2 <= bottom,
    locate({ x, y, width, height }) {
      const middle = y + height / 2;
      let centre = x + width / 2;
      let [from, to] = around(vertical, centre, middle, [left, right]);
      if (width > to - from + TOLERANCE) {
        centre = Math.max(left, x + 1);
        [from, to] = around(vertical, centre, middle, [left, right]);
      }
      const [above] = around(horizontal, middle, centre, [top, bottom]);
      return { row: index(ys, above), column: Math.min(index(xs, from), xs.length - 2), left: from, right: to };
    },
  };
}

export function withoutTextDecorations(rules: PageRule[], lines: Box[]): PageRule[] {
  const upright = rules.filter((rule) => rule.y1 - rule.y0 > rule.x1 - rule.x0);
  const touches = (x: number, y: number) => upright.some((rule) => Math.abs((rule.x0 + rule.x1) / 2 - x) <= BORDER_REACH && rule.y0 <= y + TOLERANCE && rule.y1 >= y - TOLERANCE);
  return rules.filter((rule) => {
    const length = rule.x1 - rule.x0;
    if (rule.y1 - rule.y0 > length) return true;
    const at = (rule.y0 + rule.y1) / 2;
    const marked = lines.filter((line) => at >= line.y + line.height * STRIKE_TOP && at <= line.y + line.height * UNDERLINE_BOTTOM && line.x < rule.x1 && line.x + line.width > rule.x0);
    if (!marked.length) return true;
    const slack = marked[0].height * DECORATION_OVERRUN;
    const left = Math.min(...marked.map((line) => line.x));
    const right = Math.max(...marked.map((line) => line.x + line.width));
    const covered = marked.reduce((sum, line) => sum + Math.min(rule.x1, line.x + line.width) - Math.max(rule.x0, line.x), 0);
    if (rule.x0 < left - slack / 2 || rule.x1 > right + slack || covered < length * DECORATION_COVERAGE) return true;
    return touches(rule.x0, at) && touches(rule.x1, at);
  });
}

export function ruledTables(rules: PageRule[]): RuledTable[] {
  const upright = (rule: PageRule) => rule.y1 - rule.y0 > rule.x1 - rule.x0;
  const vertical = mergedEdges(rules.filter(upright).map((rule) => ({ at: (rule.x0 + rule.x1) / 2, from: rule.y0, to: rule.y1 })));
  const horizontal = mergedEdges(rules.filter((rule) => !upright(rule)).map((rule) => ({ at: (rule.y0 + rule.y1) / 2, from: rule.x0, to: rule.x1 })));
  if (!vertical.length || !horizontal.length || vertical.length > MAX_EDGES || horizontal.length > MAX_EDGES) return [];
  const tables: RuledTable[] = [];
  let group = 0;
  for (const seed of vertical) {
    if (seed.group >= 0) continue;
    seed.group = group;
    const pending: [Edge, Edge[], Edge[]][] = [[seed, vertical, horizontal]];
    while (pending.length) {
      const [edge, own, others] = pending.pop()!;
      for (const other of others) {
        if (other.group >= 0 || other.at < edge.from - TOLERANCE || other.at > edge.to + TOLERANCE || edge.at < other.from - TOLERANCE || edge.at > other.to + TOLERANCE) continue;
        other.group = group;
        pending.push([other, others, own]);
      }
    }
    const crossing = horizontal.filter((edge) => edge.group === group);
    const table = crossing.length ? buildTable(vertical.filter((edge) => edge.group === group), crossing) : null;
    if (table) tables.push(table);
    group += 1;
  }
  return tables.sort((a, b) => a.area - b.area);
}
