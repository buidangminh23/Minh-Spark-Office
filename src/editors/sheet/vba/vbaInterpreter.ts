import { parseModule, type Arg, type DimItem, type Expr, type ParsedModule, type Proc, type RedimItem, type Stmt } from './vbaParser';
import { BUILTINS, CONSTANTS, type BuiltinContext } from './vbaBuiltins';
import {
  MISSING,
  NOTHING,
  VbaArray,
  VbaCollection,
  VbaDate,
  VbaDictionary,
  VbaErrObject,
  VbaError,
  VbaErrorValue,
  VbaObject,
  VbaRecord,
  VbaSuspend,
  binaryOp,
  compareValues,
  isMissing,
  parseDateText,
  scalar,
  toBool,
  toInteger,
  toWholeNumber,
  bankersRound,
  toNumber,
  toStr,
  typeNameOf,
  unaryOp,
  type VbaArgs,
  type VbaValue,
} from './vbaRuntime';

export interface VbaHost {
  readonly application: VbaObject & { hasGlobal(name: string): boolean };
  msgBox(prompt: string, buttons: number, title: string): number;
  inputBox(prompt: string, title: string, defaultValue: string): string;
  print(text: string): void;
  evaluateBracket(text: string): VbaValue;
  createObject(progId: string): VbaObject | null;
  documentObject?(target: string): VbaObject | null;
  beginSlice?(): void;
  endSlice?(): void;
  endAll?(): void;
}

export type VbaWait = Promise<unknown> | VbaSuspend;
type Gen<T = void> = Generator<VbaWait, T, void>;

export interface VbaModuleSource {
  name: string;
  code: string;
  document?: string;
}

export interface VbaProcedureInfo {
  module: string;
  name: string;
  kind: Proc['kind'];
  isPrivate: boolean;
  paramCount: number;
  line: number;
}

export class Box {
  v: VbaValue;
  typeName: string;
  constructor(value: VbaValue, typeName = 'variant') {
    this.v = value;
    this.typeName = typeName;
  }
}

class SlotBox extends Box {
  constructor(read: () => VbaValue, write: (value: VbaValue) => void, typeName: string) {
    super(undefined, typeName);
    Object.defineProperty(this, 'v', { get: read, set: write });
  }
}

class ExitSignal {
  readonly what: string;
  constructor(what: string) {
    this.what = what;
  }
}
class EndSignal {}
class GotoSignal {
  readonly label: string;
  constructor(label: string) {
    this.label = label;
  }
}
class ResumeSignal {
  readonly mode: 'next' | 'here' | 'label';
  readonly label?: string;
  constructor(mode: 'next' | 'here' | 'label', label?: string) {
    this.mode = mode;
    this.label = label;
  }
}

const isSignal = (error: unknown) => error instanceof ExitSignal || error instanceof EndSignal || error instanceof GotoSignal || error instanceof ResumeSignal || error instanceof VbaSuspend;

const waitOf = (wait: VbaWait): Promise<unknown> => (wait instanceof VbaSuspend ? wait.wait : wait);

class FormSuspend extends VbaSuspend {}

type ProcArgs = Array<{ value: VbaValue; box?: Box; name?: string }>;

class Progress {
  values: Map<object, VbaValue> | null = null;
  calls: Map<object, Gen<VbaValue>> | null = null;
  failure: { error: unknown } | null = null;
}

interface ModuleRuntime {
  name: string;
  parsed: ParsedModule;
  vars: Map<string, Box>;
  procs: Map<string, Proc>;
  initialized: boolean;
  document?: string;
}

interface Frame {
  module: ModuleRuntime;
  proc: Proc;
  vars: Map<string, Box>;
  withStack: VbaValue[];
  onError: { mode: 'none' | 'resume' | 'label'; label?: string };
  inHandler: boolean;
  topBody: Stmt[];
}

const NUMERIC_TYPES = new Set(['integer', 'long', 'longlong', 'longptr', 'byte']);
const FIXED_STRING = /^string\*(\d+)$/;
const FLOAT_TYPES = new Set(['double', 'single', 'currency', 'decimal']);

const isPrimitiveType = (typeName: string) => NUMERIC_TYPES.has(typeName) || FLOAT_TYPES.has(typeName) || typeName === 'string' || typeName === 'boolean' || typeName === 'date' || FIXED_STRING.test(typeName);

function defaultFor(typeName: string): VbaValue {
  if (NUMERIC_TYPES.has(typeName) || FLOAT_TYPES.has(typeName)) return 0;
  if (typeName === 'string') return '';
  const fixed = FIXED_STRING.exec(typeName);
  if (fixed) return '\0'.repeat(Number(fixed[1]));
  if (typeName === 'boolean') return false;
  if (typeName === 'date') return new VbaDate(0);
  if (typeName === 'variant') return undefined;
  return NOTHING;
}

function coerce(value: VbaValue, typeName: string): VbaValue {
  if (typeName === 'variant' || typeName === 'object') return value;
  if (value instanceof VbaArray) return value;
  if (!isPrimitiveType(typeName)) return value;
  if (value instanceof VbaObject || value === NOTHING) return coerce(scalar(value), typeName);
  if (NUMERIC_TYPES.has(typeName)) {
    return toWholeNumber(value);
  }
  if (typeName === 'currency') return Math.abs(toNumber(value)) < 1e11 ? bankersRound(toNumber(value), 4) : toNumber(value);
  if (FLOAT_TYPES.has(typeName)) return toNumber(value);
  if (value instanceof VbaErrorValue) throw new VbaError(13, `Kiểu không khớp: giá trị lỗi ${value.code}`);
  if (typeName === 'string') return toStr(value);
  const fixed = FIXED_STRING.exec(typeName);
  if (fixed) return toStr(value).slice(0, Number(fixed[1])).padEnd(Number(fixed[1]));
  if (typeName === 'boolean') return toBool(value);
  if (typeName === 'date') {
    const v = scalar(value);
    if (v instanceof VbaDate) return v;
    if (typeof v === 'string') {
      const serial = parseDateText(v);
      if (serial === null) throw new VbaError(13, `"${v}" không phải ngày tháng`);
      return new VbaDate(serial);
    }
    return new VbaDate(toNumber(v));
  }
  return value;
}

export class VbaRunLimitError extends VbaError {}

export class VbaInterpreter {
  private readonly modules: ModuleRuntime[] = [];
  private readonly host: VbaHost;
  private readonly err = new VbaErrObject();
  private steps = 0;
  private startedAt = 0;
  private depth = 0;
  readonly maxSteps: number;
  readonly maxMilliseconds: number;
  readonly maxCalculationMilliseconds: number;
  private randomState = 0x2f6b9a51;
  private waitRequest: VbaWait | null = null;
  private progress: Progress | null = null;
  private calculationMilliseconds = 0;
  private activeRuns = 0;
  private sliceDepth = 0;

