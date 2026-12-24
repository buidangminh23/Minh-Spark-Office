import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VbaInterpreter, type VbaHost } from '../src/editors/sheet/vba/vbaInterpreter';
import { VbaError, VbaObject } from '../src/editors/sheet/vba/vbaRuntime';

class App extends VbaObject {
  readonly typeName = 'Application';
  hasGlobal() {
    return false;
  }
}

function run(body: string, extra = '') {
  const out: string[] = [];
  const host: VbaHost = { application: new App(), msgBox: () => 1, inputBox: () => '', print: (text) => out.push(text), evaluateBracket: () => undefined, createObject: () => null };
  try {
    new VbaInterpreter([{ name: 'M', code: `${extra}\nSub Main()\n${body}\nEnd Sub` }], host).run('Main');
  } catch (error) {
    out.push(`E${(error as VbaError).number}`);
  }
  return out.join('|');
}

const TAGGED = `Private Type Leaf
  Marks() As Long
End Type
Private Type Node
  Name As String
  Tags() As String
  Leaves(1 To 2) As Leaf
  Grid() As Leaf
End Type
`;

test('ReDim resizes an array field of a user-defined type', () => {
  assert.equal(run('Dim p As Node\nReDim p.Tags(2)\np.Tags(1) = "t"\nReDim Preserve p.Tags(3)\nDebug.Print p.Tags(1) & UBound(p.Tags) & "[" & p.Tags(3) & "]"\nReDim p.Tags(1 To 2)\nDebug.Print LBound(p.Tags) & "[" & p.Tags(1) & "]"', TAGGED), 't3[]|1[]');
  assert.equal(run('Dim p As Node\nWith p\nReDim .Tags(2)\n.Tags(2) = "w"\nReDim Preserve .Tags(4)\nEnd With\nDebug.Print p.Tags(2) & UBound(p.Tags)', TAGGED), 'w4');
  assert.equal(run('Dim a(1 To 2) As Node, i, n\nn = 1\nFor i = 1 To 2\nReDim a(i).Tags(i * (n + 1))\nNext\nReDim a(2).Leaves(n + 1).Marks(5), a(1).Grid(1, 2 To 3), x(7) As Long\na(2).Leaves(2).Marks(5) = "8"\na(1).Grid(1, 3).Marks = Array(4)\nDebug.Print UBound(a(1).Tags) & UBound(a(2).Tags) & a(2).Leaves(2).Marks(5) & UBound(a(1).Grid, 2) & UBound(x)', TAGGED), '24837');
  assert.equal(run('Dim p As Node, q As Node\nReDim p.Tags(1)\np.Tags(1) = "a"\nq = p\nReDim q.Tags(4)\nDebug.Print p.Tags(1) & UBound(p.Tags) & UBound(q.Tags)', TAGGED), 'a14');
  assert.equal(run('Dim p As Node\nReDim p.Nope(1)', TAGGED), 'E438');
});

test('ReDim resizes an array that belongs to a module', () => {
  assert.equal(run('ReDim M.list(3)\nM.list(2) = 8\nReDim Preserve M.list(5)\nDebug.Print list(2) & UBound(M.list)\nReDim Me.list(1)\nDebug.Print UBound(list)', 'Public list() As Long'), '85|1');
  const out: string[] = [];
  const host: VbaHost = { application: new App(), msgBox: () => 1, inputBox: () => '', print: (text) => out.push(text), evaluateBracket: () => undefined, createObject: () => null };
  const store = 'Option Base 1\nPublic arr() As Long\nPublic item As Node\n' + TAGGED.replaceAll('Private', 'Public');
  const main = 'Sub Main()\nReDim Store.arr(1 To 3)\nStore.arr(2) = "7"\nReDim Preserve Store.arr(1 To 4), Store.item.Tags(2)\nStore.item.Tags(1) = "x"\nDebug.Print Store.arr(2) & UBound(arr) & Store.item.Tags(1) & UBound(Store.item.Tags)\nEnd Sub';
  new VbaInterpreter([{ name: 'Module1', code: main }, { name: 'Store', code: store }], host).run('Main');
  assert.deepEqual(out, ['74x2']);
  assert.equal(run('ReDim M.missing(3)'), 'E438');
});
