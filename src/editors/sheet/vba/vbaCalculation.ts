import { ICommandService } from '@univerjs/core';
import { FormulaCalculationSessionService, FormulaCalculationTriggerService, FormulaDataModel, IActiveDirtyManagerService, SetFormulaCalculationStartMutation } from '@univerjs/engine-formula';
import { SetRangeValuesMutation } from '@univerjs/sheets';
import { DependencyProbe, addRect, plainWriteRect, type SheetRect } from './vbaDependency';
import { VbaError, VbaSuspend } from './vbaRuntime';

type Lookup = { get(token: unknown): any; has(token: unknown): boolean };

export interface CalculationHooks {
  isManual(): boolean;
  setManual(isManual: boolean): void;
  beginForce(): () => void;
}

export const CALCULATION_TIMEOUT_MS = 60_000;
const IDLE_CHECK_MS = 40;

type QueuedChange = { command: any; dirtyData: (command: any) => unknown };

const SPILLING_FORMULA = /\b(?:FILTER|SORT|SORTBY|UNIQUE|SEQUENCE|RANDARRAY|TRANSPOSE|VSTACK|HSTACK|TOCOL|TOROW|WRAPROWS|WRAPCOLS|TEXTSPLIT|EXPAND|TAKE|DROP|CHOOSEROWS|CHOOSECOLS|MAKEARRAY|MAP|BYROW|BYCOL|SCAN|LET|LAMBDA|GROUPBY|PIVOTBY|MMULT|MUNIT|FREQUENCY|XLOOKUP|LINEST|TREND)\(|^=[^(]*:[^(]*$|\d#/i;

const writesSpill = (command: any): boolean =>
  Object.values(command.params?.cellValue ?? {}).some((row) => Object.values(row ?? {}).some((cell: any) => typeof cell?.f === 'string' && SPILLING_FORMULA.test(cell.f)));

const hasWork = (value: unknown): boolean => {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value !== 'object') return true;
  return Array.isArray(value) ? value.length > 0 : Object.values(value).some(hasWork);
};

export class CalculationGate {
  private readonly api: any;
  private readonly hooks: CalculationHooks | undefined;
  private readonly timeout: number;
  private readonly injector: Lookup | null;
  private readonly disposables: Array<() => void> = [];
  private queued: QueuedChange[] = [];
  private scanned = 0;
  private isSpillWritten = false;
  private changes = 0;
  private changesAtStart = 0;
  private isDirty = false;
  private changedCells: SheetRect[] | null = null;
  private probe: DependencyProbe | null = null;
  private isManualLocally = false;
  private isForceDelivered = false;
  private waiting: Promise<void> | null = null;
  private notify: (() => void) | null = null;

  constructor(api: any, hooks?: CalculationHooks, timeout = CALCULATION_TIMEOUT_MS) {
    this.api = api;
    this.hooks = hooks;
    this.timeout = timeout;
    const injector: Lookup | undefined = api?._injector;
    this.injector = injector?.has?.(FormulaCalculationSessionService) ? injector : null;
    if (this.injector) this.listen(this.injector);
  }

  private listen(injector: Lookup) {
    const conversions = injector.get(IActiveDirtyManagerService);
    const session: FormulaCalculationSessionService = injector.get(FormulaCalculationSessionService);
    this.isDirty = true;
    const commands = injector.get(ICommandService).onCommandExecuted((command: any, options: unknown) => {
      if (command.id === SetFormulaCalculationStartMutation.id) {
        this.changesAtStart = this.changes;
        this.scanSpills();
        this.queued = [];
        this.scanned = 0;
        return;
      }
      const conversion = conversions.get(command.id);
      if (!conversion || conversion.shouldTrigger?.(command, options) === false) return;
      this.changes += 1;
      this.queued.push({ command, dirtyData: (change) => conversion.getDirtyData(change) });
      this.trackChange(command);
      this.isDirty = true;
    });
    const states = session.state$.subscribe((state) => {
      const isApplied = state.started && state.resultApplied && !state.stopped && (state.completed || state.resultEmitted);
      if (isApplied && this.changesAtStart === this.changes) this.settle();
    });
    this.disposables.push(() => commands.dispose(), () => states.unsubscribe());
  }

  private trackChange(command: any) {
    if (!this.isDirty) this.changedCells = [];
    const isLocal = command.id === SetRangeValuesMutation.id && command.params?.unitId === this.api?.getActiveWorkbook?.()?.getId?.();
    const rect = isLocal ? plainWriteRect(command.params.subUnitId, command.params.cellValue) : null;
    if (!rect) {
      this.changedCells = null;
      this.probe = null;
    } else if (this.changedCells) addRect(this.changedCells, rect);
  }

  private settle() {
    this.isDirty = false;
    this.isSpillWritten = false;
    this.notify?.();
  }

  private scanSpills() {
    for (; this.scanned < this.queued.length && !this.isSpillWritten; this.scanned++) this.isSpillWritten = writesSpill(this.queued[this.scanned].command);
  }

  get isSpillPending(): boolean {
    if (!this.isPending) return false;
    this.scanSpills();
    return this.isSpillWritten;
  }

  get isManual(): boolean {
    return this.hooks ? this.hooks.isManual() : this.isManualLocally;
  }

  setManual(isManual: boolean) {
    const wasManual = this.isManual;
    this.isManualLocally = isManual;
    if (isManual !== wasManual) this.hooks?.setManual(isManual);
    if (wasManual && !isManual && this.isDirty) this.recalculate();
  }

  get isPending(): boolean {
    return this.isDirty && !this.isManual;
  }

  require() {
    if (this.isPending) throw new VbaSuspend(this.whenSettled());
  }

  requireCell(sheetId: string, row: number, column: number) {
    if (this.isPending && this.mayBeStale(sheetId, row, column)) this.require();
  }

  private mayBeStale(sheetId: string, row: number, column: number): boolean {
    if (!this.changedCells || !this.injector) return true;
    const workbook = this.api?.getActiveWorkbook?.();
    const unitId = workbook?.getId?.();
    const model = this.injector.get(FormulaDataModel);
    if (Object.values(model.getArrayFormulaCellData()?.[unitId] ?? {}).some(hasWork)) return true;
    this.probe ??= new DependencyProbe(
      model.getFormulaData()?.[unitId] as never,
      (name) => (workbook.getSheets() as any[]).find((sheet) => sheet.getSheetName().toLowerCase() === name.toLowerCase())?.getSheetId(),
    );
    return this.probe.dependsOn(sheetId, row, column, this.changedCells);
  }

  force() {
    if (!this.injector) {
      this.recalculate();
      return;
    }
    if (this.isForceDelivered) {
      this.isForceDelivered = false;
      return;
    }
    this.isForceDelivered = true;
    const release = this.hooks?.beginForce();
    this.recalculate();
    const settled = this.whenSettled().catch((error: unknown) => {
      this.isForceDelivered = false;
      throw error;
    });
    throw new VbaSuspend(settled.finally(release));
  }

  private recalculate() {
    this.api?.getFormula?.()?.executeCalculation?.();
  }

  private whenSettled(): Promise<void> {
    if (!this.isDirty) return Promise.resolve();
    this.waiting ??= new Promise<void>((resolve, reject) => {
      const idleCheck = setInterval(() => {
        if (!this.isCalculating() && !this.queued.some(({ command, dirtyData }) => hasWork(dirtyData(command)))) this.settle();
      }, IDLE_CHECK_MS);
      const limit = setTimeout(() => {
        finish();
        reject(new VbaError(1004, `Bảng tính chưa tính xong công thức sau ${Math.round(this.timeout / 1000)} giây`));
      }, this.timeout);
      const finish = () => {
        clearInterval(idleCheck);
        clearTimeout(limit);
        this.notify = null;
        this.waiting = null;
      };
      this.notify = () => {
        finish();
        resolve();
      };
      queueMicrotask(() => this.startWithoutDebounce());
    });
    return this.waiting;
  }

  private startWithoutDebounce() {
    const trigger = this.injector?.get(FormulaCalculationTriggerService);
    if (this.isDirty && trigger?._started && trigger._waitingCommandQueue?.length) trigger._flush?.();
  }

  private isCalculating(): boolean {
    const state = this.injector?.get(FormulaCalculationSessionService).state;
    return !!state?.started && !(state.resultApplied && (state.stopped || state.completed || state.resultEmitted));
  }

  spillOf(unitId: string, sheetId: string): Record<number, Record<number, any>> | undefined {
    return this.injector?.get(FormulaDataModel).getArrayFormulaCellData()?.[unitId]?.[sheetId] ?? undefined;
  }

  dispose() {
    this.disposables.splice(0).forEach((dispose) => dispose());
  }
}