  constructor(sources: VbaModuleSource[], host: VbaHost, options: { maxSteps?: number; maxMilliseconds?: number; maxCalculationMilliseconds?: number } = {}) {
    this.host = host;
    this.maxSteps = options.maxSteps ?? 20_000_000;
    this.maxMilliseconds = options.maxMilliseconds ?? 60_000;
    this.maxCalculationMilliseconds = options.maxCalculationMilliseconds ?? 600_000;
    for (const source of sources) {
      let parsed: ParsedModule;
      try {
        parsed = parseModule(source.name, source.code);
      } catch (error) {
        if (error instanceof Error) error.message = `${source.name}: ${error.message}`;
        throw error;
      }
      const procs = new Map<string, Proc>();
      for (const proc of parsed.procs) {
        const key = proc.kind === 'let' || proc.kind === 'set' ? `${proc.name.toLowerCase()}#${proc.kind}` : proc.name.toLowerCase();
        procs.set(key, proc);
      }
      this.modules.push({ name: source.name, parsed, vars: new Map(), procs, initialized: false, document: source.document });
    }
  }

  procedures(): VbaProcedureInfo[] {
    return this.modules.flatMap((module) =>
      module.parsed.procs.map((proc) => ({ module: module.name, name: proc.name, kind: proc.kind, isPrivate: proc.isPrivate, paramCount: proc.params.length, line: proc.line }))
    );
  }

  private findProc(name: string, preferred?: ModuleRuntime): { module: ModuleRuntime; proc: Proc } | null {
    const lower = name.toLowerCase();
    const dot = lower.indexOf('.');
    if (dot > 0) {
      const moduleName = lower.slice(0, dot);
      const module = this.modules.find((item) => item.name.toLowerCase() === moduleName);
      const proc = module?.procs.get(lower.slice(dot + 1));
      return module && proc ? { module, proc } : null;
    }
    if (preferred?.procs.has(lower)) return { module: preferred, proc: preferred.procs.get(lower)! };
    for (const module of this.modules) {
      const proc = module.procs.get(lower);
      if (proc && !proc.isPrivate) return { module, proc };
    }
    return null;
  }

  private ensureModule(module: ModuleRuntime) {
    if (module.initialized) return;
    module.initialized = true;
    const frame = this.newFrame(module, { kind: 'sub', name: '(module)', params: [], body: [], isPrivate: true, line: 0, returnType: 'variant' }, module.vars);
    for (const statement of module.parsed.declarations) {
      const pending = this.execStmt(statement, frame);
      if (pending) drain(pending);
    }
  }

  resetModule(name: string) {
    const module = this.modules.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (!module) return;
    module.vars.clear();
    module.initialized = false;
  }

  resetAll() {
    for (const module of this.modules) {
      module.vars.clear();
      module.initialized = false;
    }
  }

  hasProcedure(module: string, proc: string): boolean {
    return !!this.findProc(`${module}.${proc}`);
  }

  get isRunning(): boolean {
    return this.sliceDepth > 0;
  }

  requestWait(wait: VbaWait) {
    this.waitRequest = this.waitRequest ? Promise.all([waitOf(this.waitRequest), waitOf(wait)]) : wait;
  }

  private newFrame(module: ModuleRuntime, proc: Proc, vars = new Map<string, Box>()): Frame {
    return { module, proc, vars, withStack: [], onError: { mode: 'none' }, inHandler: false, topBody: proc.body };
  }

  run(name: string, args: Array<VbaValue | Box> = []): VbaValue {
    const gen = this.runGen(name, args);
    this.enterSlice();
    try {
      return drain(gen);
    } finally {
      this.leaveSlice();
    }
  }

  runAsync(name: string, args: Array<VbaValue | Box> = []): Promise<VbaValue> {
    return this.drive(this.runGen(name, args));
  }

  private async drive(gen: Gen<VbaValue>, onSuspend?: (wait: VbaWait) => void): Promise<VbaValue> {
    const outer = this.progress;
    this.progress = null;
    this.enterSlice();
    let isOpen = true;
    try {
      let step: IteratorResult<VbaWait, VbaValue>;
      try {
        step = gen.next();
      } finally {
        this.progress = outer;
      }
      if (!step.done) onSuspend?.(step.value);
      while (!step.done) {
        const wait = step.value;
        const isCalculation = wait instanceof VbaSuspend;
        if (!isCalculation) {
          isOpen = false;
          this.leaveSlice();
        }
        const waitedFrom = Date.now();
        let failure: { error: unknown } | null = null;
        try {
          await waitOf(wait);
        } catch (error) {
          failure = { error };
        }
        if (isCalculation) {
          const waited = Date.now() - waitedFrom;
          this.startedAt += waited;
          this.calculationMilliseconds += waited;
          if (this.calculationMilliseconds > this.maxCalculationMilliseconds) {
            failure = { error: new VbaRunLimitError(1004, `Macro dừng: đã chờ tính lại công thức quá ${Math.round(this.maxCalculationMilliseconds / 60_000)} phút`) };
          }
        } else {
          this.steps = 0;
          this.startedAt = Date.now();
          this.calculationMilliseconds = 0;
          this.enterSlice();
          isOpen = true;
        }
        step = failure ? gen.throw(failure.error) : gen.next();
      }
      return step.value;
    } finally {
      if (isOpen) this.leaveSlice();
    }
  }

  runEvent(name: string, args: Array<VbaValue | Box> = []): Promise<VbaValue> {
    if (!this.sliceDepth) return this.runAsync(name, args);
    let nested: VbaWait | null = null;
    const running = this.drive(this.runGen(name, args), (wait) => (nested = wait));
    if (nested) {
      const finished = running.catch(() => undefined);
      this.requestWait((nested as VbaWait) instanceof VbaSuspend ? new VbaSuspend(finished) : finished);
    }
    return running;
  }

  private enterSlice() {
    if (this.sliceDepth === 0) this.host.beginSlice?.();
    this.sliceDepth += 1;
  }

  private leaveSlice() {
    this.sliceDepth -= 1;
    if (this.sliceDepth === 0) this.host.endSlice?.();
  }

  private *runGen(name: string, args: Array<VbaValue | Box>): Gen<VbaValue> {
    if (this.activeRuns === 0) {
      this.depth = 0;
      this.err.clear();
    }
    this.steps = 0;
    this.startedAt = Date.now();
    if (this.activeRuns === 0) this.calculationMilliseconds = 0;
    for (const module of this.modules) this.ensureModule(module);
    const target = this.findProc(name);
    if (!target) throw new VbaError(1004, `Không tìm thấy macro "${name}"`);
    this.activeRuns += 1;
    try {
      return yield* this.callProcGen(target.module, target.proc, args.map((value) => (value instanceof Box ? { value: value.v, box: value } : { value })), null);
    } catch (error) {
      if (error instanceof EndSignal) {
        this.resetAll();
        this.host.endAll?.();
        return undefined;
      }
      if (error instanceof ExitSignal) return undefined;
      throw error;
    } finally {
      this.activeRuns -= 1;
    }
  }

