import test from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { keepConcurrentWrites } from '../src/lib/live/concurrentWrites';
import { mergeText, writeLocalChanges } from '../src/lib/live/localChanges';
import { mergeGrids } from '../src/lib/live/tableMerge';
import { mergeStrings, movedOffset, textEdits } from '../src/lib/live/textMerge';

const applyEdits = (text: string, edits: ReturnType<typeof textEdits>) => [...edits].reverse().reduce((value, edit) => value.slice(0, edit.from) + edit.text + value.slice(edit.to), text);

test('edits rebuild the changed text', () => {
  for (const [a, b] of [['', 'abc'], ['abc', ''], ['Doanh thu quý 1', 'Doanh thu quý 2 tăng'], ['a b c d', 'a x c d e'], ['😀 a', '😁 a'], ['mm nn', 'nn mm']]) assert.equal(applyEdits(a, textEdits(a, b)), b);
});

test('two people changing different words keep both changes', () => {
  assert.equal(mergeStrings('Doanh thu quý 1', 'Tổng doanh thu quý 1', 'Doanh thu quý 1 năm 2027'), 'Tổng doanh thu quý 1 năm 2027');
  assert.equal(mergeStrings('một hai ba', 'một HAI ba', 'một hai BA'), 'một HAI BA');
  assert.equal(mergeStrings('một hai ba', 'một ba', 'một hai ba bốn'), 'một ba bốn');
});

test('text typed at the same place is kept from both people', () => {
  assert.equal(mergeStrings('Ô: ', 'Ô: của tôi', 'Ô: của bạn'), 'Ô: của bạn\ncủa tôi');
  assert.equal(mergeStrings('', 'A', 'B'), 'B\nA');
  assert.equal(mergeStrings('x', 'xyz', 'xyz'), 'xyz');
  assert.equal(mergeStrings('', 'c', 'ch'), 'ch\nc');
  assert.equal(mergeStrings('a. b', 'a cùng một câu. b!', 'a cùng một câu. b?'), 'a cùng một câu. b?!');
});

test('the caret follows its word when other text is added before it', () => {
  assert.equal(movedOffset('hai ba', 'một hai ba', 6), 10);
  assert.equal(movedOffset('hai ba', 'hai ba bốn', 3), 3);
  assert.equal(movedOffset('abc def', 'def', 7), 3);
});

test('a cell typed while someone adds or removes a row or column stays in its own row', () => {
  const base = [['a', 'b'], ['c', 'd']];
  const typed = [['a', 'b'], ['c', 'd mới']];
  assert.deepEqual(mergeGrids(base, typed, [['a', 'b'], ['', ''], ['c', 'd']]), [['a', 'b'], ['', ''], ['c', 'd mới']]);
  assert.deepEqual(mergeGrids(base, [['c', 'd']], typed), [['c', 'd mới']]);
  assert.deepEqual(mergeGrids(base, typed, [['a', '', 'b'], ['c', '', 'd']]), [['a', '', 'b'], ['c', '', 'd mới']]);
  assert.equal(mergeGrids(base, [['a', 'b']], [['a', 'b', ''], ['c', 'd', '']]), null);
});

test('table layout stays consistent when one person adds a row and another recolours a cell', () => {
  const base = { tableRows: 1, tableCols: 1, tableData: [['a']], tableCellStyles: [[{}]] };
  const local = { ...base, tableCellStyles: [[{ fill: 'red' }]] };
  const remote = { ...base, tableRows: 2, tableData: [['a'], ['']], tableCellStyles: [[{}], [{}]] };
  const merged = JSON.parse(mergeText('e', JSON.stringify(base), JSON.stringify(local), JSON.stringify(remote)));
  assert.deepEqual([merged.tableRows, merged.tableData.length, merged.tableCellStyles.length], [2, 2, 2]);
});

test('links stay on their words and colours are never mixed', () => {
  const base = { text: 'xem tại đây', color: '#ff0000', textLinks: [{ start: 8, text: 'đây', url: 'https://a.vn' }] };
  const merged = JSON.parse(mergeText('e', JSON.stringify(base), JSON.stringify({ ...base, text: 'xem tại đây nhé', color: '#00ff00' }), JSON.stringify({ ...base, text: 'Mời xem tại đây', color: '#0000ff', textLinks: [{ start: 12, text: 'đây', url: 'https://a.vn' }] })));
  assert.equal(merged.text, 'Mời xem tại đây nhé');
  assert.equal(merged.color, '#00ff00');
  assert.deepEqual(merged.textLinks, [{ start: 12, text: 'đây', url: 'https://a.vn' }]);
});

function people(count: number, seed: unknown) {
  const docs = Array.from({ length: count }, () => new Y.Doc());
  docs[0].getMap('m').set('k', JSON.stringify(seed));
  for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(docs[0]));
  docs.forEach((doc) => keepConcurrentWrites(doc.getMap('m')));
  const sync = () => {
    for (let round = 0; round < 6; round += 1) for (const from of docs) for (const to of docs) if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
  };
  const read = (doc: Y.Doc) => JSON.parse(doc.getMap('m').get('k') as string);
  return { docs, sync, read, write: (person: number, value: unknown) => docs[person].getMap('m').set('k', JSON.stringify(value)) };
}

