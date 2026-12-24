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

const INC = 'Sub Inc(ByRef n)\nn = n + 1\nEnd Sub\nFunction Bump(n)\nn = n + 1\nBump = n\nEnd Function';

test('a parenthesised argument is passed by value', () => {
  assert.equal(run('Dim x: x = 5\nInc (x)\nDebug.Print x\nCall Inc((x))\nDebug.Print x', INC), '5|5');
  assert.equal(run('Dim x: x = 5\nInc x\nCall Inc(x)\nDebug.Print x\nDebug.Print Bump(x)\nDebug.Print x', INC), '7|8|8');
  assert.equal(run('Dim c: Set c = New Collection\n(c).Add 1\nDebug.Print c.Count').includes('E'), true);
  assert.equal(run('Dim c As New Collection\nc.Add 5\nDim v: v = c(1)\nDebug.Print (v) + 1 & (c).Count'), '61');
});

const TYPES = `Private Type Item
  Name As String
  Qty As Long
End Type
Type Order
  Code As String * 3
  Lines(1 To 2) As Item
  Main As Item
End Type
Function Make(n As String) As Item
  Make.Name = n
  Make.Qty = 9
End Function`;

test('user-defined types hold fields and copy by value', () => {
  assert.equal(run('Dim a As Item, b As Item\na.Name = "x": a.Qty = 5\nb = a\nb.Qty = 6\nDebug.Print a.Name & a.Qty & b.Qty', TYPES), 'x56');
  assert.equal(run('Dim a(1 To 3) As Item\na(2).Qty = 7\nDebug.Print a(1).Qty & a(2).Qty', TYPES), '07');
  assert.equal(run('Dim o As Order\no.Code = "abcdef"\no.Lines(2).Qty = 4\no.Main.Name = "m"\nWith o.Main\n.Qty = 8\nEnd With\nDebug.Print o.Code & o.Lines(1).Qty & o.Lines(2).Qty & o.Main.Name & o.Main.Qty', TYPES), 'abc04m8');
  assert.equal(run('Dim i As Item\ni = Make("k")\nDebug.Print i.Name & i.Qty', TYPES), 'k9');
  assert.equal(run('Dim a() As Item\nReDim a(1 To 2)\na(1).Qty = 3\nReDim Preserve a(1 To 3)\nDebug.Print a(1).Qty & a(3).Qty', TYPES), '30');
  assert.equal(run('Dim a As Item\na.Nope = 1', TYPES), 'E438');
});

test('a fixed-length string is cut and padded to its length', () => {
  assert.equal(run('Dim s As String * 3: s = "abcdef": Debug.Print s: s = "a": Debug.Print s & "."'), 'abc|a  .');
});

test('statements may follow Then and Else inside a block If', () => {
  const code = (value: number) => `Dim a: a = ${value}\nIf a = 1 Then\nDebug.Print 1\nElseIf a = 3 Then Debug.Print 3\nElse Debug.Print 9\nEnd If`;
  assert.deepEqual([1, 3, 4].map((value) => run(code(value))), ['1', '3', '9']);
});

const RECORD = 'Type P\na As Long\nlist(1 To 2) As Long\nEnd Type\n';

test('a record field or array element is passed by reference', () => {
  assert.equal(run('Dim p As P: p.a = 1\nInc p.a\nCall Inc(p.a)\nInc (p.a)\nDebug.Print p.a', RECORD + INC), '3');
  assert.equal(run('Dim v(1 To 2) As Long\nInc v(2)\nDebug.Print v(1) & v(2)', INC), '01');
  assert.equal(run('Dim r(1 To 2) As P\nInc r(2).a\nInc r(2).list(1)\nWith r(2)\nInc .a\nEnd With\nDebug.Print r(1).a & r(2).a & r(2).list(1)', RECORD + INC), '021');
  assert.equal(run('Dim p As P: p.a = 1\nKeep p.a\nDebug.Print p.a', `${RECORD}Sub Keep(ByVal n)\nn = 9\nEnd Sub`), '1');
  assert.equal(run('Dim v(1): v(0) = "7"\nDebug.Print Twice(v(0)) & v(0)', 'Function Twice(n As Long)\nn = n * 2\nTwice = n\nEnd Function'), '147');
  assert.equal(run('Dim v(3), i: i = 0\nInc v(Bump(i))\nDebug.Print i & v(1)', INC), '11');
});

test('a record field name may be bracketed', () => {
  assert.equal(run('Dim p As P: p.[Unit Price] = 5\nWith p\n.[Unit Price] = .[Unit Price] + 1\n.[Name] = "x"\nEnd With\nDebug.Print p.[unit price] & p.Name', 'Type P\n[Unit Price] As Double\n[Name] As String\nEnd Type'), '6x');
});