  private tick(line: number) {
    this.steps += 1;
    if (this.steps > this.maxSteps) throw new VbaRunLimitError(1004, `Macro dừng ở dòng ${line}: chạy quá ${this.maxSteps.toLocaleString('vi-VN')} bước, có thể bị vòng lặp vô hạn`);
    if ((this.steps & 0x3fff) === 0 && Date.now() - this.startedAt > this.maxMilliseconds) {
      throw new VbaRunLimitError(1004, `Macro dừng ở dòng ${line}: chạy quá ${Math.round(this.maxMilliseconds / 1000)} giây`);
    }
  }

  private callProc(module: ModuleRuntime, proc: Proc, args: ProcArgs | (() => ProcArgs), caller: Frame | null, site: object = proc): VbaValue {
    const progress = this.progress;
    const started = progress?.calls?.get(site);
    const gen = started ?? this.callProcGen(module, proc, typeof args === 'function' ? args() : args, caller);
    if (!progress) return drain(gen);
    const failure = progress.failure;
    progress.failure = null;
    progress.calls?.delete(site);
    const step = started && failure ? gen.throw(failure.error) : gen.next();
    if (step.done) {
      (progress.values ??= new Map()).set(site, step.value);
      return step.value;
    }
    progress.calls ??= new Map();
    progress.calls.set(site, gen);
    throw step.value instanceof VbaSuspend ? step.value : new FormSuspend(step.value);
  }

  private attempt<T>(progress: Progress, action: () => T): T {
    const outer = this.progress;
    this.progress = progress;
    try {
      return action();
    } finally {
      this.progress = outer;
    }
  }

  private *pause(suspend: VbaSuspend, progress: Progress): Gen {
    try {
      yield suspend instanceof FormSuspend ? suspend.wait : suspend;
    } catch (error) {
      if (!progress.calls?.size) throw error;
      progress.failure = { error };
    }
  }

  private *settled<T>(action: () => T): Gen<T> {
    const progress = new Progress();
    while (true) {
      let suspend: VbaSuspend;
      try {
        return this.attempt(progress, action);
      } catch (error) {
        if (!(error instanceof VbaSuspend)) throw error;
        suspend = error;
      }
      yield* this.pause(suspend, progress);
    }
  }

  private *callProcGen(module: ModuleRuntime, proc: Proc, args: ProcArgs, _caller: Frame | null): Gen<VbaValue> {
    this.depth += 1;
    if (this.depth > 400) throw new VbaError(28, 'Hết bộ nhớ ngăn xếp: gọi đệ quy quá sâu');
    try {
      const frame = this.newFrame(module, proc);
      const positional = args.filter((item) => !item.name);
      proc.params.forEach((param, index) => {
        const key = param.name.toLowerCase();
        if (param.paramArray) {
          frame.vars.set(key, new Box(VbaArray.fromList(positional.slice(index).map((item) => item.value))));
          return;
        }
        const named = args.find((item) => item.name === key);
        const supplied = named ?? positional[index];
        if (!supplied || supplied.value === MISSING) {
          if (!param.optional) throw new VbaError(450, `Thiếu đối số "${param.name}" khi gọi ${proc.name}`);
          if (param.defaultExpr) frame.vars.set(key, new Box(coerce(this.evalValue(param.defaultExpr, frame), param.typeName), param.typeName));
          else frame.vars.set(key, param.typeName === 'variant' || param.isArray ? new Box(MISSING) : new Box(this.initialValue(param.typeName, module), param.typeName));
          return;
        }
        const converts = supplied.box instanceof SlotBox && param.typeName !== 'variant' && param.typeName !== supplied.box.typeName;
        if (supplied.box && !param.byVal && !converts) frame.vars.set(key, supplied.box);
        else if (supplied.value instanceof VbaArray) frame.vars.set(key, new Box(param.byVal ? supplied.value.clone() : supplied.value, param.typeName));
        else frame.vars.set(key, new Box(coerce(supplied.value, param.typeName), param.typeName));
      });
      if (proc.kind === 'function' || proc.kind === 'get') frame.vars.set(proc.name.toLowerCase(), new Box(this.initialValue(proc.returnType, module), proc.returnType));
      try {
        yield* this.execBlock(proc.body, frame);
      } catch (error) {
        if (error instanceof GotoSignal) throw new VbaError(1004, `Không có nhãn "${error.label}" trong ${proc.name}`);
        if (!(error instanceof ExitSignal) || !['sub', 'function', 'property'].includes(error.what)) throw error;
      }
      if (proc.kind === 'function' || proc.kind === 'get') return frame.vars.get(proc.name.toLowerCase())?.v;
      return undefined;
    } finally {
      this.depth -= 1;
    }
  }

  private *runHandler(frame: Frame): Gen {
    const start = frame.topBody.findIndex((statement) => statement.k === 'label' && statement.name === frame.onError.label);
    if (start < 0) throw new GotoSignal(frame.onError.label!);
    yield* this.execBlock(frame.topBody, frame, start + 1);
    throw new ExitSignal('sub');
  }

  private *execBlock(body: Stmt[], frame: Frame, handlerStart = 0): Gen {
    const isTop = body === frame.topBody;
    let labels: Map<string, number> | null = null;
    const labelIndex = (name: string) => {
      if (!labels) {
        labels = new Map();
        body.forEach((statement, index) => {
          if (statement.k === 'label') labels!.set(statement.name, index);
        });
      }
      return labels.get(name);
    };
    let index = handlerStart;
    let failedAt = -1;
    while (index < body.length) {
      const statement = body[index];
      try {
        const progress = new Progress();
        let pending: Gen<unknown> | void;
        while (true) {
          let suspend: VbaSuspend;
          try {
            pending = this.attempt(progress, () => this.execStmt(statement, frame));
            break;
          } catch (error) {
            if (!(error instanceof VbaSuspend)) throw error;
            suspend = error;
          }
          yield* this.pause(suspend, progress);
        }
        if (pending) yield* pending;
        if (this.waitRequest) {
          const wait = this.waitRequest;
          this.waitRequest = null;
          yield wait;
        }
        index += 1;
      } catch (thrown) {
        let error: unknown = thrown;
        if (!isSignal(error)) {
          const vbaError = this.toVbaError(error, statement.line, frame);
          if (vbaError instanceof VbaRunLimitError) throw vbaError;
          if (frame.onError.mode === 'resume') {
            this.err.capture(vbaError);
            index += 1;
            continue;
          }
          if (frame.onError.mode !== 'label' || frame.inHandler) throw vbaError;
          this.err.capture(vbaError);
          frame.inHandler = true;
          failedAt = index;
          const handler = labelIndex(frame.onError.label!);
          if (handler !== undefined) {
            index = handler + 1;
            continue;
          }
          try {
            yield* this.runHandler(frame);
          } catch (signal) {
            if (!isSignal(signal)) throw signal;
            error = signal;
          }
        }
        if (error instanceof ResumeSignal) {
          if (failedAt < 0) {
            if (isTop && !handlerStart) throw new VbaError(20, 'Resume khi không có lỗi nào đang xử lý');
            throw error;
          }
          const resumedAt = failedAt;
          failedAt = -1;
          frame.inHandler = false;
          this.err.clear();
          if (error.mode !== 'label') {
            index = error.mode === 'next' ? resumedAt + 1 : resumedAt;
            continue;
          }
          error = new GotoSignal(error.label!);
        }
        if (error instanceof GotoSignal) {
          const target = labelIndex(error.label);
          if (target === undefined || target + 1 < handlerStart) throw error;
          index = target + 1;
          continue;
        }
        throw error;
      }
    }
  }