test('writes that cross on the network keep both texts and converge', () => {
  for (let run = 0; run < 20; run += 1) {
    const { docs, sync, read, write } = people(2, { text: 'gốc' });
    for (const text of ['A gốc', 'AA gốc', 'AAA gốc']) write(0, { text });
    for (const text of ['gốc B', 'gốc BB']) write(1, { text });
    sync();
    for (const doc of docs) assert.equal(read(doc).text, 'AAA gốc BB');
  }
});

test('three people writing the same cell at once all stay', () => {
  for (let run = 0; run < 20; run += 1) {
    const { docs, sync, read, write } = people(3, { tableData: [['x']] });
    ['mot', 'hai', 'ba'].forEach((word, person) => write(person, { tableData: [[`x ${word}`]] }));
    sync();
    const shown = docs.map((doc) => read(doc).tableData[0][0]);
    assert.equal(new Set(shown).size, 1);
    assert.deepEqual(shown[0].split(/\s+/).sort(), ['ba', 'hai', 'mot', 'x']);
  }
});

test('a later deliberate replacement is not merged back', () => {
  const { docs, sync, read, write } = people(2, { text: 'gốc' });
  write(0, { text: 'gốc của A' });
  sync();
  write(1, { text: 'xoá hết' });
  sync();
  for (const doc of docs) assert.equal(read(doc).text, 'xoá hết');
});

test('random typing by several people with uneven delivery keeps every word once', () => {
  let seed = 7;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % limit; };
  for (let run = 0; run < 60; run += 1) {
    const { docs, sync, read, write } = people(3, { text: 'mở đầu | giữa | kết' });
    const words: string[] = [];
    for (let step = 0; step < 12; step += 1) {
      const person = random(3);
      const word = `w${person}x${step}y`;
      const text: string = read(docs[person]).text;
      const parts = text.split('|');
      parts[person] += `${word} `;
      write(person, { text: parts.join('|') });
      words.push(word);
      if (random(3) === 0) {
        const from = random(3);
        const to = (from + 1 + random(2)) % 3;
        Y.applyUpdate(docs[to], Y.encodeStateAsUpdate(docs[from], Y.encodeStateVector(docs[to])));
      }
    }
    sync();
    const shown = docs.map((doc) => read(doc).text as string);
    assert.equal(new Set(shown).size, 1);
    for (const word of words) assert.equal(shown[0].split(word).length, 2, `${word} trong "${shown[0]}"`);
  }
});

test('two people typing in the same empty place at once each keep a readable sentence', () => {
  const phrases = ['nền móng xong', 'chờ vật tư'];
  let seed = 3;
  const random = (limit: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 8) % limit; };
  const flat = (text: string) => new Map([['k', JSON.stringify({ text })]]);
  for (let run = 0; run < 200; run += 1) {
    const start = run % 2 ? '' : 'Kho:';
    const docs = [new Y.Doc(), new Y.Doc()];
    docs[0].clientID = 1000 + run;
    docs[1].clientID = 500 + run * 3;
    docs[0].getMap('m').set('k', JSON.stringify({ text: start }));
    Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]));
    const latency = 1 + random(12);
    const typists = docs.map((doc, person) => ({ doc, person, left: [...phrases[person]], text: start, caret: start.length, base: start, inbox: [] as Array<{ at: number; update: Uint8Array }> }));
    const read = (doc: Y.Doc) => JSON.parse(doc.getMap('m').get('k') as string).text as string;
    const flush = (typist: (typeof typists)[number]) => {
      if (typist.text === typist.base) return;
      writeLocalChanges(typist.doc.getMap('m'), flat(typist.base), flat(typist.text), 'typed');
      typist.base = typist.text;
    };
    let time = 0;
    for (const typist of typists) {
      const map = typist.doc.getMap('m');
      keepConcurrentWrites(map);
      typist.doc.on('update', (update: Uint8Array, origin: unknown) => { if (origin !== 'network') typists[1 - typist.person].inbox.push({ at: time + latency + random(3), update }); });
      map.observe((_event, transaction) => {
        if (transaction.origin === 'typed') return;
        flush(typist);
        const shown = read(typist.doc);
        typist.caret = movedOffset(typist.text, shown, typist.caret);
        typist.text = shown;
        typist.base = shown;
      });
    }
    for (; time < 200; time += 1) {
      for (const typist of typists) {
        if (time % (2 + typist.person) === 0 && typist.left.length) {
          typist.text = typist.text.slice(0, typist.caret) + typist.left.shift() + typist.text.slice(typist.caret);
          typist.caret += 1;
        }
        while (typist.inbox.length && typist.inbox[0].at <= time) Y.applyUpdate(typist.doc, typist.inbox.shift()!.update, 'network');
        if (time % 4 === typist.person) flush(typist);
      }
    }
    const [first, second] = docs.map(read);
    assert.equal(first, second);
    for (const phrase of phrases) assert.ok(first.includes(phrase), first);
  }
});
