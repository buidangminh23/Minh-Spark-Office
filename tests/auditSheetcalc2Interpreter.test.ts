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

function runModule(code: string, maxSteps?: number): string[] {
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
    new VbaInterpreter([{ name: 'M', code }], host, maxSteps ? { maxSteps } : {}).run('Main');
  } catch (error) {
    out.push(`ERR ${(error as { number?: number }).number ?? (error as Error).message}`);
  }
  return out;
}

const main = (body: string) => runModule(`Sub Main()\n${body}\nEnd Sub`);
const check = (name: string, body: string, expected: string[]) => test(name, () => assert.deepEqual(main(body), expected));
const checkModule = (name: string, code: string, expected: string[]) => test(name, () => assert.deepEqual(runModule(code), expected));

check('Resume Next inside a loop continues the same iteration', `Dim i As Long
On Error GoTo h
For i = 1 To 3
Debug.Print "a" & i
If i = 2 Then Err.Raise 5
Debug.Print "b" & i
Next i
Debug.Print "done"
Exit Sub
h:
Debug.Print "err" & i
Resume Next`, ['a1', 'b1', 'a2', 'err2', 'b2', 'a3', 'b3', 'done']);

check('Resume retries the statement inside a nested block', `Dim d, i
d = 0
On Error GoTo h
For i = 1 To 2
With Nothing_
Debug.Print 10 / d
End With
Next
Exit Sub
h:
d = 5
Resume`.replace('With Nothing_', 'If True Then').replace('End With', 'End If'), ['2', '2']);

check('Resume label can target a label inside the running loop', `Dim i
On Error GoTo h
For i = 1 To 3
If i = 2 Then Err.Raise 9
Debug.Print i
NextI:
Next
Debug.Print "end"
Exit Sub
h:
Resume NextI`, ['1', '3', 'end']);

check('GoTo out of the handler into the loop keeps the loop running', `Dim i
On Error GoTo h
For i = 1 To 3
If i = 2 Then Err.Raise 9
Debug.Print i
Skip:
Next
Exit Sub
h:
Debug.Print "h"
On Error GoTo 0
GoTo Skip`, ['1', 'h', '3']);

check('a handler that ends the Sub does not run the rest of the loop', `Dim i
On Error GoTo h
For i = 1 To 3
Err.Raise 9
Next
Debug.Print "no"
Exit Sub
h:
Debug.Print "stop" & i`, ['stop1']);

check('Exit For inside the loop after Resume Next still works', `Dim i
On Error GoTo h
For i = 1 To 5
Err.Raise 9
If i = 2 Then Exit For
Next
Debug.Print i
Exit Sub
h: Resume Next`, ['2']);

check('an error inside the handler reaches the caller', `On Error GoTo h
Dim i
For i = 1 To 2
Err.Raise 9
Next
Exit Sub
h:
Err.Raise 13`, ['ERR 13']);

check('Long totals above two billion stay exact and only unsafe integers overflow', `Dim i As Integer, total As Long
i = 40000
total = 2147483647
total = total + 1
Debug.Print i & "/" & total & "/" & CLng("99999999999")
On Error Resume Next
total = 1E+20
Debug.Print Err.Number & "/" & total`, ['40000/2147483648/99999999999', '6/2147483648']);

check('hex literals and system colours fit a Long', `Dim c As Long
c = &H8000000F
Debug.Print c
c = &HFFFFFFFF
Debug.Print c
c = &HFFFF&
Debug.Print c
Debug.Print CLng("&H8000000F")
Debug.Print Hex(-1) & " " & Hex(255)`, ['-2147483633', '-1', '65535', '-2147483633', 'FFFFFFFF FF']);

check('For loop with an Integer counter can pass 32767', `Dim i As Integer
For i = 32766 To 32768
Next
Debug.Print i`, ['32769']);

check('typed array elements coerce on assignment', `Dim a(1) As Long, s(1) As String
a(0) = 2.5
a(1) = "7"
s(0) = 5
Debug.Print a(0) & a(1)
Debug.Print TypeName(s(0))
On Error Resume Next
a(0) = "x"
Debug.Print Err.Number`, ['27', 'String', '13']);