  private isBranchTaken(condition: Expr, frame: Frame, line: number): boolean {
    try {
      return toBool(this.evalValue(condition, frame) ?? false);
    } catch (error) {
      if (isSignal(error)) throw error;
      const vbaError = this.toVbaError(error, line, frame);
      if (frame.onError.mode !== 'resume' || vbaError instanceof VbaRunLimitError) throw vbaError;
      this.err.capture(vbaError);
      return true;
    }
  }

  private toVbaError(error: unknown, line: number, frame: Frame): VbaError {
    if (error instanceof VbaError) {
      if (!error.line) {
        error.line = line;
        error.source ||= `${frame.module.name}.${frame.proc.name}`;
      }
      return error;
    }
    const wrapped = new VbaError(1004, error instanceof Error ? error.message : String(error));
    wrapped.line = line;
    wrapped.source = `${frame.module.name}.${frame.proc.name}`;
    return wrapped;
  }

  private execStmt(statement: Stmt, frame: Frame): Gen<unknown> | void {
    this.tick(statement.line);
    switch (statement.k) {
      case 'dim':
        for (const item of statement.items) this.declare(item, frame, statement.isStatic);
        return;
      case 'const':
        for (const item of statement.items) frame.vars.set(item.name.toLowerCase(), new Box(this.evalValue(item.expr, frame)));
        return;
      case 'redim':
        for (const item of statement.items) this.redim(item, frame, statement.preserve);
        return;
      case 'erase':
        for (const name of statement.names) {
          const box = this.lookupBox(name.toLowerCase(), frame);
          if (box?.v instanceof VbaArray) box.v = this.newArray(box.v.bounds, box.typeName, frame.module);
        }
        return;
      case 'assign':
        this.assign(statement.target, statement.expr, statement.isSet, frame);
        return;
      case 'call':
        return this.evalCallStatement(statement.expr, frame);
      case 'if': {
        for (const branch of statement.branches) {
          if (this.isBranchTaken(branch.cond, frame, statement.line)) return this.execBlock(branch.body, frame);
        }
        return statement.elseBody ? this.execBlock(statement.elseBody, frame) : undefined;
      }
      case 'for':
        return this.execFor(statement, frame);
      case 'foreach':
        return this.execForEach(statement, frame);
      case 'do':
        return this.execDo(statement, frame);
      case 'select':
        return this.execSelect(statement, frame);
      case 'with':
        return this.execWith(statement, frame);
      case 'exit':
        throw new ExitSignal(statement.what);
      case 'end':
        throw new EndSignal();
      case 'onerror':
        if (statement.mode !== 'reset') frame.onError = statement.mode === 'goto0' ? { mode: 'none' } : statement.mode === 'resume' ? { mode: 'resume' } : { mode: 'label', label: statement.label };
        if (statement.mode !== 'label') this.err.clear();
        frame.inHandler = false;
        return;
      case 'goto':
        throw new GotoSignal(statement.label);
      case 'resume':
        throw new ResumeSignal(statement.mode, statement.label);
      case 'print':
        this.host.print(statement.args.map((expr) => toStr(this.evalValue(expr, frame))).join(' '));
        return;
      case 'label':
      case 'nop':
        return;
    }
  }

  private *execWith(statement: Extract<Stmt, { k: 'with' }>, frame: Frame): Gen {
    frame.withStack.push(yield* this.settled(() => this.evalExpr(statement.obj, frame)));
    try {
      yield* this.execBlock(statement.body, frame);
    } finally {
      frame.withStack.pop();
    }
  }

  private declare(item: DimItem, frame: Frame, isStatic: boolean) {
    const key = item.name.toLowerCase();
    if (isStatic && frame.module.vars.has(`${frame.proc.name.toLowerCase()}::${key}`)) {
      frame.vars.set(key, frame.module.vars.get(`${frame.proc.name.toLowerCase()}::${key}`)!);
      return;
    }
    let value: VbaValue;
    if (item.isArray) value = item.bounds ? this.newArray(this.evalBounds(item.bounds, frame), item.typeName, frame.module) : new VbaArray([]);
    else if (item.isNew) value = this.createNew(item.typeName, frame);
    else value = this.initialValue(item.typeName, frame.module);
    const box = new Box(value, item.isArray ? 'variant' : item.typeName);
    if (item.isArray) box.typeName = item.typeName;
    frame.vars.set(key, box);
    if (isStatic) frame.module.vars.set(`${frame.proc.name.toLowerCase()}::${key}`, box);
  }

  private initialValue(typeName: string, module: ModuleRuntime): VbaValue {
    if (isPrimitiveType(typeName) || typeName === 'variant' || typeName === 'object') return defaultFor(typeName);
    const [scope, bare] = typeName.includes('.') ? typeName.split('.') : ['', typeName];
    const owner = [module, ...this.modules].find((item) => item.parsed.types.has(bare) && (!scope || item.name.toLowerCase() === scope));
    if (!owner) return defaultFor(typeName);
    const frame = this.newFrame(owner, { kind: 'sub', name: '(type)', params: [], body: [], isPrivate: true, line: 0, returnType: 'variant' });
    const record = new VbaRecord(bare, coerce);
    for (const field of owner.parsed.types.get(bare)!) {
      this.declare(field, frame, false);
      const box = frame.vars.get(field.name.toLowerCase())!;
      record.fields.set(field.name.toLowerCase(), { value: box.v, typeName: box.typeName });
    }
    return record;
  }

  private newArray(bounds: VbaArray['bounds'], typeName: string, module: ModuleRuntime): VbaArray {
    const first = this.initialValue(typeName, module);
    const array = new VbaArray(bounds, first);
    if (first instanceof VbaRecord) array.data = array.data.map(() => first.clone());
    return array;
  }

  private evalBounds(bounds: NonNullable<DimItem['bounds']>, frame: Frame) {
    return bounds.map((bound) => ({
      lb: bound.lower ? toInteger(this.evalValue(bound.lower, frame)) : frame.module.parsed.optionBase,
      ub: toInteger(this.evalValue(bound.upper, frame)),
    }));
  }

