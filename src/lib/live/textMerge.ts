type Edit = { from: number; to: number; text: string };

const MAX_COMPARE = 1_000_000;
const SAME_TEXT_LENGTH = 8;
const WORD = /[\p{L}\p{M}\p{N}_]+|[^\p{L}\p{M}\p{N}_]/gu;

function span(before: string, after: string, from = 0): Edit | null {
  if (before === after) return null;
  let prefix = 0;
  const shortest = Math.min(before.length, after.length);
  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;
  if (prefix && /[\uD800-\uDBFF]/.test(before[prefix - 1])) prefix -= 1;
  let suffix = 0;
  while (suffix < shortest - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  if (suffix && /[\uDC00-\uDFFF]/.test(before[before.length - suffix])) suffix -= 1;
  return { from: from + prefix, to: from + before.length - suffix, text: after.slice(prefix, after.length - suffix) };
}

export function textEdits(before: string, after: string): Edit[] {
  const whole = span(before, after);
  if (!whole) return [];
  const a = before.match(WORD) ?? [];
  const b = after.match(WORD) ?? [];
  if ((a.length + 1) * (b.length + 1) > MAX_COMPARE) return [whole];
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      common[i * width + j] = a[i] === b[j] ? common[(i + 1) * width + j + 1] + 1 : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }
  const edits: Edit[] = [];
  let [i, j, at] = [0, 0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      at += a[i].length;
      i += 1;
      j += 1;
      continue;
    }
    const from = at;
    let removed = '';
    let added = '';
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && a[i] === b[j])) {
      if (j >= b.length || (i < a.length && common[(i + 1) * width + j] >= common[i * width + j + 1])) removed += a[i++];
      else added += b[j++];
    }
    at += removed.length;
    const edit = span(removed, added, from);
    if (edit) edits.push(edit);
  }
  return edits.length ? edits : [whole];
}

const hasWord = (text: string) => /[\p{L}\p{N}]/u.test(text);

function joinInserts(theirs: string, mine: string, left: string | undefined) {
  if (theirs === mine && theirs.length >= SAME_TEXT_LENGTH) return theirs;
  const continuesLeft = (text: string) => !text.startsWith('\n') && Boolean(left && left !== '\n');
  const mineFirst = continuesLeft(mine) && (theirs.startsWith('\n') || (hasWord(left ?? '') && hasWord(mine[0] ?? '') && !hasWord(theirs[0] ?? '')));
  const [first, second] = mineFirst ? [mine, theirs] : [theirs, mine];
  const apart = hasWord(first) && hasWord(second) && !first.endsWith('\n') && !second.startsWith('\n');
  return `${first}${apart ? '\n' : ''}${second}`;
}

const collides = (a: Edit, b: Edit) => (a.from < b.to && b.from < a.to) || (a.from === b.from && (a.from === a.to) === (b.from === b.to));

export function mergeStrings(base: string, mine: string, theirs: string) {
  if (mine === base || mine === theirs) return theirs;
  if (theirs === base) return mine;
  const queue = [...textEdits(base, theirs).map((edit) => ({ edit, own: false })), ...textEdits(base, mine).map((edit) => ({ edit, own: true }))]
    .sort((a, b) => a.edit.from - b.edit.from || a.edit.to - b.edit.to || Number(a.own) - Number(b.own));
  const groups: Array<{ from: number; to: number; theirs: string; mine: string }> = [];
  for (const { edit, own } of queue) {
    const last = groups.at(-1);
    const joined = last && collides(last as unknown as Edit, edit) ? last : null;
    const group = joined ?? { from: edit.from, to: edit.to, theirs: '', mine: '' };
    group.to = Math.max(group.to, edit.to);
    if (own) group.mine += edit.text;
    else group.theirs += edit.text;
    if (!joined) groups.push(group);
  }
  let result = '';
  let at = 0;
  for (const group of groups) {
    result += base.slice(at, group.from) + joinInserts(group.theirs, group.mine, base[group.from - 1]);
    at = group.to;
  }
  return result + base.slice(at);
}

export function movedOffset(before: string, after: string, offset: number) {
  let shift = 0;
  for (const edit of textEdits(before, after)) {
    if (edit.from >= offset) break;
    if (edit.to >= offset) return edit.from + shift + Math.min(edit.text.length, offset - edit.from);
    shift += edit.text.length - (edit.to - edit.from);
  }
  return offset + shift;
}