check('Dynamic typed arrays keep the type through ReDim', `Dim a() As Long
ReDim a(1 To 2)
a(1) = 3.6
Debug.Print a(1) & "," & a(2)
ReDim Preserve a(1 To 3)
Debug.Print a(1) & "," & a(3)`, ['4,0', '4,0']);

checkModule('omitted typed Optional parameters get the type default', `Sub T(Optional n As Long, Optional s As String, Optional b As Boolean, Optional v, Optional d As Long = 5.4)
Debug.Print n & "|" & s & "|" & b & "|" & IsMissing(v) & "|" & d
n = 2.5
Debug.Print n
End Sub
Sub Main()
T
End Sub`, ['0||False|True|5', '2']);

checkModule('a primitive parameter unwraps the default member and keeps its type', `Function F(ByVal n As Integer) As String
F = "v" & n
End Function
Sub Main()
Dim c As New Collection
c.Add 3, "k"
Debug.Print F(c("k"))
End Sub`, ['v3']);

check('For Each walks a 2D array column first', `Dim a(1, 1), v, s
a(0, 0) = 1: a(0, 1) = 2: a(1, 0) = 3: a(1, 1) = 4
For Each v In a
s = s & v
Next
Debug.Print s`, ['1324']);

checkModule('a public variable can be assigned through its module', `Public g As Long
Sub Main()
M.g = 4.6
Debug.Print g
End Sub`, ['5']);

check('names from Object.prototype are ordinary variables', `Debug.Print "[" & constructor & "]"
constructor = 3
Debug.Print constructor + 1
toString = "x"
Debug.Print toString & valueOf`, ['[]', '4', 'x']);

check('Err.Raise keeps the given Source', `On Error Resume Next
Err.Raise 1000, "MySrc", "Boom"
Debug.Print Err.Source & ":" & Err.Description`, ['MySrc:Boom']);

checkModule('Array follows Option Base', `Option Base 1
Sub Main()
Dim a
a = Array(5, 6)
Debug.Print LBound(a) & a(1)
Debug.Print LBound(Split("a b"))
End Sub`, ['15', '0']);

test('the step limit cannot be swallowed by On Error Resume Next', () => {
  const out = runModule('Sub Main()\nOn Error Resume Next\nDo\nLoop\nDebug.Print "after"\nEnd Sub', 5000);
  assert.deepEqual(out, ['ERR 1004']);
});

checkModule('conditional compilation picks the VBA7 Win64 branch', `#Const Dbg = 1
#If VBA7 Then
Private Declare PtrSafe Function GetTick Lib "kernel32" () As Long
#Else
Private Declare Function GetTick Lib "kernel32" () As Long
#End If
Sub Main()
#If Dbg = 1 And Not Mac Then
Debug.Print "dbg"
#ElseIf Win64 Then
Debug.Print "win"
#Else
Debug.Print "none"
#End If
Debug.Print 1 / 0
End Sub`, ['dbg', 'ERR 11']);

check('a comment ending in a line continuation continues', `Debug.Print 1 ' note _
this is still the comment
Debug.Print 2`, ['1', '2']);

checkModule('a call followed by a colon in the middle of a line still runs', `Sub Foo()
Debug.Print "foo"
End Sub
Sub Main()
Dim x
x = 1: Foo: Debug.Print x
End Sub`, ['foo', '1']);

check('keywords with a trailing colon are statements, not labels', `Dim i
Beep: Randomize: i = 1
Do: i = i + 1: Loop While i < 3
Debug.Print i`, ['3']);

check('nested one-line If binds Else to the inner If', `Dim a, b
a = True: b = False
If a Then If b Then Debug.Print "c" Else Debug.Print "d"
a = False
If a Then If b Then Debug.Print "c" Else Debug.Print "d"
If a Then Debug.Print 1 Else If b Then Debug.Print 2 Else Debug.Print 3
Debug.Print "end"`, ['d', '3', 'end']);

checkModule('a call argument may start with a parenthesis', `Sub P(s)
Debug.Print s
End Sub
Sub Main()
Dim x: x = "z"
P ("a") & x
P (1 + 2) * 3
End Sub`, ['az', '9']);