  private redim(item: RedimItem, frame: Frame, preserve: boolean) {
    const key = item.name.toLowerCase();
    let box = item.target ? this.referenceOf(item.target, frame) : this.lookupBox(key, frame);
    if (!box && item.target) throw new VbaError(438, `Không có trường mảng "${item.name}" để ReDim`);
    if (!box) {
      box = new Box(undefined, item.typeName);
      frame.vars.set(key, box);
    }
    if (!item.bounds) throw new VbaError(5, 'ReDim cần kích thước');
    const typeName = item.typeName !== 'variant' ? item.typeName : box.typeName;
    const next = this.newArray(this.evalBounds(item.bounds, frame), typeName, frame.module);
    const previous = box.v;
    if (preserve && previous instanceof VbaArray && previous.data.length) {
      if (previous.bounds.length === 1) {
        for (let i = previous.bounds[0].lb; i <= Math.min(previous.bounds[0].ub, next.bounds[0].ub); i++) next.set([i], previous.get([i]));
      } else {
        const rows = previous.bounds[0];
        const columns = previous.bounds[1];
        for (let r = rows.lb; r <= Math.min(rows.ub, next.bounds[0].ub); r++) {
          for (let c = columns.lb; c <= Math.min(columns.ub, next.bounds[1].ub); c++) next.set([r, c], previous.get([r, c]));
        }
      }
    }
    box.v = next;
    box.typeName = typeName;
  }

  private createNew(typeName: string, _frame: Frame): VbaValue {
    const name = typeName.toLowerCase();
    if (name === 'collection' || name === 'vba.collection') return new VbaCollection();
    if (name === 'dictionary' || name === 'scripting.dictionary') return new VbaDictionary();
    const created = this.host.createObject(name);
    if (created) return created;
    throw new VbaError(429, `Chưa hỗ trợ tạo đối tượng "${typeName}"`);
  }

  private lookupBox(name: string, frame: Frame): Box | undefined {
    const local = frame.vars.get(name);
    if (local) return local;
    const moduleVar = frame.module.vars.get(name);
    if (moduleVar) return moduleVar;
    for (const module of this.modules) {
      if (module === frame.module) continue;
      const box = module.vars.get(name);
      if (box) return box;
    }
    return undefined;
  }

  private *execFor(statement: Extract<Stmt, { k: 'for' }>, frame: Frame): Gen {
    const key = statement.varName.toLowerCase();
    let box = this.lookupBox(key, frame);
    if (!box) {
      if (frame.module.parsed.optionExplicit) throw new VbaError(1004, `Biến chưa khai báo: ${statement.varName} (Option Explicit)`);
      box = new Box(undefined);
      frame.vars.set(key, box);
    }
    const bound = (value: VbaValue) => toNumber(isPrimitiveType(box.typeName) ? coerce(value, box.typeName) : value);
    const [start, end, step] = yield* this.settled(() => [
      toNumber(this.evalValue(statement.from, frame)),
      bound(this.evalValue(statement.to, frame)),
      statement.step ? bound(this.evalValue(statement.step, frame)) : 1,
    ]);
    box.v = coerce(start, box.typeName);
    while (step >= 0 ? toNumber(box.v) <= end : toNumber(box.v) >= end) {
      try {
        yield* this.execBlock(statement.body, frame);
      } catch (error) {
        if (error instanceof ExitSignal && error.what === 'for') return;
        throw error;
      }
      box.v = coerce(toNumber(box.v) + step, box.typeName);
      this.tick(statement.line);
    }
  }

  private *execForEach(statement: Extract<Stmt, { k: 'foreach' }>, frame: Frame): Gen {
    const key = statement.varName.toLowerCase();
    let box = this.lookupBox(key, frame);
    if (!box) {
      box = new Box(undefined);
      frame.vars.set(key, box);
    }
    const source = yield* this.settled(() => this.evalExpr(statement.coll, frame));
    let items: VbaValue[];
    if (source instanceof VbaArray) items = source.columnFirst();
    else if (source instanceof VbaObject) items = source.items();
    else throw new VbaError(92, 'For Each cần một mảng, Collection hoặc vùng ô');
    for (const item of items) {
      box.v = item;
      try {
        yield* this.execBlock(statement.body, frame);
      } catch (error) {
        if (error instanceof ExitSignal && error.what === 'for') return;
        throw error;
      }
    }
  }

  private *execDo(statement: Extract<Stmt, { k: 'do' }>, frame: Frame): Gen {
    const holds = (condition: { until: boolean; cond: Expr }) => {
      const value = toBool(this.evalValue(condition.cond, frame) ?? false);
      return condition.until ? !value : value;
    };
    while (true) {
      if (statement.pre && !(yield* this.settled(() => holds(statement.pre!)))) return;
      try {
        yield* this.execBlock(statement.body, frame);
      } catch (error) {
        if (error instanceof ExitSignal && error.what === 'do') return;
        throw error;
      }
      if (statement.post && !(yield* this.settled(() => holds(statement.post!)))) return;
      this.tick(statement.line);
    }
  }

  private *execSelect(statement: Extract<Stmt, { k: 'select' }>, frame: Frame): Gen {
    const textCompare = frame.module.parsed.optionCompareText;
    const body = yield* this.settled(() => {
      const subject = this.evalValue(statement.expr, frame);
      const matched = statement.cases.find((item) =>
        item.tests.some((test) => {
          if (test.kind === 'value') return compareValues(subject, this.evalValue(test.e, frame), textCompare) === 0;
          if (test.kind === 'range') {
            return compareValues(subject, this.evalValue(test.from, frame), textCompare) >= 0 && compareValues(subject, this.evalValue(test.to, frame), textCompare) <= 0;
          }
          return toBool(binaryOp(test.op, subject, this.evalValue(test.e, frame), textCompare) ?? false);
        }),
      );
      return matched ? matched.body : statement.elseBody;
    });
    if (body) yield* this.execBlock(body, frame);
  }

  private evalArgs(args: Arg[], frame: Frame): VbaArgs {
    return {
      values: args.map((item) => (item.expr ? this.evalExpr(item.expr, frame) : MISSING)),
      names: args.map((item) => item.name),
    };
  }

  private moduleNamed(name: string, frame: Frame): ModuleRuntime | undefined {
    if (this.lookupBox(name, frame) || this.findProc(name, frame.module)) return undefined;
    return name === 'me' ? frame.module : this.modules.find((item) => item.name.toLowerCase() === name);
  }

  private referenceOf(expr: Expr, frame: Frame, recordsOnly = false): Box | null {
    if (expr.t === 'id') return this.lookupBox(expr.name, frame) ?? null;
    if (expr.t === 'member') {
      const module = expr.obj?.t === 'id' ? this.moduleNamed(expr.obj.name, frame) : undefined;
      if (module) return module.vars.get(expr.name) ?? null;
      const owner = expr.obj ? this.referenceOf(expr.obj, frame, true)?.v : this.withTarget(frame);
      const field = owner instanceof VbaRecord ? owner.fields.get(expr.name) : undefined;
      return field ? new SlotBox(() => field.value, (value) => (field.value = value), field.typeName) : null;
    }
    if (expr.t !== 'call') return null;
    const target = this.referenceOf(expr.callee, frame);
    const array = target?.v;
    if (!target || !(array instanceof VbaArray) || (recordsOnly && !(array.data[0] instanceof VbaRecord))) return null;
    const position = array.offset(this.evalArgs(expr.args, frame).values.map((item) => toInteger(item)));
    return new SlotBox(() => array.data[position], (value) => (array.data[position] = value), target.typeName);
  }

