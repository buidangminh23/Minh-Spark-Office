import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VbaInterpreter, type VbaHost } from '../src/editors/sheet/vba/vbaInterpreter';
import { VbaObject } from '../src/editors/sheet/vba/vbaRuntime';

class App extends VbaObject {
  readonly typeName = 'Application';
  hasGlobal() {
    return false;
  }
}

function runModule(code: string): string[] {
  const out: string[] = [];
  const host: VbaHost = {
    application: new App(),
    msgBox: () => 1,
    inputBox: () => '',
    print: (text) => out.push(text),
    evaluateBracket: () => undefined,
    createObject: () => null,
  };
  try {
    new VbaInterpreter([{ name: 'M', code }], host).run('Main');
  } catch (error) {
    out.push(`ERR ${(error as { number?: number }).number} ${(error as Error).message}`);
  }
  return out;
}

test('assigning an array copies it instead of aliasing', () => {
  const out = runModule(`Sub Main()
Dim a(2) As Long
Dim b() As Long
a(0) = 1
b = a
b(0) = 99
Debug.Print a(0)
Debug.Print b(0)
End Sub`);
  assert.deepEqual(out, ['1', '99']);
});

test('typed Function return value is coerced like VBA', () => {
  const out = runModule(`Function Half(n As Long) As Long
Half = n / 2
End Function
Function Name() As String
End Function
Function Total() As Long
End Function
Sub Main()
Debug.Print Half(5)
Debug.Print Half(7)
Debug.Print "[" & Name() & "]"
Debug.Print Total()
End Sub`);
  assert.deepEqual(out, ['2', '4', '[]', '0']);
});

test('typed ByVal-style parameter is coerced on entry', () => {
  const out = runModule(`Function Twice(ByVal n As Long) As Double
Twice = n * 2
End Function
Sub Main()
Debug.Print Twice(2.5)
Debug.Print Twice("4")
End Sub`);
  assert.deepEqual(out, ['4', '8']);
});

test('Function may return an array type', () => {
  const out = runModule(`Function Pair() As Long()
Dim r(1) As Long
r(0) = 4
r(1) = 5
Pair = r
End Function
Sub Main()
Dim x() As Long
x = Pair()
Debug.Print x(0) + x(1)
End Sub`);
  assert.deepEqual(out, ['9']);
});

test('Mid statement replaces characters in place', () => {
  const out = runModule(`Sub Main()
Dim s As String
s = "Hello"
Mid(s, 1, 1) = "J"
Debug.Print s
Mid(s, 4) = "XYZ"
Debug.Print s
Mid(s, 2, 2) = "abcdef"
Debug.Print s
End Sub`);
  assert.deepEqual(out, ['Jello', 'JelXY', 'JabXY']);
});