check('type suffixes set the variable type', `Dim i%, s$, l&, d#
i = 2.5
s = 5
l = 3.5
d = 2.5
Debug.Print TypeName(s) & i & l & d
For i% = 1 To 2: Next
Debug.Print i%`, ['String242.5', '3']);

check('Next with several variables closes several loops', `Dim i, j, s
For i = 1 To 2
For j = 1 To 2
s = s & i & j & " "
Next j, i
Debug.Print s`, ['11 12 21 22 ']);

check('Empty plus text and Empty plus number', `Dim e
Debug.Print e + "text"
Debug.Print e + 5
Debug.Print "x" & e`, ['text', '5', 'x']);

check('impossible powers and overflow raise', `On Error Resume Next
Dim x
x = (-8) ^ 0.5
Debug.Print Err.Number: Err.Clear
x = 0 ^ -1
Debug.Print Err.Number: Err.Clear
x = 10 ^ 400
Debug.Print Err.Number: Err.Clear
x = 1E+308 * 10
Debug.Print Err.Number: Err.Clear
x = Exp(1000)
Debug.Print Err.Number`, ['5', '11', '6', '6', '6']);

check('Null conditions behave as False', `Dim n: n = Null
If n = 1 Then Debug.Print "y" Else Debug.Print "n"
If n Then Debug.Print "y" Else Debug.Print "n"
Debug.Print IsNull(n + 1)`, ['n', 'n', 'True']);
check('Null logical operators', `Dim n: n = Null
Debug.Print IsNull(True And n)
Debug.Print False And n
Debug.Print True Or n
Debug.Print IsNull(Not n)`, ['True', 'False', 'True', 'True']);

check('CVErr values are recognised by IsError', `Dim v
v = CVErr(2042)
Debug.Print IsError(v)
Debug.Print IsError(5)
Debug.Print CStr(v)
Debug.Print TypeName(v)
Debug.Print VarType(v)
Debug.Print v = CVErr(xlErrNA)
On Error Resume Next
Dim x
x = v + 1
Debug.Print Err.Number`, ['True', 'False', 'Error 2042', 'Error', '10', 'True', '13']);

checkModule('Property Let runs for assignments inside and through the module', `Private stored
Property Let Level(ByVal n As Long)
stored = n * 2
End Property
Property Get Level() As Long
Level = stored
End Property
Sub Main()
Level = 4
Debug.Print Level
M.Level = 5
Debug.Print M.Level
End Sub`, ['8', '10']);

checkModule('ByVal arrays are copies', `Sub Change(ByVal v)
v(0) = 9
End Sub
Sub Main()
Dim a: a = Array(1, 2)
Change a
Debug.Print a(0)
End Sub`, ['1']);

checkModule('a missing label in a callee never jumps into the caller', `Sub Callee()
GoTo Shared
End Sub
Sub Main()
Callee
Debug.Print "after"
Exit Sub
Shared:
Debug.Print "wrong"
End Sub`, ['ERR 1004']);

check('the VBA library qualifier resolves built-ins', `Debug.Print VBA.Left("abc", 2) & VBA.UCase("x")`, ['abX']);

check('On Error GoTo -1 re-arms the same handler', `Dim n
On Error GoTo h
Retry:
n = n + 1
If n < 4 Then Err.Raise 9
Debug.Print n
Exit Sub
h:
On Error GoTo -1
GoTo Retry`, ['4']);

check('Resume without an error raises error 20', `Resume Next`, ['ERR 20']);

test('a long loop of handled errors neither overflows the stack nor slows down', () => {
  assert.deepEqual(main(`Dim i, n
On Error GoTo h
For i = 1 To 20000
Err.Raise 9
Next
Debug.Print n
Exit Sub
h: n = n + 1
Resume Next`), ['20000']);
});

check('a trailing colon does not pull the next line into a one-line If', `Dim c
If False Then Debug.Print "no":
Debug.Print "yes"`, ['yes']);

check('labels on consecutive lines both work', `GoTo B
A:
B:
Debug.Print "ok"`, ['ok']);