  private procArgs(args: Arg[], frame: Frame): Array<{ value: VbaValue; box?: Box; name?: string }> {
    return args.map((item): { value: VbaValue; box?: Box; name?: string } => {
      if (!item.expr) return { value: MISSING as VbaValue, name: item.name };
      const box = this.referenceOf(item.expr, frame);
      if (box) return { value: box.v, box, name: item.name };
      return { value: this.evalExpr(item.expr, frame), name: item.name };
    });
  }

  evalValue(expr: Expr, frame: Frame): VbaValue {
    const value = this.evalExpr(expr, frame);
    return value instanceof VbaObject ? scalar(value) : value;
  }

  private withTarget(frame: Frame): VbaValue {
    const target = frame.withStack[frame.withStack.length - 1];
    if (target === undefined) throw new VbaError(91, 'Dấu "." đứng đầu nhưng không nằm trong khối With');
    return target;
  }

  private objectOf(value: VbaValue, name: string): VbaObject {
    if (value instanceof VbaObject) return value;
    if (value === NOTHING) throw new VbaError(91, `Biến đối tượng chưa được gán khi dùng ".${name}"`);
    throw new VbaError(424, `Cần một đối tượng trước ".${name}"`);
  }

  private evalExpr(expr: Expr, frame: Frame): VbaValue {
    const progress = this.progress;
    if (progress?.values?.has(expr)) return progress.values.get(expr);
    const value = this.computeExpr(expr, frame);
    if (progress && (expr.t === 'call' || expr.t === 'member')) (progress.values ??= new Map()).set(expr, value);
    return value;
  }

  private computeExpr(expr: Expr, frame: Frame): VbaValue {
    switch (expr.t) {
      case 'num':
        return expr.v;
      case 'str':
        return expr.v;
      case 'date': {
        const serial = parseDateText(expr.v, 'mdy');
        if (serial === null) throw new VbaError(13, `Ngày "#${expr.v}#" không hợp lệ`);
        return new VbaDate(serial);
      }
      case 'bracket':
        return this.host.evaluateBracket(expr.text);
      case 'id':
        return this.resolveName(expr.name, frame, undefined, expr);
      case 'member': {
        const owner = expr.obj ? this.evalExpr(expr.obj, frame) : this.withTarget(frame);
        return this.memberGet(owner, expr.name, { values: [], names: [] }, expr);
      }
      case 'bang': {
        const owner = this.objectOf(this.evalExpr(expr.obj, frame), expr.name);
        return owner.defaultGet({ values: [expr.name], names: [undefined] });
      }
      case 'call':
        return this.evalCall(expr, frame);
      case 'bin': {
        if (expr.op === 'is') return binaryOp('is', this.evalExpr(expr.l, frame), this.evalExpr(expr.r, frame), false);
        return binaryOp(expr.op, this.evalExpr(expr.l, frame), this.evalExpr(expr.r, frame), frame.module.parsed.optionCompareText);
      }
      case 'un':
        return unaryOp(expr.op, this.evalExpr(expr.e, frame));
      case 'paren':
        return this.evalExpr(expr.e, frame);
      case 'new':
        return this.createNew(expr.typeName, frame);
      case 'typeof': {
        const value = this.evalExpr(expr.e, frame);
        if (value === NOTHING || !(value instanceof VbaObject)) return false;
        const wanted = expr.typeName.slice(expr.typeName.lastIndexOf('.') + 1);
        return wanted === 'object' || typeNameOf(value).toLowerCase() === wanted;
      }
    }
  }

  private macroCall(args: VbaArgs): { module: ModuleRuntime; proc: Proc; args: ProcArgs } {
    const name = toStr(args.values[0]);
    const target = this.findProc(name.replace(/^.*!/, '').replace(/^'|'$/g, ''));
    if (!target) throw new VbaError(1004, `Không tìm thấy macro "${name}"`);
    return { ...target, args: args.values.slice(1).map((value) => ({ value })) };
  }

  documentOf(module: ModuleRuntime): VbaObject | null {
    if (!module.document) return null;
    const requested = this.waitRequest;
    const document = this.host.documentObject?.(module.document) ?? null;
    if (this.progress && !requested && this.waitRequest instanceof VbaSuspend) {
      const initializing = this.waitRequest;
      this.waitRequest = null;
      throw initializing;
    }
    return document;
  }

  private moduleValue(module: ModuleRuntime): VbaValue {
    const document = this.documentOf(module);
    if (document && module.procs.size === 0 && module.vars.size === 0) return document;
    return new ModuleObject(this, module, document);
  }

  invokeModule(module: ModuleRuntime, name: string, args: VbaArgs, site?: object): VbaValue {
    const proc = module.procs.get(name);
    if (!proc) {
      const box = module.vars.get(name);
      if (box) return this.applyArgs(box.v, args, name);
      throw new VbaError(438, `Module ${module.name} không có "${name}"`);
    }
    return this.callProc(module, proc, args.values.map((value, index) => ({ value, name: args.names[index] })), null, site);
  }

  private memberGet(owner: VbaValue, name: string, args: VbaArgs, site: object): VbaValue {
    if (owner === this.host.application && name === 'run') {
      const call = this.macroCall(args);
      return this.callProc(call.module, call.proc, call.args, null, site);
    }
    if (owner instanceof ModuleObject) return owner.get(name, args, site);
    if (owner instanceof VbaArray) throw new VbaError(424, `Mảng không có thành phần ".${name}"`);
    return this.objectOf(owner, name).get(name, args);
  }

  private builtinContext(frame: Frame): BuiltinContext {
    return {
      msgBox: (prompt, buttons, title) => this.host.msgBox(prompt, buttons, title),
      inputBox: (prompt, title, defaultValue) => this.host.inputBox(prompt, title, defaultValue),
      textCompare: frame.module.parsed.optionCompareText,
      optionBase: frame.module.parsed.optionBase,
      random: () => {
        this.randomState = (this.randomState * 1103515245 + 12345) & 0x7fffffff;
        return Math.random();
      },
    };
  }

  private resolveName(name: string, frame: Frame, args?: Arg[], site?: object): VbaValue {
    const box = this.lookupBox(name, frame);
    const isSelfCall = !!args && frame.proc.name.toLowerCase() === name && (frame.proc.kind === 'function' || frame.proc.kind === 'get') && frame.vars.get(name) === box;
    if (box && !isSelfCall) {
      if (!args) return box.v === MISSING ? undefined : box.v;
      return this.applyArgs(box.v, this.evalArgs(args, frame), name);
    }
    if (name === 'err') return args ? this.err.get('number', this.evalArgs(args, frame)) : this.err;
    if (name === 'me' && !args) return this.moduleValue(frame.module);
    const target = this.findProc(name, frame.module);
    if (target) return this.callProc(target.module, target.proc, () => this.procArgs(args ?? [], frame), frame, site);
    const moduleRuntime = this.modules.find((item) => item.name.toLowerCase() === name);
    if (moduleRuntime && !args) return this.moduleValue(moduleRuntime);
    if ((name === 'unload' || name === 'load') && args?.length) {
      const subject = this.evalExpr(args[0].expr ?? { t: 'str', v: '' }, frame);
      const object = subject instanceof ModuleObject ? subject.documentObject : subject;
      if (object instanceof VbaObject) {
        if (name === 'unload') object.unload?.();
        else object.load?.();
      }
      return undefined;
    }
    const document = this.documentOf(frame.module);
    if (document?.hasMember?.(name)) return document.get(name, this.evalArgs(args ?? [], frame));
    if (name === 'createobject' || name === 'getobject') {
      const progId = toStr(this.evalValue(args?.[0]?.expr ?? { t: 'str', v: '' }, frame));
      return this.createNew(progId, frame);
    }
    if (name === 'debug') return new DebugObject(this.host);
    const builtin = Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : null;
    if (builtin) return builtin(this.evalArgs(args ?? [], frame), this.builtinContext(frame));
    if (Object.hasOwn(CONSTANTS, name)) {
      if (args) throw new VbaError(13, `"${name}" là hằng số, không gọi được`);
      return CONSTANTS[name];
    }
    if (this.host.application.hasGlobal(name)) return this.host.application.get(name, this.evalArgs(args ?? [], frame));
    if (frame.module.parsed.optionExplicit) throw new VbaError(1004, `Biến chưa khai báo: ${name} (Option Explicit)`);
    if (args) throw new VbaError(35, `Không tìm thấy hàm hoặc thủ tục "${name}"`);
    const created = new Box(undefined);
    frame.vars.set(name, created);
    return undefined;
  }

  private applyArgs(value: VbaValue, args: VbaArgs, name: string): VbaValue {
    if (!args.values.length) return value;
    if (value instanceof VbaArray) return value.get(args.values.map((item) => toInteger(item)));
    if (value instanceof VbaObject) return value.defaultGet(args);
    throw new VbaError(13, `"${name}" không phải mảng hay đối tượng nên không nhận chỉ số`);
  }

  private evalCall(expr: Extract<Expr, { t: 'call' }>, frame: Frame): VbaValue {
    const callee = expr.callee;
    if (callee.t === 'id') return this.resolveName(callee.name, frame, expr.args, expr);
    if (callee.t === 'member') {
      const owner = callee.obj ? this.evalExpr(callee.obj, frame) : this.withTarget(frame);
      if (owner instanceof ModuleObject && owner.hasProc(callee.name)) return this.callProc(owner.module, owner.procFor(callee.name), () => this.procArgs(expr.args, frame), frame, expr);
      return this.memberGet(owner, callee.name, this.evalArgs(expr.args, frame), expr);
    }
    const value = this.evalExpr(callee, frame);
    return this.applyArgs(value, this.evalArgs(expr.args, frame), 'biểu thức');
  }

  private evalCallStatement(expr: Expr, frame: Frame): Gen<VbaValue> | void {
    if (expr.t === 'id') {
      const target = this.findProc(expr.name, frame.module);
      if (target) return this.callProcGen(target.module, target.proc, [], frame);
    }
    if (expr.t === 'call' && expr.callee.t === 'id' && !this.lookupBox(expr.callee.name, frame)) {
      const target = this.findProc(expr.callee.name, frame.module);
      if (target) return this.callProcGen(target.module, target.proc, this.procArgs(expr.args, frame), frame);
    }
    const member = expr.t === 'member' ? { obj: expr.obj, name: expr.name, args: [] as Arg[] } : expr.t === 'call' && expr.callee.t === 'member' ? { obj: expr.callee.obj, name: expr.callee.name, args: expr.args } : null;
    if (member) {
      const owner = member.obj ? this.evalExpr(member.obj, frame) : this.withTarget(frame);
      if (owner instanceof ModuleObject && owner.module.procs.has(member.name)) return this.callProcGen(owner.module, owner.procFor(member.name), this.procArgs(member.args, frame), frame);
      if (owner === this.host.application && member.name === 'run') {
        const call = this.macroCall(this.evalArgs(member.args, frame));
        return this.callProcGen(call.module, call.proc, call.args, null);
      }
      this.memberGet(owner, member.name, this.evalArgs(member.args, frame), expr);
      return;
    }
    this.evalExpr(expr, frame);
  }

  assignProperty(name: string, module: ModuleRuntime, args: VbaValue[], value: VbaValue, isSet: boolean, isQualified = false, site?: object): boolean {
    const key = `${name}#${isSet ? 'set' : 'let'}`;
    const proc = module.procs.get(key);
    const target = proc ? { module, proc } : isQualified ? null : this.findProc(key);
    if (!target) return false;
    const supplied: VbaValue[] = [...args, value];
    this.callProc(target.module, target.proc, supplied.map((item) => ({ value: item })), null, site);
    return true;
  }

  assignModuleVar(name: string, module: ModuleRuntime, args: VbaArgs, value: VbaValue): boolean {
    const box = module.vars.get(name);
    if (!box) return false;
    if (args.values.length) {
      if (box.v instanceof VbaArray) box.v.set(args.values.map((item) => toInteger(item)), value instanceof VbaArray ? value.clone() : coerce(value, box.typeName));
      else if (box.v instanceof VbaObject) box.v.defaultSet(args, value);
      else return false;
      return true;
    }
    box.v = value instanceof VbaArray ? value.clone() : coerce(value, box.typeName);
    return true;
  }

  private assign(target: Expr, valueExpr: Expr, isSet: boolean, frame: Frame) {
    let value = this.evalExpr(valueExpr, frame);
    if (!isSet && value instanceof VbaObject) value = value instanceof VbaRecord ? value.clone() : scalar(value);
    if (isSet && !(value instanceof VbaObject) && value !== NOTHING) throw new VbaError(424, 'Set cần một đối tượng ở vế phải');
    switch (target.t) {
      case 'id': {
        const box = this.lookupBox(target.name, frame);
        if (box) {
          if (!isSet && box.v instanceof VbaObject && !(value instanceof VbaObject) && !(box.v instanceof VbaCollection) && !(box.v instanceof VbaDictionary)) {
            box.v.defaultSet({ values: [], names: [] }, value);
            return;
          }
          box.v = !isSet && value instanceof VbaArray ? value.clone() : coerce(value, box.typeName);
          return;
        }
        if (this.assignProperty(target.name, frame.module, [], value, isSet, false, target)) return;
        if (this.host.application.hasGlobal(target.name)) {
          this.host.application.set(target.name, { values: [], names: [] }, value);
          return;
        }
        const document = this.documentOf(frame.module);
        if (document?.hasMember?.(target.name)) {
          if (!document.set(target.name, { values: [], names: [] }, value)) this.objectOf(document.get(target.name, { values: [], names: [] }), target.name).defaultSet({ values: [], names: [] }, value);
          return;
        }
        if (frame.module.parsed.optionExplicit) throw new VbaError(1004, `Biến chưa khai báo: ${target.name} (Option Explicit)`);
        frame.vars.set(target.name, new Box(value));
        return;
      }
      case 'member': {
        const owner = this.objectOf(target.obj ? this.evalExpr(target.obj, frame) : this.withTarget(frame), target.name);
        if (!owner.set(target.name, { values: [], names: [] }, value)) {
          throw new VbaError(438, `Không gán được ${owner.typeName}.${target.name}`);
        }
        return;
      }
      case 'bang': {
        const owner = this.objectOf(this.evalExpr(target.obj, frame), target.name);
        owner.defaultSet({ values: [target.name], names: [undefined] }, value);
        return;
      }
      case 'bracket':
        this.objectOf(this.host.evaluateBracket(target.text), target.text).defaultSet({ values: [], names: [] }, value);
        return;
      case 'call': {
        const callee = target.callee;
        if (callee.t === 'id' && /^mid\$?$/i.test(callee.name) && !this.lookupBox(callee.name, frame) && target.args.length >= 2 && target.args[0].expr) {
          const subject = target.args[0].expr;
          const text = toStr(this.evalValue(subject, frame));
          const start = toInteger(this.evalValue(target.args[1].expr as Expr, frame));
          if (start < 1) throw new VbaError(5, 'Mid: vị trí bắt đầu phải >= 1');
          const replacement = toStr(value);
          const lengthExpr = target.args[2]?.expr;
          const limit = lengthExpr ? Math.max(0, toInteger(this.evalValue(lengthExpr, frame))) : replacement.length;
          const count = Math.min(limit, replacement.length, Math.max(0, text.length - (start - 1)));
          this.assign(subject, { t: 'str', v: text.slice(0, start - 1) + replacement.slice(0, count) + text.slice(start - 1 + count) } as Expr, false, frame);
          return;
        }
        const args = this.evalArgs(target.args, frame);
        if (callee.t === 'id') {
          const box = this.lookupBox(callee.name, frame);
          if (box?.v instanceof VbaArray) {
            box.v.set(args.values.map((item) => toInteger(item)), value instanceof VbaArray ? value.clone() : coerce(value, box.typeName));
            return;
          }
          if (box?.v instanceof VbaObject) {
            box.v.defaultSet(args, value);
            return;
          }
          if (box) throw new VbaError(13, `"${callee.name}" không phải mảng`);
          if (this.assignProperty(callee.name, frame.module, args.values, value, isSet, false, target)) return;
          if (this.host.application.hasGlobal(callee.name)) {
            const result = this.host.application.get(callee.name, args);
            this.objectOf(result, callee.name).defaultSet({ values: [], names: [] }, value);
            return;
          }
          throw new VbaError(9, `Mảng "${callee.name}" chưa được khai báo`);
        }
        if (callee.t === 'member') {
          const owner = this.objectOf(callee.obj ? this.evalExpr(callee.obj, frame) : this.withTarget(frame), callee.name);
          if (owner.set(callee.name, args, value)) return;
          const result = owner.get(callee.name, args);
          this.objectOf(result, callee.name).defaultSet({ values: [], names: [] }, value);
          return;
        }
        const result = this.evalExpr(target, frame);
        this.objectOf(result, 'giá trị').defaultSet({ values: [], names: [] }, value);
        return;
      }
      default:
        throw new VbaError(424, 'Vế trái của phép gán không hợp lệ');
    }
  }
}

class ModuleObject extends VbaObject {
  readonly typeName: string;
  readonly module: ModuleRuntime;
  private readonly interpreter: VbaInterpreter;
  private readonly document: VbaObject | null;
  get documentObject(): VbaObject | null {
    return this.document;
  }
  constructor(interpreter: VbaInterpreter, module: ModuleRuntime, document: VbaObject | null = null) {
    super();
    this.interpreter = interpreter;
    this.module = module;
    this.document = document;
    this.typeName = document?.typeName ?? 'Module';
  }
  hasProc(name: string): boolean {
    return this.module.procs.has(name) || (!this.document && !this.module.vars.has(name));
  }
  get(name: string, args: VbaArgs, site?: object): VbaValue {
    if (this.document && !this.module.procs.has(name) && !this.module.vars.has(name)) return this.document.get(name, args);
    return this.interpreter.invokeModule(this.module, name, args, site);
  }
  set(name: string, args: VbaArgs, value: VbaValue): boolean {
    const isSet = value instanceof VbaObject || value === NOTHING;
    if (this.interpreter.assignProperty(name, this.module, args.values, value, isSet, true)) return true;
    if (this.interpreter.assignModuleVar(name, this.module, args, value)) return true;
    return this.document ? this.document.set(name, args, value) : super.set(name, args, value);
  }
  defaultGet(args: VbaArgs): VbaValue {
    return this.document ? this.document.defaultGet(args) : super.defaultGet(args);
  }
  procFor(name: string): Proc {
    const proc = this.module.procs.get(name);
    if (!proc) throw new VbaError(438, `Module ${this.module.name} không có thủ tục "${name}"`);
    return proc;
  }
}

function drain<T>(gen: Gen<T>): T {
  let step = gen.next();
  while (!step.done) step = step.value instanceof VbaSuspend ? gen.throw(new VbaError(1004, 'Không đọc được kết quả công thức ngay tại đây vì bảng tính chưa tính xong')) : gen.next();
  return step.value;
}

class DebugObject extends VbaObject {
  readonly typeName = 'Debug';
  private readonly host: VbaHost;
  constructor(host: VbaHost) {
    super();
    this.host = host;
  }
  get(name: string, args: VbaArgs): VbaValue {
    if (name === 'print') {
      this.host.print(args.values.map((value) => (isMissing(value) ? '' : toStr(value))).join(' '));
      return undefined;
    }
    if (name === 'assert') {
      if (!toBool(args.values[0] ?? true)) throw new VbaError(1004, 'Debug.Assert không thoả');
      return undefined;
    }
    return super.get(name, args);
  }
}

export function listProcedures(sources: VbaModuleSource[]): { procedures: VbaProcedureInfo[]; errors: string[] } {
  const procedures: VbaProcedureInfo[] = [];
  const errors: string[] = [];
  for (const source of sources) {
    try {
      const parsed = parseModule(source.name, source.code);
      for (const proc of parsed.procs) {
        procedures.push({ module: source.name, name: proc.name, kind: proc.kind, isPrivate: proc.isPrivate, paramCount: proc.params.length, line: proc.line });
      }
    } catch (error) {
      errors.push(`${source.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { procedures, errors };
}

export function runnableMacros(sources: VbaModuleSource[]) {
  return listProcedures(sources).procedures.filter((proc) => proc.kind === 'sub' && !proc.isPrivate && proc.paramCount === 0);
}
