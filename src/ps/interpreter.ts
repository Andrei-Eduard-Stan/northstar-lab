// Tree-walking interpreter for the supported PowerShell subset: dynamic
// scopes, streaming pipelines, parameter binding, terminating and
// non-terminating errors, functions, modules and script files.

import type { LabEngine } from "../lab/engine";
import { wildcardMatch } from "../lab/util";
import type {
  AttributeAst,
  CommandAst,
  Expr,
  ParamAst,
  PipelineStmt,
  ScriptBlockAst,
  Stmt,
  TypeName,
} from "./ast";
import {
  BreakSignal,
  ContinueSignal,
  type ErrorCategory,
  ExitSignal,
  LimitExceeded,
  makeError,
  PSRuntimeException,
  renderError,
  ReturnSignal,
  StopUpstreamSignal,
} from "./errors";
import { formatOutput } from "./format";
import { callMethod, callStatic, getMember, getStatic, MemberError, memberList, netRegex, setMember, VOID_RESULT, type MemberEnv } from "./members";
import { ParseError, parseScript } from "./parser";
import type {
  CmdContext,
  CommandDef,
  CloudSessions,
  CommandSummary,
  HistoryEntry,
  HostLine,
  ModuleSummary,
  ParamDef,
  Params,
  Runtime,
  Workspace,
} from "./runtime";
import {
  compareScalars,
  ConversionError,
  convertTo,
  enumerate,
  ErrorRecordValue,
  formatComposite,
  isEnumerable,
  isInstanceOf,
  isNull,
  ListValue,
  PSHashtable,
  PSObject,
  scalarEquals,
  ScriptBlockValue,
  SecureStringValue,
  SwitchValue,
  TimeSpanValue,
  toBool,
  toDate,
  toNumber,
  toStr,
  typeValue,
  TypeValue,
  VOID,
} from "./values";

type Emit = (value: unknown) => void;

interface Variable {
  name: string;
  value: unknown;
  readonly?: boolean;
  type?: TypeName | null;
}

export interface FunctionInfo {
  name: string;
  block: ScriptBlockValue;
  isFilter: boolean;
  module: ModuleInfo | null;
}

export interface ModuleInfo {
  name: string;
  path: string;
  scope: Scope;
  exported: Set<string> | null;
}

export class Scope {
  readonly vars = new Map<string, Variable>();
  readonly functions = new Map<string, FunctionInfo>();
  readonly parent: Scope | null;
  readonly kind: "global" | "script" | "function" | "module";
  readonly module: ModuleInfo | null;
  constructor(parent: Scope | null, kind: Scope["kind"], module: ModuleInfo | null) {
    this.parent = parent;
    this.kind = kind;
    this.module = module;
  }
  get scriptScope(): Scope {
    return this.kind === "function" && this.parent ? this.parent.scriptScope : this;
  }
}

export interface InterpreterHost {
  line(line: HostLine): void;
  output(value: unknown): void;
  clear(): void;
}

export interface Limits {
  maxSteps: number;
  timeMs: number;
  maxDepth: number;
  maxRange: number;
}

const DEFAULT_LIMITS: Limits = { maxSteps: 4_000_000, timeMs: 8000, maxDepth: 100, maxRange: 1_000_000 };

interface EvalArg {
  kind: "param" | "arg";
  name: string;
  value: unknown;
  hasValue: boolean;
}

interface Processor {
  begin(): void;
  process(item: unknown, hasInput: boolean): void;
  end(): void;
}

const ACTION_PREFS = ["Continue", "Ignore", "Inquire", "SilentlyContinue", "Stop", "Suspend", "Break"];

const COMMON_PARAMS: ParamDef[] = [
  { name: "ErrorAction", type: "string", aliases: ["ea"], validateSet: ACTION_PREFS },
  { name: "WarningAction", type: "string", aliases: ["wa"], validateSet: ACTION_PREFS },
  { name: "InformationAction", type: "string", aliases: ["infa"], validateSet: ACTION_PREFS },
  { name: "Verbose", type: "switch", aliases: ["vb"] },
  { name: "Debug", type: "switch", aliases: ["db"] },
  { name: "ErrorVariable", type: "string", aliases: ["ev"] },
  { name: "WarningVariable", type: "string", aliases: ["wv"] },
  { name: "OutVariable", type: "string", aliases: ["ov"] },
  { name: "OutBuffer", type: "int", aliases: ["ob"] },
  { name: "PipelineVariable", type: "string", aliases: ["pv"] },
];
const SHOULD_PROCESS_PARAMS: ParamDef[] = [
  { name: "WhatIf", type: "switch", aliases: ["wi"] },
  { name: "Confirm", type: "switch", aliases: ["cf"] },
];
const COMMON_NAMES = new Set([...COMMON_PARAMS, ...SHOULD_PROCESS_PARAMS].map((p) => p.name));

const IMPACT_RANK: Record<string, number> = { none: 0, low: 1, medium: 2, high: 3 };

function isLoopLabelMatch(signalLabel: string | null, loopLabel: string | null): boolean {
  return signalLabel === null || (loopLabel !== null && signalLabel.toLowerCase() === loopLabel.toLowerCase());
}

/** A $PSCmdlet handle for advanced functions. */
class ScriptCmdletValue {
  readonly interp: Interpreter;
  readonly scope: Scope;
  readonly functionName: string;
  readonly confirmImpact: string;
  constructor(interp: Interpreter, scope: Scope, functionName: string, confirmImpact: string) {
    this.interp = interp;
    this.scope = scope;
    this.functionName = functionName;
    this.confirmImpact = confirmImpact;
  }
}

export class Interpreter implements Runtime {
  readonly engine: LabEngine;
  readonly workspace: Workspace;
  readonly global: Scope;
  readonly commands = new Map<string, CommandDef>();
  readonly aliases = new Map<string, string>();
  readonly modules = new Map<string, ModuleInfo>();
  readonly env = new Map<string, { name: string; value: string }>();
  readonly errors = new ListValue([], "System.Collections.ArrayList");
  readonly history: HistoryEntry[] = [];
  host: InterpreterHost;
  limits: Limits;
  width = 120;
  location = "C:\\Lab";
  executionPolicy = "RemoteSigned";
  computer = "NS-ADM01";
  /** The code passed to `exit` in the last run, or null. */
  lastExitCode: number | null = null;
  private readonly cloudSessions = new Map<string, CloudSessions>();

  setExitCode(code: number): void {
    this.lastExitCode = code;
  }

  cloudSession(): CloudSessions {
    const key = this.computer.toLowerCase();
    let s = this.cloudSessions.get(key);
    if (!s) {
      s = {};
      this.cloudSessions.set(key, s);
    }
    return s;
  }
  private usingScope: Scope | null = null;
  private automaticKeys: string[] = [];
  private steps = 0;
  private deadline = 0;
  private depth = 0;
  private tryDepth = 0;
  private lastSuccess = true;
  private importing: ModuleInfo[] = [];

  constructor(options: {
    engine: LabEngine;
    workspace: Workspace;
    host: InterpreterHost;
    commands: CommandDef[];
    aliases: Record<string, string>;
    limits?: Partial<Limits>;
  }) {
    this.engine = options.engine;
    this.workspace = options.workspace;
    this.host = options.host;
    this.limits = { ...DEFAULT_LIMITS, ...options.limits };
    for (const def of options.commands) this.commands.set(def.name.toLowerCase(), def);
    for (const [alias, target] of Object.entries(options.aliases)) this.aliases.set(alias.toLowerCase(), target);
    this.global = new Scope(null, "global", null);
    this.currentScope = this.global;
    this.initGlobals();
    this.automaticKeys = [...this.global.vars.keys()];
  }

  /** Invoke-Command: run the block in a fresh remote session on another computer. */
  invokeRemote(block: ScriptBlockValue, computer: string, callerScope: Scope, args: unknown[], out: Emit): void {
    const remoteGlobal = new Scope(null, "global", null);
    for (const key of this.automaticKeys) {
      const v = this.global.vars.get(key);
      if (v) remoteGlobal.vars.set(key, { ...v });
    }
    const scope = new Scope(remoteGlobal, "script", null);
    const savedComputer = this.computer;
    const savedUsing = this.usingScope;
    this.computer = computer;
    this.usingScope = callerScope;
    this.refreshIdentity();
    try {
      this.invokeBlock(block, scope, undefined, args, out);
    } finally {
      this.computer = savedComputer;
      this.usingScope = savedUsing;
      this.refreshIdentity();
    }
  }

  // ------------------------------------------------------------- globals
  private initGlobals() {
    const set = (name: string, value: unknown) => this.global.vars.set(name.toLowerCase(), { name, value });
    set("ErrorActionPreference", "Continue");
    set("WarningPreference", "Continue");
    set("VerbosePreference", "SilentlyContinue");
    set("InformationPreference", "SilentlyContinue");
    set("DebugPreference", "SilentlyContinue");
    set("ConfirmPreference", "High");
    set("WhatIfPreference", false);
    set("FormatEnumerationLimit", 4);
    set("PSVersionTable", (() => {
      const h = new PSHashtable(true);
      h.set("PSVersion", "7.4 (compatibility target)");
      h.set("PSEdition", "Core");
      h.set("Engine", "Northstar Labs interpreter - PowerShell language subset running in the browser");
      h.set("Platform", "Northstar Labs simulation");
      h.set("OS", "Simulated Windows 11 Enterprise (NS-ADM01)");
      return h;
    })());
    set("Host", PSObject.from({ Name: "Northstar Labs Console", Version: "1.0.0", CurrentCulture: "en-GB", CurrentUICulture: "en-GB" }, ["System.Management.Automation.Internal.Host.InternalHost"]));
    set("PSCulture", "en-GB");
    set("PSUICulture", "en-GB");
    set("OFS", " ");
  }

  refreshIdentity() {
    const actor = this.engine.actor();
    // Intune scripts run as SYSTEM: the computer account.
    const system = this.engine.systemContext() !== null;
    const sam = system ? `${this.computer}$` : (actor?.sam ?? "unknown");
    const setEnv = (name: string, value: string) => this.env.set(name.toLowerCase(), { name, value });
    setEnv("USERNAME", sam);
    setEnv("USERDOMAIN", this.engine.world.domain.netbios);
    setEnv("USERDNSDOMAIN", this.engine.world.domain.dnsRoot.toUpperCase());
    setEnv("COMPUTERNAME", this.computer);
    setEnv("LOGONSERVER", "\\\\NS-DC01");
    setEnv("USERPROFILE", `C:\\Users\\${sam}`);
    setEnv("HOMEDRIVE", "C:");
    setEnv("HOMEPATH", `\\Users\\${sam}`);
    setEnv("OS", "Windows_NT");
    setEnv("PROCESSOR_ARCHITECTURE", "AMD64");
    setEnv("PSModulePath", "C:\\Lab");
    setEnv("TEMP", `C:\\Users\\${sam}\\AppData\\Local\\Temp`);
    this.global.vars.set("home", { name: "HOME", value: `C:\\Users\\${sam}` });
  }

  private memberEnv(scope: Scope): MemberEnv {
    return {
      invoke: (block, dollarUnder, args) => this.invokeBlock(block, scope, dollarUnder, args),
      now: () => new Date(this.engine.now()),
      userName: this.engine.actor()?.sam ?? "unknown",
      machineName: this.computer,
    };
  }

  // ------------------------------------------------------------- limits
  private tick() {
    this.steps += 1;
    if (this.steps > this.limits.maxSteps) throw new LimitExceeded(`The script was stopped after ${this.limits.maxSteps.toLocaleString("en-GB")} steps (execution limit).`);
    if ((this.steps & 1023) === 0 && Date.now() > this.deadline) {
      throw new LimitExceeded(`The script was stopped after running for ${this.limits.timeMs / 1000} seconds (execution limit).`);
    }
  }

  // ---------------------------------------------------------- entry point
  /** Run console input or a script's text at top level. Returns false when an error was reported. */
  run(text: string, options: { fileName?: string | null } = {}): boolean {
    this.lastExitCode = null;
    this.steps = 0;
    this.deadline = Date.now() + this.limits.timeMs;
    this.tryDepth = 0;
    this.depth = 0;
    this.refreshIdentity();
    let ast: ScriptBlockAst;
    try {
      ast = parseScript(text, options.fileName ?? null);
    } catch (error) {
      if (error instanceof ParseError) {
        this.reportError(this.parseErrorRecord(error), true);
        return false;
      }
      throw error;
    }
    let ok = true;
    const out: Emit = (v) => this.host.output(v);
    this.currentSource = ast.source;
    this.currentScope = this.global;
    try {
      for (const stmt of ast.endBlock ?? []) {
        try {
          this.execStatement(stmt, this.global, out);
        } catch (error) {
          if (error instanceof PSRuntimeException) {
            this.reportError(error.record);
            ok = false;
            if (isScriptTerminating(error)) break;
            continue;
          }
          if (error instanceof BreakSignal || error instanceof ContinueSignal) continue;
          if (error instanceof ExitSignal) this.lastExitCode = error.code;
          if (error instanceof ReturnSignal || error instanceof ExitSignal) break;
          if (error instanceof StopUpstreamSignal) continue;
          throw error;
        }
      }
    } catch (error) {
      ok = false;
      if (error instanceof LimitExceeded) {
        this.host.line({ stream: "error", text: `OperationStopped: ${error.message}` });
      } else {
        const message = error instanceof Error ? error.message : String(error);
        this.host.line({ stream: "error", text: `Exception: The interpreter hit an internal error: ${message}` });
      }
    }
    return ok;
  }

  parseErrorRecord(error: ParseError): ErrorRecordValue {
    return makeError(error.message, {
      category: "ParserError",
      errorId: "ParseException",
      exceptionType: "System.Management.Automation.ParseException",
      position: { scriptName: error.source.name, text: error.source.text, start: error.offset, end: error.offset + error.length },
    });
  }

  reportError(record: ErrorRecordValue, forceDetailed = false) {
    this.addError(record);
    const detailed = forceDetailed || Boolean(record.position?.scriptName);
    this.host.line({ stream: "error", text: renderError(record, detailed).join("\n") });
  }

  private addError(record: ErrorRecordValue) {
    this.lastSuccess = false;
    this.errors.items.unshift(record);
    if (this.errors.items.length > 256) this.errors.items.length = 256;
  }

  // --------------------------------------------------------- variables
  private lookup(name: string, scope: Scope, qualifier: string | null): Variable | undefined {
    const key = name.toLowerCase();
    if (qualifier === "global") return this.global.vars.get(key);
    if (qualifier === "script") return scope.scriptScope.vars.get(key);
    if (qualifier === "local" || qualifier === "private") return scope.vars.get(key);
    if (qualifier === "using") return this.lookup(name, this.usingScope ?? scope, null);
    let s: Scope | null = scope;
    while (s) {
      const v = s.vars.get(key);
      if (v) return v;
      s = s.parent;
    }
    return undefined;
  }

  getVar(name: string, scope: Scope, qualifier: string | null = null): unknown {
    const key = name.toLowerCase();
    if (qualifier === "env") return this.env.get(key)?.value ?? null;
    if (qualifier === "variable") return this.getVar(name, scope, null);
    switch (key) {
      case "true":
        return true;
      case "false":
        return false;
      case "null":
        return null;
      case "?":
        return this.lastSuccess;
      case "lastexitcode":
        return this.lastExitCode ?? 0;
      case "error":
        return this.errors;
      case "psitem":
        return this.lookup("_", scope, null)?.value ?? null;
      case "pwd":
        return PSObject.from({ Drive: "C", Provider: "FileSystem", ProviderPath: this.location, Path: this.location }, ["System.Management.Automation.PathInfo"], { toStringValue: this.location, display: ["Path"], view: "table" });
      default:
        return this.lookup(name, scope, qualifier)?.value ?? null;
    }
  }

  setVar(name: string, value: unknown, scope: Scope, qualifier: string | null = null) {
    const key = name.toLowerCase();
    if (qualifier === "env") {
      if (isNull(value) || value === "") this.env.delete(key);
      else this.env.set(key, { name, value: toStr(value) });
      return;
    }
    if (key === "null") return;
    if (key === "true" || key === "false" || key === "?" || key === "error") {
      throw this.runtimeError(`Cannot overwrite variable ${name} because it is read-only or constant.`, "WriteError", "VariableNotWritable");
    }
    let target: Scope = scope;
    if (qualifier === "global") target = this.global;
    else if (qualifier === "script") target = scope.scriptScope;
    const existing = target.vars.get(key);
    if (existing) {
      if (existing.readonly) throw this.runtimeError(`Cannot overwrite variable ${name} because it is read-only or constant.`, "WriteError", "VariableNotWritable");
      existing.value = existing.type ? this.convert(value, existing.type) : value;
    } else target.vars.set(key, { name, value });
  }

  getVariable(name: string): unknown {
    return this.getVar(name, this.global);
  }

  /** Like getVar, but undefined (not null) when the variable doesn't exist. */
  findVar(name: string, scope: Scope): unknown {
    const lower = name.toLowerCase();
    if (["true", "false", "null", "?", "error", "psitem", "pwd"].includes(lower)) return this.getVar(name, scope);
    if (lower.startsWith("env:")) return this.env.get(lower.slice(4))?.value;
    const v = this.lookup(name, scope, null);
    return v ? v.value : undefined;
  }

  setVariable(name: string, value: unknown): void {
    this.setVar(name, value, this.global);
  }

  removeVariable(name: string): boolean {
    return this.global.vars.delete(name.toLowerCase());
  }

  listVariables(): { name: string; value: unknown }[] {
    const out: { name: string; value: unknown }[] = [
      { name: "true", value: true },
      { name: "false", value: false },
      { name: "null", value: null },
      { name: "Error", value: this.errors },
    ];
    for (const v of this.global.vars.values()) out.push({ name: v.name, value: v.value });
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  // ---------------------------------------------------------- errors
  runtimeError(message: string, category: ErrorCategory = "InvalidOperation", errorId?: string, start?: number, ast?: { source: { name: string | null; text: string } }): PSRuntimeException {
    return new PSRuntimeException(
      makeError(message, {
        category,
        errorId: errorId ?? "RuntimeException",
        position: ast && start !== undefined ? { scriptName: ast.source.name, text: ast.source.text, start, end: start + 1 } : null,
      }),
    );
  }

  private wrapError(error: unknown, position: { source: { name: string | null; text: string }; start: number; end: number } | null): unknown {
    const pos = position ? { scriptName: position.source.name, text: position.source.text, start: position.start, end: position.end } : null;
    if (error instanceof PSRuntimeException) {
      if (!error.record.position && pos) error.record.position = pos;
      return error;
    }
    if (error instanceof ConversionError) {
      return new PSRuntimeException(makeError(error.message, { category: "InvalidArgument", errorId: "InvalidCastFromStringToInteger", exceptionType: "System.Management.Automation.PSInvalidCastException", position: pos }));
    }
    if (error instanceof MemberError) {
      const invocation = error.message.startsWith("Exception calling");
      return new PSRuntimeException(
        makeError(error.message, {
          category: invocation ? "NotSpecified" : error.category,
          errorId: invocation ? "MethodInvocationException" : "MethodNotFound",
          exceptionType: invocation ? "System.Management.Automation.MethodInvocationException" : "System.Management.Automation.RuntimeException",
          position: pos,
        }),
      );
    }
    if (error instanceof RangeError) {
      return new PSRuntimeException(makeError(`The operation ran out of resources: ${error.message}`, { category: "InvalidOperation", position: pos }));
    }
    return error;
  }

  // -------------------------------------------------------- statements
  execStatements(statements: Stmt[], scope: Scope, out: Emit): void {
    for (const stmt of statements) {
      try {
        this.execStatement(stmt, scope, out);
      } catch (error) {
        if (error instanceof PSRuntimeException && !isScriptTerminating(error) && this.tryDepth === 0) {
          this.reportError(error.record);
          continue;
        }
        throw error;
      }
    }
  }

  private execStatement(stmt: Stmt, scope: Scope, out: Emit): void {
    this.tick();
    const source = this.currentSource;
    try {
      this.execStatementInner(stmt, scope, out);
    } catch (error) {
      throw this.wrapError(error, source ? { source, start: stmt.start, end: stmt.end } : null);
    }
  }

  private currentSource: { name: string | null; text: string } | null = null;

  private execStatementInner(stmt: Stmt, scope: Scope, out: Emit): void {
    switch (stmt.kind) {
      case "Pipeline":
        this.lastSuccess = true;
        this.execPipeline(stmt, scope, out);
        return;
      case "Assign":
        this.execAssign(stmt.target, stmt.op, stmt.value, scope);
        return;
      case "If":
        for (const clause of stmt.clauses) {
          if (toBool(this.evalStatementValue(clause.condition, scope))) {
            this.execStatements(clause.body, scope, out);
            return;
          }
        }
        if (stmt.elseBody) this.execStatements(stmt.elseBody, scope, out);
        return;
      case "Foreach": {
        const iterable = this.evalStatementValue(stmt.iterable, scope);
        const items = isNull(iterable) ? [] : iterable instanceof PSHashtable ? [iterable] : [...enumerate(iterable)];
        for (const item of items) {
          this.tick();
          this.setVar(stmt.variable, item, scope);
          try {
            this.execStatements(stmt.body, scope, out);
          } catch (error) {
            if (error instanceof BreakSignal && isLoopLabelMatch(error.label, stmt.label)) break;
            if (error instanceof ContinueSignal && isLoopLabelMatch(error.label, stmt.label)) continue;
            throw error;
          }
        }
        return;
      }
      case "For": {
        if (stmt.init) this.execStatement(stmt.init, scope, out);
        for (;;) {
          this.tick();
          if (stmt.condition && !toBool(this.evalStatementValue(stmt.condition, scope))) break;
          try {
            this.execStatements(stmt.body, scope, out);
          } catch (error) {
            if (error instanceof BreakSignal && isLoopLabelMatch(error.label, stmt.label)) break;
            if (!(error instanceof ContinueSignal && isLoopLabelMatch(error.label, stmt.label))) throw error;
          }
          if (stmt.iterator) this.execStatement(stmt.iterator, scope, () => undefined);
        }
        return;
      }
      case "While":
        for (;;) {
          this.tick();
          if (!toBool(this.evalStatementValue(stmt.condition, scope))) break;
          try {
            this.execStatements(stmt.body, scope, out);
          } catch (error) {
            if (error instanceof BreakSignal && isLoopLabelMatch(error.label, stmt.label)) break;
            if (!(error instanceof ContinueSignal && isLoopLabelMatch(error.label, stmt.label))) throw error;
          }
        }
        return;
      case "Do":
        for (;;) {
          this.tick();
          try {
            this.execStatements(stmt.body, scope, out);
          } catch (error) {
            if (error instanceof BreakSignal && isLoopLabelMatch(error.label, stmt.label)) break;
            if (!(error instanceof ContinueSignal && isLoopLabelMatch(error.label, stmt.label))) throw error;
          }
          const cond = toBool(this.evalStatementValue(stmt.condition, scope));
          if (stmt.until ? cond : !cond) break;
        }
        return;
      case "Switch":
        this.execSwitch(stmt, scope, out);
        return;
      case "Function": {
        const info: FunctionInfo = { name: stmt.name, block: new ScriptBlockValue(stmt.body, scope.module), isFilter: stmt.isFilter, module: scope.module };
        scope.functions.set(stmt.name.toLowerCase(), info);
        return;
      }
      case "Return":
        if (stmt.value) this.execStatement(stmt.value, scope, out);
        throw new ReturnSignal();
      case "Throw": {
        const value = stmt.value ? this.evalStatementValue(stmt.value, scope) : null;
        if (value instanceof ErrorRecordValue) throw markScriptTerminating(new PSRuntimeException(value));
        const message = isNull(value) ? "ScriptHalted" : toStr(value);
        const record = makeError(message, {
          category: "OperationStopped",
          errorId: message,
          exceptionType: "System.Management.Automation.RuntimeException",
          target: value,
        });
        throw markScriptTerminating(new PSRuntimeException(record));
      }
      case "Break":
        throw new BreakSignal(stmt.label);
      case "Continue":
        throw new ContinueSignal(stmt.label);
      case "Exit": {
        const value = stmt.value ? this.evalStatementValue(stmt.value, scope) : 0;
        throw new ExitSignal(toNumber(value, true));
      }
      case "Try":
        this.execTry(stmt, scope, out);
        return;
      default:
        return;
    }
  }

  private execTry(stmt: Extract<Stmt, { kind: "Try" }>, scope: Scope, out: Emit) {
    try {
      this.tryDepth += 1;
      try {
        this.execStatements(stmt.body, scope, out);
      } finally {
        this.tryDepth -= 1;
      }
    } catch (error) {
      if (error instanceof PSRuntimeException) {
        const record = error.record;
        const handler = stmt.catches.find(
          (c) =>
            c.types.length === 0 ||
            c.types.some((t) => {
              const wanted = t.toLowerCase().replace(/^system\.(?=exception$)/, "system.");
              return record.exceptionTypes.some((et) => {
                const lower = et.toLowerCase();
                return lower === wanted || lower.split(".").pop() === wanted.split(".").pop() || (wanted === "exception" && lower === "system.exception");
              });
            }),
        );
        if (handler) {
          this.addError(record);
          const previous = scope.vars.get("_");
          scope.vars.set("_", { name: "_", value: record });
          try {
            this.execStatements(handler.body, scope, out);
          } finally {
            if (previous) scope.vars.set("_", previous);
            else scope.vars.delete("_");
            if (stmt.finallyBody) this.execStatements(stmt.finallyBody, scope, out);
          }
          return;
        }
      }
      if (stmt.finallyBody) this.execStatements(stmt.finallyBody, scope, out);
      throw error;
    }
    if (stmt.finallyBody) this.execStatements(stmt.finallyBody, scope, out);
  }

  private execSwitch(stmt: Extract<Stmt, { kind: "Switch" }>, scope: Scope, out: Emit) {
    const subject = this.evalStatementValue(stmt.subject, scope);
    const items = isNull(subject) ? [null] : enumerate(subject);
    const previous = scope.vars.get("_");
    try {
      outer: for (const item of items) {
        let matched = false;
        for (const clause of stmt.clauses) {
          if (clause.pattern === "default") continue;
          scope.vars.set("_", { name: "_", value: item });
          let hit: boolean;
          if (clause.pattern.kind === "ScriptBlockExpr") {
            hit = toBool(this.invokeBlock(new ScriptBlockValue(clause.pattern.block), scope, item, []));
          } else {
            const pattern = this.evalExpr(clause.pattern, scope);
            const text = toStr(item);
            if (stmt.mode === "wildcard") hit = wildcardMatch(text, toStr(pattern), stmt.caseSensitive);
            else if (stmt.mode === "regex") {
              const m = new RegExp(netRegex(toStr(pattern)), stmt.caseSensitive ? "" : "i").exec(text);
              hit = Boolean(m);
              if (m) this.setMatches(m, scope);
            } else hit = typeof item === "string" || typeof pattern === "string" ? (stmt.caseSensitive ? text === toStr(pattern) : scalarEquals(text, toStr(pattern))) : scalarEquals(item, pattern);
          }
          if (!hit) continue;
          matched = true;
          try {
            this.execStatements(clause.body, scope, out);
          } catch (error) {
            if (error instanceof BreakSignal && isLoopLabelMatch(error.label, stmt.label)) break outer;
            if (error instanceof ContinueSignal && isLoopLabelMatch(error.label, stmt.label)) continue outer;
            throw error;
          }
        }
        if (!matched) {
          const fallback = stmt.clauses.find((c) => c.pattern === "default");
          if (fallback) {
            scope.vars.set("_", { name: "_", value: item });
            try {
              this.execStatements(fallback.body, scope, out);
            } catch (error) {
              if (error instanceof BreakSignal && isLoopLabelMatch(error.label, stmt.label)) break;
              if (error instanceof ContinueSignal && isLoopLabelMatch(error.label, stmt.label)) continue;
              throw error;
            }
          }
        }
      }
    } finally {
      if (previous) scope.vars.set("_", previous);
      else scope.vars.delete("_");
    }
  }

  private setMatches(m: RegExpExecArray, scope: Scope) {
    const h = new PSHashtable();
    m.forEach((value, i) => {
      if (value !== undefined) h.set(i, value);
    });
    if (m.groups) for (const [k, v] of Object.entries(m.groups)) if (v !== undefined) h.set(k, v);
    this.setVar("Matches", h, scope);
  }

  /** Value of a statement used as an expression (conditions, assignment). */
  evalStatementValue(stmt: Stmt, scope: Scope): unknown {
    if (stmt.kind === "Pipeline" && stmt.elements.length === 1 && stmt.elements[0].kind === "ExprElement") {
      const value = this.evalExpr(stmt.elements[0].expr, scope);
      return value === VOID ? null : value;
    }
    if (stmt.kind === "Assign") {
      this.execAssign(stmt.target, stmt.op, stmt.value, scope);
      return this.evalExpr(stmt.target, scope);
    }
    const results: unknown[] = [];
    this.execStatement(stmt, scope, (v) => results.push(v));
    return collapse(results);
  }

  private execAssign(target: Expr, op: string, valueStmt: Stmt, scope: Scope) {
    let value = this.evalStatementValue(valueStmt, scope);
    if (value === VOID) value = null;
    if (op !== "=") {
      const current = this.evalExpr(target, scope);
      if (op === "??=") {
        if (!isNull(current)) return;
      } else value = this.binary(op.slice(0, 1), current, value, scope);
    }
    this.assign(target, value, scope);
  }

  private assign(target: Expr, value: unknown, scope: Scope) {
    switch (target.kind) {
      case "Variable":
        this.setVar(target.name, value, scope, target.scope);
        return;
      case "Cast": {
        if (target.operand.kind !== "Variable") throw this.runtimeError("The assignment expression is not valid.");
        const converted = this.convert(value, target.type);
        this.setVar(target.operand.name, converted, scope, target.operand.scope);
        const variable = this.lookup(target.operand.name, scope, target.operand.scope);
        if (variable) variable.type = target.type;
        return;
      }
      case "Member": {
        const obj = this.evalExpr(target.target, scope);
        const name = this.memberName(target.name, scope);
        setMember(obj, name, value);
        return;
      }
      case "Index": {
        const obj = this.evalExpr(target.target, scope);
        const index = this.evalExpr(target.index, scope);
        if (obj instanceof PSHashtable) obj.set(index, value);
        else if (Array.isArray(obj) || obj instanceof ListValue) {
          const items = enumerate(obj);
          let i = toNumber(index, true);
          if (i < 0) i += items.length;
          if (i < 0 || i >= items.length) throw this.runtimeError("Index was outside the bounds of the array.", "InvalidOperation", "IndexOutOfRange");
          items[i] = value;
        } else if (obj instanceof PSObject) obj.set(toStr(index), value);
        else if (isNull(obj)) throw this.runtimeError("Cannot index into a null array.", "InvalidOperation", "NullArray");
        else throw this.runtimeError(`Unable to index into an object of type ${typeName(obj)}.`, "InvalidOperation", "CannotIndex");
        return;
      }
      case "ArrayLiteral": {
        const values = enumerate(value);
        target.items.forEach((item, i) => {
          const isLast = i === target.items.length - 1;
          const v = isLast ? (values.length - i > 1 ? values.slice(i) : values[i] ?? null) : values[i] ?? null;
          this.assign(item, v, scope);
        });
        return;
      }
      default:
        throw this.runtimeError("The assignment expression is not valid.");
    }
  }

  // --------------------------------------------------------- pipelines
  private execPipeline(pipeline: PipelineStmt, scope: Scope, out: Emit) {
    const elements = pipeline.elements;
    let items: unknown[] | null = null;
    let first = 0;
    if (elements[0].kind === "ExprElement") {
      const expr = elements[0].expr;
      if (elements.length === 1) {
        if (expr.kind === "Unary" && (expr.op === "++post" || expr.op === "--post" || expr.op === "++pre" || expr.op === "--pre")) {
          this.evalExpr(expr, scope);
          return;
        }
        const value = this.evalExpr(expr, scope);
        if (value === VOID) return;
        emitEnumerated(value, out);
        return;
      }
      const value = this.evalExpr(expr, scope);
      items = value === VOID ? [] : isNull(value) ? [null] : enumerate(value);
      first = 1;
    }
    const commandAsts = elements.slice(first) as CommandAst[];
    const processors: Processor[] = [];
    const downstreamOf = (index: number): Emit => (v) => {
      if (index + 1 < processors.length) processors[index + 1].process(v, true);
      else out(v);
    };
    commandAsts.forEach((cmd, i) => {
      processors.push(this.createProcessor(cmd, scope, downstreamOf(i), i > 0 || items !== null));
    });
    const ended = new Set<number>();
    const savedDepth = this.depth;
    const endFrom = (start: number) => {
      for (let i = start; i < processors.length; i += 1) {
        if (ended.has(i)) continue;
        ended.add(i);
        processors[i].end();
      }
    };
    try {
      for (const p of processors) p.begin();
      if (items !== null) {
        for (const item of items) {
          this.tick();
          processors[0].process(item, true);
        }
      } else processors[0].process(undefined, false);
      endFrom(0);
    } catch (error) {
      if (error instanceof StopUpstreamSignal) {
        const owner = processors.findIndex((p) => p === error.owner || (p instanceof RedirectedProcessor && p.inner === error.owner));
        if (owner < 0) throw error;
        try {
          endFrom(owner);
        } catch (inner) {
          if (!(inner instanceof StopUpstreamSignal)) throw inner;
        }
        return;
      }
      throw error;
    } finally {
      this.depth = savedDepth;
    }
  }

  private evalArgValue(expr: Expr, scope: Scope): unknown {
    const value = this.evalExpr(expr, scope);
    return value === VOID ? null : value;
  }

  private evalCommandArgs(cmd: CommandAst, scope: Scope): EvalArg[] {
    const out: EvalArg[] = [];
    for (const el of cmd.elements) {
      if (el.kind === "param") {
        out.push({ kind: "param", name: el.name, value: el.value ? this.evalArgValue(el.value, scope) : undefined, hasValue: Boolean(el.value) });
      } else if (el.kind === "arg") {
        out.push({ kind: "arg", name: "", value: this.evalArgValue(el.value, scope), hasValue: true });
      } else {
        const v = this.getVar(el.name, scope);
        if (v instanceof PSHashtable) {
          for (const [k, val] of v.entries()) out.push({ kind: "param", name: toStr(k), value: val, hasValue: true });
        } else if (Array.isArray(v)) {
          for (const item of v) out.push({ kind: "arg", name: "", value: item, hasValue: true });
        } else if (!isNull(v)) {
          out.push({ kind: "arg", name: "", value: v, hasValue: true });
        }
      }
    }
    return out;
  }

  private commandNotFound(name: string, cmd: CommandAst): PSRuntimeException {
    let message = `The term '${name}' is not recognized as a name of a cmdlet, function, script file, or executable program.\nCheck the spelling of the name, or if a path was included, verify that the path is correct and try again.`;
    const fileName = workspaceName(name);
    if (fileName && this.workspace.exists(fileName) && !/^[.\\]|^[a-z]:\\/i.test(name)) {
      message += `\n\nSuggestion [3,General]: The command "${name}" was not found, but does exist in the current location. PowerShell does not load commands from the current location by default. If you trust this command, instead type: ".\\${fileName}".`;
    }
    return new PSRuntimeException(
      makeError(message, {
        category: "ObjectNotFound",
        errorId: "CommandNotFoundException",
        exceptionType: "System.Management.Automation.CommandNotFoundException",
        target: name,
        command: name,
        position: this.positionOf(cmd),
      }),
    );
  }

  private positionOf(node: { start: number; end: number }) {
    const source = this.currentSource;
    return source ? { scriptName: source.name, text: source.text, start: node.start, end: node.end } : null;
  }

  resolveName(name: string, scope: Scope, depth = 0): { kind: "cmdlet"; def: CommandDef } | { kind: "function"; fn: FunctionInfo } | { kind: "script"; path: string } | null {
    const lower = name.toLowerCase();
    if (depth < 5) {
      const aliased = this.aliases.get(lower);
      if (aliased) return this.resolveName(aliased, scope, depth + 1);
    }
    let s: Scope | null = scope;
    while (s) {
      const fn = s.functions.get(lower);
      if (fn) return { kind: "function", fn };
      s = s.parent;
    }
    for (const module of this.modules.values()) {
      const fn = module.scope.functions.get(lower);
      if (fn && (!module.exported || module.exported.has(lower))) return { kind: "function", fn };
    }
    const def = this.commands.get(lower);
    if (def) return { kind: "cmdlet", def };
    if (/^\.[\\/]|^[a-z]:\\|\.ps1$/i.test(name)) {
      const fileName = workspaceName(name);
      if (fileName && /^\.[\\/]|^[a-z]:\\/i.test(name) && this.workspace.exists(fileName)) return { kind: "script", path: `C:\\Lab\\${fileName}` };
    }
    return null;
  }

  private createProcessor(cmd: CommandAst, scope: Scope, downstream: Emit, hasUpstream: boolean): Processor {
    let target: ReturnType<Interpreter["resolveName"]> = null;
    let block: ScriptBlockValue | null = null;
    let displayName = cmd.name ?? "";
    if (cmd.invocation !== "normal" && cmd.nameExpr) {
      const value = this.evalExpr(cmd.nameExpr, scope);
      if (value instanceof ScriptBlockValue) block = value;
      else if (value instanceof PSObject && value.typeNames[0] === "System.Management.Automation.CmdletInfo") {
        displayName = toStr(value.get("Name"));
        target = this.resolveName(displayName, scope);
      } else {
        displayName = toStr(value);
        target = this.resolveName(displayName, scope);
      }
    } else if (cmd.name) {
      target = this.resolveName(cmd.name, scope);
    }
    const args = this.evalCommandArgs(cmd, scope);
    const redirect = cmd.redirections.length ? this.redirectTargets(cmd, scope) : { output: null, suppressErrors: false };
    const collected: unknown[] = [];
    const effectiveDownstream: Emit = redirect.output === "null" ? () => undefined : redirect.output ? (v) => collected.push(v) : downstream;
    if (redirect.suppressErrors) args.push({ kind: "param", name: "ErrorAction", value: "SilentlyContinue", hasValue: true });
    let processor: Processor;
    if (block) {
      processor = new FunctionProcessor(this, { name: "<ScriptBlock>", block, isFilter: false, module: block.moduleScope as ModuleInfo | null }, args.filter((a) => !(redirect.suppressErrors && a.name === "ErrorAction")), scope, cmd, effectiveDownstream, cmd.invocation === "dot", hasUpstream, null);
    } else if (!target) {
      throw this.commandNotFound(displayName, cmd);
    } else if (target.kind === "cmdlet") {
      processor = new CmdletProcessor(this, target.def, args, scope, cmd, effectiveDownstream, hasUpstream);
    } else if (target.kind === "function") {
      processor = new FunctionProcessor(this, target.fn, args.filter((a) => !(redirect.suppressErrors && a.name === "ErrorAction")), scope, cmd, effectiveDownstream, cmd.invocation === "dot", hasUpstream, null);
    } else {
      const text = this.workspace.read(workspaceName(target.path) ?? "");
      if (text === null) throw this.commandNotFound(displayName, cmd);
      if (this.executionPolicy.toLowerCase() === "restricted") {
        throw new PSRuntimeException(
          makeError(`File ${target.path} cannot be loaded because running scripts is disabled on this system. For more information, see about_Execution_Policies.`, {
            category: "SecurityError",
            errorId: "UnauthorizedAccess",
            exceptionType: "System.Management.Automation.PSSecurityException",
            position: this.positionOf(cmd),
          }),
        );
      }
      let ast: ScriptBlockAst;
      try {
        ast = parseScript(text, target.path);
      } catch (error) {
        if (error instanceof ParseError) throw new PSRuntimeException(this.parseErrorRecord(error));
        throw error;
      }
      processor = new FunctionProcessor(this, { name: target.path.split("\\").pop() ?? target.path, block: new ScriptBlockValue(ast), isFilter: false, module: null }, args, scope, cmd, effectiveDownstream, cmd.invocation === "dot", hasUpstream, target.path);
    }
    if (redirect.output && redirect.output !== "null") {
      const file = redirect.output;
      return new RedirectedProcessor(processor, () => {
        const text = formatOutput(collected, this.width).join("\n").replace(/^\n+/, "");
        const previous = file.append ? this.workspace.read(file.name) ?? "" : "";
        const result = this.workspace.write(file.name, previous + text + (text.endsWith("\n") ? "" : "\n"));
        if (!result.ok) throw this.runtimeError(result.error, "WriteError", "FileWriteFailure");
      });
    }
    return processor;
  }

  private redirectTargets(cmd: CommandAst, scope: Scope): { output: "null" | { name: string; append: boolean } | null; suppressErrors: boolean } {
    let output: "null" | { name: string; append: boolean } | null = null;
    let suppressErrors = false;
    for (const r of cmd.redirections) {
      if (!r.target) {
        throw this.runtimeError("Merging streams (for example 2>&1) isn't supported in this console.", "NotImplemented", "RedirectionNotSupported");
      }
      const target = this.evalExpr(r.target, scope);
      if (r.stream === "error" || r.stream === "all") {
        if (!isNull(target)) throw this.runtimeError("Redirecting errors to a file isn't supported here. Use -ErrorVariable or 2>$null.", "NotImplemented", "RedirectionNotSupported");
        suppressErrors = true;
      }
      if (r.stream === "output" || r.stream === "all") {
        if (isNull(target)) output = "null";
        else {
          const name = workspaceName(toStr(target));
          if (!name) throw this.runtimeError(`Could not find a part of the path '${toStr(target)}'. Only files in C:\\Lab can be written.`, "WriteError", "FileOpenFailure");
          output = { name, append: r.append };
        }
      }
    }
    return { output, suppressErrors };
  }

  // ------------------------------------------------------ script blocks
  /** Run a script block in `scope` (dot-sourced) with $_ set, as Where-Object and ForEach-Object do. */
  invokeBlock(block: ScriptBlockValue, scope: Scope, dollarUnder: unknown, args: unknown[], out?: Emit): unknown[] {
    const results: unknown[] = [];
    const emit: Emit = out ?? ((v) => results.push(v));
    if (block.ast.paramBlock) {
      const fn: FunctionInfo = { name: "<ScriptBlock>", block, isFilter: false, module: block.moduleScope as ModuleInfo | null };
      const proc = new FunctionProcessor(this, fn, args.map((a) => ({ kind: "arg", name: "", value: a, hasValue: true })), scope, null, emit, false, false, null);
      proc.dollarUnder = dollarUnder;
      proc.begin();
      proc.process(undefined, false);
      proc.end();
      return results;
    }
    const previous = scope.vars.get("_");
    const previousArgs = scope.vars.get("args");
    scope.vars.set("_", { name: "_", value: dollarUnder });
    if (args.length) scope.vars.set("args", { name: "args", value: args });
    const saved = this.currentSource;
    this.currentSource = block.ast.source;
    try {
      this.execStatements(block.ast.endBlock ?? block.ast.processBlock ?? [], scope, emit);
    } catch (error) {
      if (!(error instanceof ReturnSignal)) throw error;
    } finally {
      this.currentSource = saved;
      if (previous) scope.vars.set("_", previous);
      else scope.vars.delete("_");
      if (args.length) {
        if (previousArgs) scope.vars.set("args", previousArgs);
        else scope.vars.delete("args");
      }
    }
    return results;
  }

  // ------------------------------------------------------- expressions
  evalExpr(expr: Expr, scope: Scope): unknown {
    switch (expr.kind) {
      case "Const":
        return expr.value;
      case "Expand":
        return expr.parts.map((part) => (typeof part === "string" ? part : this.expandPart(part, scope))).join("");
      case "Variable":
        return this.getVar(expr.name, scope, expr.scope);
      case "ArrayLiteral":
        return expr.items.map((item) => {
          const v = this.evalExpr(item, scope);
          return v === VOID ? null : v;
        });
      case "ArrayExpr": {
        const results: unknown[] = [];
        this.execStatements(expr.body, scope, (v) => results.push(v));
        return results;
      }
      case "SubExpr": {
        const results: unknown[] = [];
        this.execStatements(expr.body, scope, (v) => results.push(v));
        return collapse(results);
      }
      case "Paren":
        return this.evalStatementValue(expr.stmt, scope);
      case "Hash": {
        const h = new PSHashtable(expr.ordered);
        for (const entry of expr.entries) {
          const key = this.evalExpr(entry.key, scope);
          if (h.has(key)) throw this.runtimeError(`Duplicate keys '${toStr(key)}' are not allowed in hash literals.`, "ParserError", "DuplicateKeyInHashLiteral");
          h.set(key, this.evalStatementValue(entry.value, scope));
        }
        return h;
      }
      case "ScriptBlockExpr":
        return new ScriptBlockValue(expr.block, scope.module);
      case "Type":
        return this.typeOf(expr.type);
      case "Cast": {
        const value = this.evalExpr(expr.operand, scope);
        return this.convert(value === VOID ? null : value, expr.type);
      }
      case "Member": {
        const target = this.evalExpr(expr.target, scope);
        const name = this.memberName(expr.name, scope);
        if (expr.isStatic) {
          if (!(target instanceof TypeValue)) throw this.runtimeError(`Unable to find type for static member '${name}'.`);
          return getStatic(target, name, this.memberEnv(scope));
        }
        if (expr.nullConditional && isNull(target)) return null;
        if (target instanceof ScriptCmdletValue) return this.cmdletHandleMember(target, name);
        const v = getMember(target, name);
        return v === undefined ? null : v;
      }
      case "Invoke": {
        const target = this.evalExpr(expr.target, scope);
        const name = this.memberName(expr.name, scope);
        const args = expr.args.map((a) => {
          const v = this.evalExpr(a, scope);
          return v === VOID ? null : v;
        });
        if (expr.isStatic) {
          if (!(target instanceof TypeValue)) throw this.runtimeError(`Unable to find type for static method '${name}'.`);
          const r = callStatic(target, name, args);
          return r === VOID_RESULT ? VOID : r;
        }
        if (expr.nullConditional && isNull(target)) return null;
        if (target instanceof ScriptCmdletValue) return this.cmdletHandleCall(target, name, args);
        const r = callMethod(target, name, args, this.memberEnv(scope));
        return r === VOID_RESULT ? VOID : r;
      }
      case "Index":
        return this.index(this.evalExpr(expr.target, scope), this.evalExpr(expr.index, scope));
      case "Unary":
        return this.unary(expr, scope);
      case "Binary": {
        if (expr.op === "-and") return toBool(this.evalExpr(expr.left, scope)) && toBool(this.evalExpr(expr.right, scope));
        if (expr.op === "-or") return toBool(this.evalExpr(expr.left, scope)) || toBool(this.evalExpr(expr.right, scope));
        if (expr.op === "??") {
          const left = this.evalExpr(expr.left, scope);
          return isNull(left) ? this.evalExpr(expr.right, scope) : left;
        }
        const left = this.evalExpr(expr.left, scope);
        const right = this.evalExpr(expr.right, scope);
        return this.binary(expr.op, left === VOID ? null : left, right === VOID ? null : right, scope);
      }
      default:
        return null;
    }
  }

  private expandPart(part: Expr, scope: Scope): string {
    const value = this.evalExpr(part, scope);
    if (value === VOID) return "";
    if (isEnumerable(value)) {
      const ofs = this.getVar("OFS", scope);
      return enumerate(value).map(toStr).join(isNull(ofs) ? " " : toStr(ofs));
    }
    return toStr(value);
  }

  private memberName(expr: Expr, scope: Scope): string {
    if (expr.kind === "Const") return toStr(expr.value);
    return toStr(this.evalExpr(expr, scope));
  }

  private typeOf(type: TypeName): TypeValue {
    try {
      return typeValue(type.name, type.isArray);
    } catch (error) {
      if (error instanceof ConversionError) throw this.runtimeError(error.message, "InvalidOperation", "TypeNotFound");
      throw error;
    }
  }

  convert(value: unknown, type: TypeName): unknown {
    if (type.name.toLowerCase() === "ordered") {
      if (value instanceof PSHashtable) {
        const h = value.clone();
        h.ordered = true;
        return h;
      }
      throw this.runtimeError("The ordered attribute can be specified only on a hash literal node.", "InvalidOperation");
    }
    try {
      return convertTo(value, type);
    } catch (error) {
      if (error instanceof ConversionError) {
        throw new PSRuntimeException(makeError(error.message, { category: error.message.startsWith("Unable to find type") ? "InvalidOperation" : "InvalidArgument", errorId: "ConvertToFinalInvalidCastException", exceptionType: "System.Management.Automation.PSInvalidCastException" }));
      }
      throw error;
    }
  }

  private index(target: unknown, index: unknown): unknown {
    if (target === VOID || isNull(target)) throw this.runtimeError("Cannot index into a null array.", "InvalidOperation", "NullArray");
    if (target instanceof PSHashtable) {
      if (Array.isArray(index)) return index.map((k) => target.get(k) ?? null);
      return target.get(index) ?? null;
    }
    const pick = (items: unknown[], i: unknown): unknown => {
      let n = toNumber(i, true);
      if (n < 0) n += items.length;
      return n >= 0 && n < items.length ? items[n] : null;
    };
    if (Array.isArray(target) || target instanceof ListValue) {
      const items = enumerate(target);
      if (Array.isArray(index)) return index.map((i) => pick(items, i));
      return pick(items, index);
    }
    if (typeof target === "string") {
      if (Array.isArray(index)) return index.map((i) => pick(target.split(""), i));
      return pick(target.split(""), index);
    }
    if (target instanceof PSObject) {
      if (typeof index === "string") return target.get(index) ?? null;
      return toNumber(index, true) === 0 ? target : null;
    }
    if (toNumber(index, true) === 0) return target;
    throw this.runtimeError(`Unable to index into an object of type ${typeName(target)}.`, "InvalidOperation", "CannotIndex");
  }

  private unary(expr: Extract<Expr, { kind: "Unary" }>, scope: Scope): unknown {
    switch (expr.op) {
      case "-not":
        return !toBool(this.evalExpr(expr.operand, scope));
      case "-bnot":
        return ~toNumber(this.evalExpr(expr.operand, scope), true);
      case "-": {
        const v = this.evalExpr(expr.operand, scope);
        if (v instanceof TimeSpanValue) return new TimeSpanValue(-v.ms);
        return -toNumber(v);
      }
      case "+":
        return toNumber(this.evalExpr(expr.operand, scope));
      case "-split": {
        const v = this.evalExpr(expr.operand, scope);
        return enumerate(v).flatMap((s) => toStr(s).trim().split(/\s+/).filter((x) => x !== ""));
      }
      case "-join":
        return enumerate(this.evalExpr(expr.operand, scope)).map(toStr).join("");
      default: {
        const current = this.evalExpr(expr.operand, scope);
        const delta = expr.op.startsWith("++") ? 1 : -1;
        const next = toNumber(current) + delta;
        this.assign(expr.operand, next, scope);
        return expr.op.endsWith("post") ? (isNull(current) ? 0 : current) : next;
      }
    }
  }

  binary(op: string, left: unknown, right: unknown, scope: Scope): unknown {
    switch (op) {
      case "+":
        return this.add(left, right);
      case "-":
        return this.subtract(left, right);
      case "*":
        return this.multiply(left, right);
      case "/": {
        if (left instanceof TimeSpanValue) return new TimeSpanValue(left.ms / toNumber(right));
        const d = toNumber(right);
        if (d === 0) throw this.runtimeError("Attempted to divide by zero.", "NotSpecified", "RuntimeException");
        return toNumber(left) / d;
      }
      case "%": {
        const d = toNumber(right);
        if (d === 0) throw this.runtimeError("Attempted to divide by zero.", "NotSpecified", "RuntimeException");
        return toNumber(left) % d;
      }
      case "..":
        return this.range(left, right);
      case "-f":
        try {
          return formatComposite(toStr(left), isNull(right) ? [null] : enumerate(right));
        } catch (error) {
          throw this.runtimeError(error instanceof Error ? error.message : String(error), "InvalidOperation", "FormatError");
        }
      case "-xor":
        return toBool(left) !== toBool(right);
      case "-band":
        return toNumber(left, true) & toNumber(right, true);
      case "-bor":
        return toNumber(left, true) | toNumber(right, true);
      case "-bxor":
        return toNumber(left, true) ^ toNumber(right, true);
      case "-shl":
        return toNumber(left, true) << toNumber(right, true);
      case "-shr":
        return toNumber(left, true) >> toNumber(right, true);
      case "-is":
      case "-isnot": {
        const type = right instanceof TypeValue ? right : this.typeOf({ name: toStr(right), isArray: false });
        const result = isInstanceOf(left, type);
        return op === "-is" ? result : !result;
      }
      case "-as": {
        const type = right instanceof TypeValue ? right : this.typeOf({ name: toStr(right), isArray: false });
        try {
          return convertTo(left, { name: type.name, isArray: type.isArray });
        } catch {
          return null;
        }
      }
      case "-join":
        return enumerate(left).map(toStr).join(toStr(right));
      default:
        return this.comparison(op, left, right, scope);
    }
  }

  private comparison(op: string, left: unknown, right: unknown, scope: Scope): unknown {
    let name = op.slice(1);
    let caseSensitive = false;
    if (name.startsWith("c") && !["contains"].includes(name)) {
      caseSensitive = true;
      name = name.slice(1);
    } else if (name.startsWith("i") && !["in", "is", "isnot"].includes(name)) {
      name = name.slice(1);
    }
    const scalarOp = (l: unknown): boolean => {
      switch (name) {
        case "eq":
          return scalarEquals(l, right, caseSensitive);
        case "ne":
          return !scalarEquals(l, right, caseSensitive);
        case "gt":
          return this.safeCompare(l, right, caseSensitive) > 0;
        case "ge":
          return this.safeCompare(l, right, caseSensitive) >= 0;
        case "lt":
          return this.safeCompare(l, right, caseSensitive) < 0;
        case "le":
          return this.safeCompare(l, right, caseSensitive) <= 0;
        case "like":
          return wildcardMatch(toStr(l), toStr(right), caseSensitive);
        case "notlike":
          return !wildcardMatch(toStr(l), toStr(right), caseSensitive);
        case "match":
          return this.regex(right, caseSensitive).test(toStr(l));
        case "notmatch":
          return !this.regex(right, caseSensitive).test(toStr(l));
        default:
          return false;
      }
    };
    switch (name) {
      case "eq":
      case "ne":
      case "gt":
      case "ge":
      case "lt":
      case "le":
      case "like":
      case "notlike":
      case "notmatch":
        if (isEnumerable(left)) return enumerate(left).filter(scalarOp);
        return scalarOp(left);
      case "match": {
        if (isEnumerable(left)) return enumerate(left).filter(scalarOp);
        const m = this.regex(right, caseSensitive).exec(toStr(left));
        if (m) this.setMatches(m, scope);
        return Boolean(m);
      }
      case "contains":
        return enumerate(left).some((item) => scalarEquals(item, right, caseSensitive));
      case "notcontains":
        return !enumerate(left).some((item) => scalarEquals(item, right, caseSensitive));
      case "in":
        return enumerate(right).some((item) => scalarEquals(item, left, caseSensitive));
      case "notin":
        return !enumerate(right).some((item) => scalarEquals(item, left, caseSensitive));
      case "replace": {
        const parts = isEnumerable(right) ? enumerate(right) : [right];
        const re = new RegExp(netRegex(toStr(parts[0])), caseSensitive ? "g" : "gi");
        const replacement = toStr(parts[1] ?? "").replace(/\$\{(\w+)\}/g, "$<$1>");
        const apply = (s: unknown) => toStr(s).replace(re, replacement);
        return isEnumerable(left) ? enumerate(left).map(apply) : apply(left);
      }
      case "split": {
        const parts = isEnumerable(right) ? enumerate(right) : [right];
        const re = new RegExp(netRegex(toStr(parts[0])), caseSensitive ? "" : "i");
        const max = parts[1] === undefined ? 0 : toNumber(parts[1], true);
        const splitOne = (s: unknown): string[] => {
          const text = toStr(s);
          if (max <= 0) return text.split(re);
          const out: string[] = [];
          let rest = text;
          while (out.length < max - 1) {
            const m = re.exec(rest);
            if (!m) break;
            out.push(rest.slice(0, m.index));
            rest = rest.slice(m.index + m[0].length);
          }
          out.push(rest);
          return out;
        };
        return enumerate(left).flatMap(splitOne);
      }
      default:
        throw this.runtimeError(`Unexpected operator '${op}'.`, "ParserError");
    }
  }

  private safeCompare(left: unknown, right: unknown, caseSensitive: boolean): number {
    try {
      return compareScalars(left, right, caseSensitive);
    } catch (error) {
      if (error instanceof ConversionError) {
        throw this.runtimeError(`Could not compare "${toStr(left)}" to "${toStr(right)}". Error: "${error.message}"`, "InvalidOperation", "ComparisonFailure");
      }
      throw error;
    }
  }

  private regex(pattern: unknown, caseSensitive: boolean): RegExp {
    try {
      return new RegExp(netRegex(toStr(pattern)), caseSensitive ? "" : "i");
    } catch {
      throw this.runtimeError(`The regular expression pattern ${toStr(pattern)} is not valid.`, "InvalidOperation", "InvalidRegularExpression");
    }
  }

  private add(left: unknown, right: unknown): unknown {
    if (isNull(left)) return isEnumerable(right) ? [...enumerate(right)] : right;
    if (Array.isArray(left) || left instanceof ListValue) return [...enumerate(left), ...(isEnumerable(right) ? enumerate(right) : [right])];
    if (typeof left === "string") return left + toStr(right);
    if (typeof left === "number" || typeof left === "boolean") {
      if (isNull(right)) return toNumber(left);
      if (right instanceof Date || right instanceof PSObject || isEnumerable(right)) {
        throw this.runtimeError(`Cannot convert the "${toStr(right)}" value of type "${typeName(right)}" to type "System.Int32".`, "InvalidArgument", "ConvertToFinalInvalidCastException");
      }
      return toNumber(left) + toNumber(right);
    }
    if (left instanceof Date) {
      if (right instanceof TimeSpanValue) return new Date(left.getTime() + right.ms);
      throw this.runtimeError(`Method invocation failed because [System.DateTime] does not contain a method named 'op_Addition'.`);
    }
    if (left instanceof TimeSpanValue && right instanceof TimeSpanValue) return new TimeSpanValue(left.ms + right.ms);
    if (left instanceof PSHashtable) {
      if (!(right instanceof PSHashtable)) throw this.runtimeError("A hash table can only be added to another hash table.", "InvalidOperation", "AddHashTableToNonHashTable");
      const merged = left.clone();
      for (const [k, v] of right.entries()) {
        if (merged.has(k)) throw this.runtimeError(`Item has already been added. Key in dictionary: '${toStr(k)}'  Key being added: '${toStr(k)}'`, "InvalidOperation", "BadOperatorArgument");
        merged.set(k, v);
      }
      return merged;
    }
    throw this.runtimeError(`Method invocation failed because [${typeName(left)}] does not contain a method named 'op_Addition'.`);
  }

  private subtract(left: unknown, right: unknown): unknown {
    if (left instanceof Date) {
      if (right instanceof Date) return new TimeSpanValue(left.getTime() - right.getTime());
      if (right instanceof TimeSpanValue) return new Date(left.getTime() - right.ms);
      return new TimeSpanValue(left.getTime() - toDate(right).getTime());
    }
    if (left instanceof TimeSpanValue && right instanceof TimeSpanValue) return new TimeSpanValue(left.ms - right.ms);
    if (isEnumerable(left) || left instanceof PSHashtable || left instanceof PSObject) {
      throw this.runtimeError(`Method invocation failed because [${typeName(left)}] does not contain a method named 'op_Subtraction'.`);
    }
    return toNumber(left) - toNumber(right);
  }

  private multiply(left: unknown, right: unknown): unknown {
    if (isNull(left)) return null;
    if (typeof left === "string") {
      const n = toNumber(right, true);
      if (n < 0) throw this.runtimeError("The repetition count must be zero or positive.", "InvalidArgument");
      if (left.length * n > 10_000_000) throw this.runtimeError("The result would be larger than 10,000,000 characters.", "InvalidOperation");
      return left.repeat(n);
    }
    if (isEnumerable(left)) {
      const n = toNumber(right, true);
      const items = enumerate(left);
      if (items.length * n > this.limits.maxRange) throw this.runtimeError("The array would be too large.", "InvalidOperation");
      return Array.from({ length: Math.max(0, n) }, () => items).flat();
    }
    if (left instanceof TimeSpanValue) return new TimeSpanValue(left.ms * toNumber(right));
    return toNumber(left) * toNumber(right);
  }

  private range(left: unknown, right: unknown): unknown[] {
    if (typeof left === "string" && typeof right === "string" && left.length === 1 && right.length === 1 && !/\d/.test(left)) {
      const a = left.charCodeAt(0);
      const b = right.charCodeAt(0);
      const step = a <= b ? 1 : -1;
      const out: string[] = [];
      for (let c = a; step > 0 ? c <= b : c >= b; c += step) out.push(String.fromCharCode(c));
      return out;
    }
    const a = toNumber(left, true);
    const b = toNumber(right, true);
    if (Math.abs(b - a) + 1 > this.limits.maxRange) throw this.runtimeError(`The range is too large: ranges are limited to ${this.limits.maxRange.toLocaleString("en-GB")} values here.`, "InvalidOperation", "RangeTooLarge");
    const out: number[] = [];
    if (a <= b) for (let i = a; i <= b; i += 1) out.push(i);
    else for (let i = a; i >= b; i -= 1) out.push(i);
    return out;
  }

  // --------------------------------------------------- $PSCmdlet handle
  private cmdletHandleMember(handle: ScriptCmdletValue, name: string): unknown {
    switch (name.toLowerCase()) {
      case "parametersetname":
        return "__AllParameterSets";
      case "myinvocation":
        return PSObject.from({ MyCommand: handle.functionName, InvocationName: handle.functionName }, ["System.Management.Automation.InvocationInfo"]);
      case "sessionstate":
        return null;
      default:
        return null;
    }
  }

  private cmdletHandleCall(handle: ScriptCmdletValue, name: string, args: unknown[]): unknown {
    const scope = handle.scope;
    switch (name.toLowerCase()) {
      case "shouldprocess": {
        const target = toStr(args[0]);
        const action = args[1] === undefined ? handle.functionName : toStr(args[1]);
        return this.shouldProcessScript(scope, target, action, handle.confirmImpact, handle.functionName);
      }
      case "shouldcontinue":
        throw this.runtimeError("ShouldContinue needs an interactive prompt, which this console doesn't provide. Use -Force or -Confirm:$false logic instead.", "InvalidOperation", "HostPromptNotAvailable");
      case "writeverbose":
        if (toStr(this.getVar("VerbosePreference", scope)).toLowerCase() === "continue") this.host.line({ stream: "verbose", text: `VERBOSE: ${toStr(args[0])}` });
        return VOID;
      case "writewarning":
        this.host.line({ stream: "warning", text: `WARNING: ${toStr(args[0])}` });
        return VOID;
      case "writeobject":
        return args[0];
      case "throwterminatingerror":
        if (args[0] instanceof ErrorRecordValue) throw new PSRuntimeException(args[0]);
        throw this.runtimeError(toStr(args[0]));
      case "writeerror":
        if (args[0] instanceof ErrorRecordValue) this.reportError(args[0]);
        return VOID;
      default:
        throw this.runtimeError(`Method invocation failed because [System.Management.Automation.PSScriptCmdlet] does not contain a method named '${name}'.`);
    }
  }

  shouldProcessScript(scope: Scope, target: string, action: string, impact: string, commandName: string): boolean {
    if (toBool(this.getVar("WhatIfPreference", scope))) {
      this.host.line({ stream: "host", text: `What if: Performing the operation "${action}" on target "${target}".` });
      return false;
    }
    const confirmPref = toStr(this.getVar("ConfirmPreference", scope)).toLowerCase();
    const needsConfirm = (IMPACT_RANK[impact.toLowerCase()] ?? 2) >= (IMPACT_RANK[confirmPref] ?? 3) && confirmPref !== "none";
    if (needsConfirm) {
      throw new PSRuntimeException(
        makeError(`Confirmation needed: Performing the operation "${action}" on target "${target}". This console can't show prompts, so nothing was changed. Run the command again with -Confirm:$false to go ahead, or -WhatIf to preview it.`, {
          category: "InvalidOperation",
          errorId: "ConfirmationRequired",
          command: commandName,
          target,
        }),
      );
    }
    return true;
  }

  // ------------------------------------------------------ Runtime API
  listCommands(): CommandSummary[] {
    const out: CommandSummary[] = [];
    for (const def of this.commands.values()) {
      out.push({ name: def.name, commandType: "Cmdlet", source: def.module, version: "1.0.0", definition: def.synopsis, def, synopsis: def.synopsis, params: def.params.map((p) => p.name) });
    }
    for (const [alias, target] of this.aliases) {
      out.push({ name: alias, commandType: "Alias", source: "", version: "", definition: target });
    }
    const addFunctions = (scope: Scope, source: string) => {
      for (const fn of scope.functions.values()) {
        out.push({ name: fn.name, commandType: "Function", source, version: "", definition: fn.block.text.trim(), synopsis: fn.block.ast.synopsis, params: fn.block.ast.paramBlock?.params.map((p) => p.name) ?? [] });
      }
    };
    addFunctions(this.global, "");
    for (const module of this.modules.values()) {
      for (const fn of module.scope.functions.values()) {
        if (module.exported && !module.exported.has(fn.name.toLowerCase())) continue;
        out.push({ name: fn.name, commandType: "Function", source: module.name, version: "1.0", definition: fn.block.text.trim(), synopsis: fn.block.ast.synopsis, params: fn.block.ast.paramBlock?.params.map((p) => p.name) ?? [] });
      }
    }
    for (const file of this.workspace.list()) {
      if (file.name.toLowerCase().endsWith(".ps1")) out.push({ name: file.name, commandType: "ExternalScript", source: `C:\\Lab\\${file.name}`, version: "", definition: `C:\\Lab\\${file.name}` });
    }
    return out;
  }

  resolveCommand(name: string): CommandSummary | null {
    const lower = name.toLowerCase();
    return this.listCommands().find((c) => c.name.toLowerCase() === lower) ?? null;
  }

  setAlias(name: string, target: string): void {
    this.aliases.set(name.toLowerCase(), target);
  }

  importModule(path: string, force: boolean): ModuleSummary {
    const fileName = workspaceName(path) ?? path;
    const name = fileName.replace(/\.psm1$|\.ps1$/i, "");
    const existing = this.modules.get(name.toLowerCase());
    if (existing && !force) return { name: existing.name, path: existing.path, exported: this.exportedNames(existing) };
    const text = this.workspace.read(fileName);
    if (text === null) {
      throw new PSRuntimeException(
        makeError(`The specified module '${path}' was not loaded because no valid module file was found in any module directory.`, {
          category: "ResourceUnavailable",
          errorId: "Modules_ModuleNotFound",
          exceptionType: "System.IO.FileNotFoundException",
          command: "Import-Module",
          target: path,
        }),
      );
    }
    let ast: ScriptBlockAst;
    const full = `C:\\Lab\\${fileName}`;
    try {
      ast = parseScript(text, full);
    } catch (error) {
      if (error instanceof ParseError) throw new PSRuntimeException(this.parseErrorRecord(error));
      throw error;
    }
    const module: ModuleInfo = { name, path: full, scope: null as unknown as Scope, exported: null };
    module.scope = new Scope(this.global, "module", module);
    module.scope.vars.set("psscriptroot", { name: "PSScriptRoot", value: "C:\\Lab" });
    this.importing.push(module);
    const savedSource = this.currentSource;
    this.currentSource = ast.source;
    try {
      this.execStatements(ast.endBlock ?? [], module.scope, (v) => this.host.output(v));
    } finally {
      this.currentSource = savedSource;
      this.importing.pop();
    }
    this.modules.set(name.toLowerCase(), module);
    return { name, path: full, exported: this.exportedNames(module) };
  }

  private exportedNames(module: ModuleInfo): string[] {
    return [...module.scope.functions.values()].filter((f) => !module.exported || module.exported.has(f.name.toLowerCase())).map((f) => f.name);
  }

  exportModuleMembers(functions: string[]): void {
    const module = this.importing.at(-1);
    if (!module) {
      throw new PSRuntimeException(makeError("The Export-ModuleMember cmdlet can only be called from inside a module.", { category: "PermissionDenied", errorId: "Modules_CanOnlyExecuteExportModuleMemberInsideAModule", command: "Export-ModuleMember" }));
    }
    module.exported = module.exported ?? new Set();
    for (const pattern of functions) {
      for (const fn of module.scope.functions.values()) if (wildcardMatch(fn.name, pattern)) module.exported.add(fn.name.toLowerCase());
    }
  }

  removeModule(name: string): boolean {
    return this.modules.delete(name.toLowerCase());
  }

  listModules(): ModuleSummary[] {
    return [...this.modules.values()].map((m) => ({ name: m.name, path: m.path, exported: this.exportedNames(m) }));
  }

  invokeExpression(code: string, emit: (value: unknown) => void): void {
    let ast: ScriptBlockAst;
    try {
      ast = parseScript(code, null);
    } catch (error) {
      if (error instanceof ParseError) throw new PSRuntimeException(this.parseErrorRecord(error));
      throw error;
    }
    const saved = this.currentSource;
    this.currentSource = ast.source;
    try {
      this.execStatements(ast.endBlock ?? [], this.currentScope, emit);
    } finally {
      this.currentSource = saved;
    }
  }

  currentScope: Scope = null as unknown as Scope;

  clearHost(): void {
    this.host.clear();
  }

  formatOutput(items: unknown[]): string[] {
    return formatOutput(items, this.width);
  }

  getMember(target: unknown, name: string): unknown {
    const v = getMember(target, name);
    return v === undefined ? null : v;
  }

  memberList(target: unknown) {
    return memberList(target);
  }

  get workspaceLocation() {
    return this.location;
  }

  withSource<T>(source: { name: string | null; text: string } | null, fn: () => T): T {
    const saved = this.currentSource;
    this.currentSource = source;
    try {
      return fn();
    } finally {
      this.currentSource = saved;
    }
  }

  get sourceNow() {
    return this.currentSource;
  }

  enterCall(): void {
    this.depth += 1;
    if (this.depth > this.limits.maxDepth) {
      this.depth = 0;
      throw new LimitExceeded("The script failed due to call depth overflow.");
    }
  }

  exitCall(): void {
    this.depth = Math.max(0, this.depth - 1);
  }

}

// ======================================================================
//  Processors
// ======================================================================

function typeName(value: unknown): string {
  if (Array.isArray(value)) return "System.Object[]";
  if (value instanceof PSObject) return value.typeNames[0];
  if (value instanceof PSHashtable) return "System.Collections.Hashtable";
  if (typeof value === "string") return "System.String";
  if (typeof value === "number") return "System.Int32";
  return "System.Object";
}

function collapse(results: unknown[]): unknown {
  if (results.length === 0) return null;
  if (results.length === 1) return results[0];
  return results;
}

function emitEnumerated(value: unknown, out: Emit) {
  if (Array.isArray(value)) for (const v of value) out(v);
  else if (value instanceof ListValue) for (const v of value.items) out(v);
  else out(value);
}

const scriptTerminating = new WeakSet<PSRuntimeException>();
function markScriptTerminating(error: PSRuntimeException): PSRuntimeException {
  scriptTerminating.add(error);
  return error;
}
function isScriptTerminating(error: PSRuntimeException): boolean {
  return scriptTerminating.has(error);
}

export function workspaceName(path: string): string | null {
  let p = path.trim().replace(/^["']|["']$/g, "").replace(/\//g, "\\");
  if (/^\.\\/.test(p)) p = p.slice(2);
  else if (/^c:\\lab\\/i.test(p)) p = p.slice(7);
  else if (/^\$psscriptroot\\/i.test(p)) p = p.slice(14);
  else if (/^[a-z]:\\|^\\\\/i.test(p)) return null;
  if (!p || p.includes("\\") || p === "." || p === "..") return null;
  return p;
}

function paramTypeLabel(type: string): string {
  const map: Record<string, string> = {
    string: "System.String",
    "string[]": "System.String[]",
    int: "System.Int32",
    double: "System.Double",
    bool: "System.Boolean",
    switch: "System.Management.Automation.SwitchParameter",
    object: "System.Object",
    "object[]": "System.Object[]",
    scriptblock: "System.Management.Automation.ScriptBlock",
    hashtable: "System.Collections.Hashtable",
    datetime: "System.DateTime",
    timespan: "System.TimeSpan",
    securestring: "System.Security.SecureString",
  };
  return map[type] ?? "System.Object";
}

function convertParam(value: unknown, def: ParamDef, command: string): unknown {
  const fail = (detail: string): never => {
    throw new PSRuntimeException(
      makeError(`Cannot bind parameter '${def.name}'. ${detail}`, {
        category: "InvalidArgument",
        errorId: "CannotConvertArgumentNoMessage",
        exceptionType: "System.Management.Automation.ParameterBindingException",
        command,
      }),
    );
  };
  try {
    switch (def.type) {
      case "string":
        if (isEnumerable(value) && enumerate(value).length !== 1) {
          return fail(`Cannot convert 'System.Object[]' to the type 'System.String' required by parameter '${def.name}'. Specified method is not supported.`);
        }
        return isNull(value) ? value : toStr(isEnumerable(value) ? enumerate(value)[0] : value);
      case "string[]":
        return isNull(value) ? value : enumerate(value).map(toStr);
      case "int":
        return toNumber(value, true);
      case "double":
        return toNumber(value);
      case "bool":
      case "switch":
        return toBool(value);
      case "object":
      case "object[]":
        return value;
      case "scriptblock":
        if (value instanceof ScriptBlockValue) return value;
        return fail(`Cannot convert the "${toStr(value)}" value of type "${typeName(value)}" to type "System.Management.Automation.ScriptBlock".`);
      case "hashtable":
        if (value instanceof PSHashtable) return value;
        return fail(`Cannot convert the "${toStr(value)}" value of type "${typeName(value)}" to type "System.Collections.Hashtable".`);
      case "datetime":
        return toDate(value);
      case "timespan":
        return convertTo(value, { name: "timespan", isArray: false });
      case "securestring":
        if (value instanceof SecureStringValue) return value;
        return fail(`Cannot convert the "${toStr(value)}" value of type "${typeName(value)}" to type "System.Security.SecureString".`);
      default:
        return value;
    }
  } catch (error) {
    if (error instanceof ConversionError) return fail(error.message);
    throw error;
  }
}

class RedirectedProcessor implements Processor {
  readonly inner: Processor;
  private readonly onEnd: () => void;
  constructor(inner: Processor, onEnd: () => void) {
    this.inner = inner;
    this.onEnd = onEnd;
  }
  begin(): void {
    this.inner.begin();
  }
  process(item: unknown, hasInput: boolean): void {
    this.inner.process(item, hasInput);
  }
  end(): void {
    this.inner.end();
    this.onEnd();
  }
}

class CmdletProcessor implements Processor {
  private readonly interp: Interpreter;
  private readonly def: CommandDef;
  private readonly args: EvalArg[];
  private readonly scope: Scope;
  private readonly ast: CommandAst;
  private readonly downstream: Emit;
  private readonly hasUpstream: boolean;
  private values: Params = {};
  private bound = new Set<string>();
  private common: Record<string, unknown> = {};
  private candidates: string[] = [];
  private ctx: CmdContext | null = null;
  private allParams: ParamDef[];
  private errorVariable: ErrorRecordValue[] | null = null;
  private outVariable: unknown[] | null = null;
  private readonly source: { name: string | null; text: string } | null;

  constructor(interp: Interpreter, def: CommandDef, args: EvalArg[], scope: Scope, ast: CommandAst, downstream: Emit, hasUpstream: boolean) {
    this.interp = interp;
    this.def = def;
    this.args = args;
    this.scope = scope;
    this.ast = ast;
    this.downstream = downstream;
    this.hasUpstream = hasUpstream;
    this.allParams = [...def.params, ...COMMON_PARAMS, ...(def.supportsShouldProcess ? SHOULD_PROCESS_PARAMS : [])];
    this.source = interp.sourceNow;
  }

  private bindingError(message: string, errorId: string, category: ErrorCategory = "InvalidArgument"): PSRuntimeException {
    return new PSRuntimeException(
      makeError(message, {
        category,
        errorId,
        exceptionType: "System.Management.Automation.ParameterBindingException",
        command: this.def.name,
        position: this.source ? { scriptName: this.source.name, text: this.source.text, start: this.ast.start, end: this.ast.end } : null,
      }),
    );
  }

  private resolveParam(name: string): ParamDef {
    const lower = name.toLowerCase();
    const exact = this.allParams.find((p) => p.name.toLowerCase() === lower || p.aliases?.some((a) => a.toLowerCase() === lower));
    if (exact) return exact;
    const prefixed = this.allParams.filter((p) => p.name.toLowerCase().startsWith(lower));
    if (prefixed.length === 1) return prefixed[0];
    if (prefixed.length > 1) {
      throw this.bindingError(`Parameter cannot be processed because the parameter name '${name}' is ambiguous. Possible matches include: ${prefixed.map((p) => `-${p.name}`).join(" ")}.`, "AmbiguousParameter");
    }
    throw this.bindingError(`A parameter cannot be found that matches parameter name '${name}'.`, "NamedParameterNotFound");
  }

  private setsOf(p: ParamDef): string[] | null {
    return p.sets ?? null;
  }

  private allSets(): string[] {
    const sets = new Set<string>();
    for (const p of this.def.params) for (const s of p.sets ?? []) sets.add(s);
    return sets.size ? [...sets] : ["__AllParameterSets"];
  }

  private compatible(sets: string[], names: Set<string>): string[] {
    return sets.filter((set) =>
      [...names].every((n) => {
        const p = this.def.params.find((d) => d.name === n);
        if (!p) return true;
        const ps = this.setsOf(p);
        return !ps || ps.includes(set) || set === "__AllParameterSets";
      }),
    );
  }

  private mandatoryMissing(set: string, names: Set<string>): string[] {
    return this.def.params
      .filter((p) => p.mandatory && (!p.sets || p.sets.includes(set) || set === "__AllParameterSets") && !names.has(p.name))
      .map((p) => p.name);
  }

  begin(): void {
    if (this.def.rawArgs) {
      // Native programs get their command line as text, -switches included.
      const raw: string[] = [];
      for (const a of this.args) {
        if (a.kind === "arg") raw.push(...enumerate(a.value).map((v) => toStr(v)));
        else raw.push(`-${a.name}${a.hasValue ? `${a.name.endsWith("=") ? "" : ":"}${toStr(a.value)}` : ""}`);
      }
      this.values = { Arguments: raw };
      this.bound = new Set(["Arguments"]);
      this.candidates = ["__AllParameterSets"];
      this.ctx = this.makeContext();
      this.interp.withSource(this.source, () => this.call(() => this.def.begin?.(this.ctx as CmdContext, this.values)));
      return;
    }
    const values: Params = {};
    const bound = new Set<string>();
    const positional: unknown[] = [];
    const dynamic: Record<string, unknown> = {};
    for (let i = 0; i < this.args.length; i += 1) {
      const a = this.args[i];
      if (a.kind === "arg") {
        positional.push(a.value);
        continue;
      }
      const lower = a.name.toLowerCase();
      if (this.def.dynamicParams && !this.allParams.some((d) => d.name.toLowerCase() === lower || d.aliases?.some((x) => x.toLowerCase() === lower))) {
        // A template parameter exposed as a dynamic parameter: -adminPassword $pw.
        let value: unknown = true;
        if (a.hasValue) value = a.value;
        else if (this.args[i + 1]?.kind === "arg") {
          value = (this.args[i + 1] as { value: unknown }).value;
          i += 1;
        }
        dynamic[a.name] = value;
        continue;
      }
      const p = this.resolveParam(a.name);
      if (bound.has(p.name)) {
        throw this.bindingError(`Cannot bind parameter because parameter '${p.name}' is specified more than once. To provide multiple values to parameters that can accept multiple values, use the array syntax. For example, "-parameter value1,value2,value3".`, "ParameterAlreadyBound");
      }
      if (p.type === "switch") values[p.name] = a.hasValue ? toBool(a.value) : true;
      else if (a.hasValue) values[p.name] = a.value;
      else {
        const next = this.args[i + 1];
        if (next && next.kind === "arg") {
          values[p.name] = next.value;
          i += 1;
        } else {
          throw this.bindingError(`Missing an argument for parameter '${p.name}'. Specify a parameter of type '${paramTypeLabel(p.type)}' and try again.`, "MissingArgument");
        }
      }
      bound.add(p.name);
    }
    let candidates = this.compatible(this.allSets(), bound);
    if (candidates.length === 0) throw this.bindingError("Parameter set cannot be resolved using the specified named parameters. One or more parameters issued cannot be used together or an insufficient number of parameters were provided.", "AmbiguousParameterSet");
    for (const value of positional) {
      const next = this.def.params
        .filter((p) => p.position !== undefined && !bound.has(p.name) && candidates.some((set) => !p.sets || p.sets.includes(set) || set === "__AllParameterSets"))
        .sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
      if (!next) {
        throw this.bindingError(`A positional parameter cannot be found that accepts argument '${toStr(value)}'.`, "PositionalParameterNotFound");
      }
      values[next.name] = value;
      bound.add(next.name);
      candidates = this.compatible(candidates, bound);
    }
    for (const name of [...bound]) {
      const p = this.allParams.find((d) => d.name === name) as ParamDef;
      values[name] = convertParam(values[name], p, this.def.name);
      if (p.validateSet && !isNull(values[name])) {
        for (const item of enumerate(values[name])) {
          if (!p.validateSet.some((v) => v.toLowerCase() === toStr(item).toLowerCase())) {
            throw this.bindingError(`Cannot validate argument on parameter '${p.name}'. The argument "${toStr(item)}" does not belong to the set "${p.validateSet.join(",")}" specified by the ValidateSet attribute. Supply an argument that is in the set and then try the command again.`, "ParameterArgumentValidationError");
          }
        }
      }
      if (COMMON_NAMES.has(name)) {
        this.common[name] = values[name];
        delete values[name];
        bound.delete(name);
      }
    }
    if (Object.keys(dynamic).length) values.__dynamic = dynamic;
    this.values = values;
    this.bound = bound;
    this.candidates = candidates;
    if (!this.hasUpstream) this.chooseSet(bound, true);
    if (typeof this.common.ErrorVariable === "string") {
      this.errorVariable = [];
      this.interp.setVar(this.common.ErrorVariable.replace(/^\+/, ""), new ListValue(this.errorVariable, "System.Collections.ArrayList"), this.scope);
    }
    if (typeof this.common.OutVariable === "string") this.outVariable = [];
    this.ctx = this.makeContext();
    this.interp.withSource(this.source, () => this.call(() => this.def.begin?.(this.ctx as CmdContext, this.values)));
  }

  private chooseSet(names: Set<string>, final: boolean): string | null {
    const satisfied = this.candidates.filter((set) => this.mandatoryMissing(set, names).length === 0);
    if (satisfied.length > 0) return this.def.defaultSet && satisfied.includes(this.def.defaultSet) ? this.def.defaultSet : satisfied[0];
    if (!final) return null;
    const preferred = this.def.defaultSet && this.candidates.includes(this.def.defaultSet) ? this.def.defaultSet : this.candidates.length === 1 ? this.candidates[0] : null;
    if (!preferred) throw this.bindingError("Parameter set cannot be resolved using the specified named parameters. One or more parameters issued cannot be used together or an insufficient number of parameters were provided.", "AmbiguousParameterSet");
    const missing = this.mandatoryMissing(preferred, names);
    throw new PSRuntimeException(
      makeError(`Cannot process command because of one or more missing mandatory parameters: ${missing.join(" ")}.`, {
        category: "InvalidArgument",
        errorId: "MissingMandatoryParameter",
        exceptionType: "System.Management.Automation.ParameterBindingException",
        command: this.def.name,
        position: this.source ? { scriptName: this.source.name, text: this.source.text, start: this.ast.start, end: this.ast.end } : null,
      }),
    );
  }

  process(item: unknown, hasInput: boolean): void {
    const ctx = this.ctx as CmdContext;
    let values = this.values;
    if (hasInput) {
      values = { ...this.values };
      const names = new Set(this.bound);
      let bindable = false;
      let chosen: string | null = null;
      for (const set of [...this.candidates].sort((a, b) => (a === this.def.defaultSet ? -1 : b === this.def.defaultSet ? 1 : 0))) {
        const trial = { ...this.values };
        const trialNames = new Set(this.bound);
        const pipelineParams = this.def.params.filter((p) => (p.pipeline || p.pipelineByName) && (!p.sets || p.sets.includes(set) || set === "__AllParameterSets") && !this.bound.has(p.name));
        for (const p of pipelineParams) {
          bindable = true;
          if (p.pipeline) {
            try {
              trial[p.name] = convertParam(item, p, this.def.name);
              trialNames.add(p.name);
              break;
            } catch {
              // fall through to property binding
            }
          }
          if (p.pipelineByName && item instanceof PSObject) {
            const propName = [p.name, ...(p.aliases ?? [])].find((n) => item.has(n));
            if (propName) {
              trial[p.name] = convertParam(item.get(propName), p, this.def.name);
              trialNames.add(p.name);
            }
          }
        }
        if (this.mandatoryMissing(set, trialNames).length === 0 && [...trialNames].some((n) => !this.bound.has(n))) {
          chosen = set;
          values = trial;
          for (const n of trialNames) names.add(n);
          break;
        }
      }
      if (!chosen) {
        if (!bindable || this.def.params.every((p) => !p.pipeline && !p.pipelineByName)) {
          throw this.bindingError("The input object cannot be bound to any parameters for the command either because the command does not take pipeline input or the input and its properties do not match any of the parameters that take pipeline input.", "InputObjectNotBound");
        }
        this.chooseSet(names, true);
      }
      (ctx.bound as Set<string>).clear();
      for (const n of names) (ctx.bound as Set<string>).add(n);
    } else if (this.hasUpstream) {
      this.chooseSet(this.bound, true);
    }
    this.interp.withSource(this.source, () => this.call(() => this.def.process?.(ctx, values, { value: item, hasInput })));
  }

  end(): void {
    const ctx = this.ctx as CmdContext;
    this.interp.withSource(this.source, () => this.call(() => this.def.end?.(ctx, this.values)));
    if (this.outVariable && typeof this.common.OutVariable === "string") {
      this.interp.setVar(this.common.OutVariable, new ListValue(this.outVariable, "System.Collections.ArrayList"), this.scope);
    }
  }

  private call(fn: () => void) {
    try {
      fn();
    } catch (error) {
      if (error instanceof PSRuntimeException) {
        if (!error.record.commandName) error.record.commandName = this.def.name;
        if (!error.record.position && this.source) {
          error.record.position = { scriptName: this.source.name, text: this.source.text, start: this.ast.start, end: this.ast.end };
        }
        if (this.errorVariable) this.errorVariable.push(error.record);
        const pref = this.effectiveErrorAction();
        if (pref === "stop") markScriptTerminating(error);
        throw error;
      }
      if (error instanceof ConversionError || error instanceof MemberError) {
        throw new PSRuntimeException(
          makeError(error.message, {
            category: "InvalidArgument",
            command: this.def.name,
            position: this.source ? { scriptName: this.source.name, text: this.source.text, start: this.ast.start, end: this.ast.end } : null,
          }),
        );
      }
      throw error;
    }
  }

  private effectiveErrorAction(): string {
    if (typeof this.common.ErrorAction === "string") return this.common.ErrorAction.toLowerCase();
    return toStr(this.interp.getVar("ErrorActionPreference", this.scope)).toLowerCase();
  }

  private makeContext(): CmdContext {
    const interp = this.interp;
    const def = this.def;
    const scope = this.scope;
    const downstream = this.downstream;
    const outVar = this.outVariable;
    const position = () => (this.source ? { scriptName: this.source.name, text: this.source.text, start: this.ast.start, end: this.ast.end } : null);
    const verbose = this.common.Verbose === true || (this.common.Verbose === undefined && toStr(interp.getVar("VerbosePreference", scope)).toLowerCase() === "continue");
    const warningAction = typeof this.common.WarningAction === "string" ? this.common.WarningAction.toLowerCase() : toStr(interp.getVar("WarningPreference", scope)).toLowerCase();
    const whatIf = this.common.WhatIf === true || (this.common.WhatIf === undefined && toBool(interp.getVar("WhatIfPreference", scope)));
    const confirm = this.common.Confirm;
    const emit: Emit = (v) => {
      if (outVar) outVar.push(v);
      downstream(v);
    };
    const bound = new Set(this.bound);
    const ctx: CmdContext = {
      name: def.name,
      def,
      rt: interp,
      state: {},
      bound,
      whatIf: def.supportsShouldProcess === true && whatIf,
      emit,
      emitEnumerated: (value) => emitEnumerated(value, emit),
      writeHost: (text, options) => interp.host.line({ stream: "host", text, fg: options?.fg, bg: options?.bg }),
      writeWarning: (text) => {
        if (warningAction === "silentlycontinue" || warningAction === "ignore") return;
        if (warningAction === "stop") throw new PSRuntimeException(makeError(`The running command stopped because the preference variable "WarningPreference" or common parameter is set to Stop: ${text}`, { category: "OperationStopped", command: def.name }));
        interp.host.line({ stream: "warning", text: `WARNING: ${text}` });
      },
      writeVerbose: (text) => {
        if (verbose) interp.host.line({ stream: "verbose", text: `VERBOSE: ${text}` });
      },
      writeInfo: (text) => interp.host.line({ stream: "info", text }),
      writeError: (record) => {
        if (!record.commandName) record.commandName = def.name;
        if (!record.position) record.position = position();
        if (this.errorVariable) this.errorVariable.push(record);
        const pref = this.effectiveErrorAction();
        if (pref === "stop") throw markScriptTerminating(new PSRuntimeException(record));
        if (pref === "ignore") return;
        if (pref === "silentlycontinue") {
          interp.errors.items.unshift(record);
          return;
        }
        interp.reportError(record);
      },
      error: (message, options = {}) =>
        makeError(message, {
          category: options.category ?? "NotSpecified",
          errorId: options.errorId,
          exceptionType: options.exceptionType,
          exceptionTypes: options.exceptionTypes,
          target: options.target,
          command: def.name,
          position: position(),
        }),
      terminate: (record) => {
        throw new PSRuntimeException(record);
      },
      shouldProcess: (target, action) => {
        if (whatIf) {
          interp.host.line({ stream: "host", text: `What if: Performing the operation "${action}" on target "${target}".` });
          return false;
        }
        const impact = (def.confirmImpact ?? "Medium").toLowerCase();
        const confirmPref = toStr(interp.getVar("ConfirmPreference", scope)).toLowerCase();
        const needs = confirm === true || (confirm !== false && confirmPref !== "none" && (IMPACT_RANK[impact] ?? 2) >= (IMPACT_RANK[confirmPref] ?? 3));
        if (needs) {
          throw new PSRuntimeException(
            makeError(`Confirmation needed: Performing the operation "${action}" on target "${target}". This console can't show prompts, so nothing was changed. Run the command again with -Confirm:$false to go ahead, or -WhatIf to preview it.`, {
              category: "InvalidOperation",
              errorId: "ConfirmationRequired",
              command: def.name,
              target,
              position: position(),
            }),
          );
        }
        return true;
      },
      invoke: (block, dollarUnder, args = [], out) => interp.invokeBlock(block, scope, dollarUnder, args, out),
      invokeRemote: (block, computer, args, out) => interp.invokeRemote(block, computer, scope, args, out),
      stopUpstream: () => {
        throw new StopUpstreamSignal(this);
      },
      variable: (name) => interp.findVar(name, scope),
    };
    return ctx;
  }
}

class FunctionProcessor implements Processor {
  private readonly interp: Interpreter;
  private readonly fn: FunctionInfo;
  private readonly args: EvalArg[];
  private readonly callerScope: Scope;
  private readonly ast: CommandAst | null;
  private readonly downstream: Emit;
  private readonly dotSource: boolean;
  private readonly hasUpstream: boolean;
  private readonly scriptPath: string | null;
  private scope: Scope | null = null;
  private collected: unknown[] = [];
  private pipelineParams: { meta: ParamMeta; byValue: boolean; byName: boolean }[] = [];
  private exited = false;
  private advanced = false;
  dollarUnder: unknown = undefined;

  constructor(interp: Interpreter, fn: FunctionInfo, args: EvalArg[], callerScope: Scope, ast: CommandAst | null, downstream: Emit, dotSource: boolean, hasUpstream: boolean, scriptPath: string | null) {
    this.interp = interp;
    this.fn = fn;
    this.args = args;
    this.callerScope = callerScope;
    this.ast = ast;
    this.downstream = downstream;
    this.dotSource = dotSource;
    this.hasUpstream = hasUpstream;
    this.scriptPath = scriptPath;
  }

  private get block(): ScriptBlockAst {
    return this.fn.block.ast;
  }

  private bindingError(message: string, errorId: string): PSRuntimeException {
    const source = this.interp.sourceNow;
    return new PSRuntimeException(
      makeError(message, {
        category: "InvalidArgument",
        errorId,
        exceptionType: "System.Management.Automation.ParameterBindingException",
        command: this.fn.name,
        position: source && this.ast ? { scriptName: source.name, text: source.text, start: this.ast.start, end: this.ast.end } : null,
      }),
    );
  }

  begin(): void {
    this.interp.enterCall();
    const parentScope = this.dotSource ? this.callerScope : this.fn.module ? this.fn.module.scope : this.callerScope;
    const scope = this.dotSource ? this.callerScope : new Scope(parentScope, this.scriptPath ? "script" : "function", this.fn.module);
    this.scope = scope;
    if (this.scriptPath) {
      scope.vars.set("psscriptroot", { name: "PSScriptRoot", value: "C:\\Lab" });
      scope.vars.set("pscommandpath", { name: "PSCommandPath", value: this.scriptPath });
    }
    this.bind(scope);
    if (this.dollarUnder !== undefined) scope.vars.set("_", { name: "_", value: this.dollarUnder });
    if (this.block.beginBlock) this.runBlock(this.block.beginBlock);
  }

  private bind(scope: Scope) {
    const paramBlock = this.block.paramBlock;
    const metas = (paramBlock?.params ?? []).map((p) => paramMeta(p));
    const cmdletBinding = paramBlock?.attributes.find((a) => a.name.toLowerCase() === "cmdletbinding");
    this.advanced = Boolean(cmdletBinding) || metas.some((m) => m.hasParameterAttribute);
    const supportsShouldProcess = Boolean(cmdletBinding?.named.some((n) => n.name.toLowerCase() === "supportsshouldprocess" && (n.value === null || toBool(this.interp.evalExpr(n.value, scope)))));
    const impactArg = cmdletBinding?.named.find((n) => n.name.toLowerCase() === "confirmimpact");
    const confirmImpact = impactArg?.value ? toStr(this.interp.evalExpr(impactArg.value, scope)) : "Medium";
    const commonDefs = this.advanced ? [...COMMON_PARAMS, ...(supportsShouldProcess ? SHOULD_PROCESS_PARAMS : [])] : [];
    const values = new Map<string, unknown>();
    const extra: unknown[] = [];
    const common: Record<string, unknown> = {};
    const findMeta = (name: string): ParamMeta | ParamDef | null => {
      const lower = name.toLowerCase();
      const exact = metas.find((m) => m.name.toLowerCase() === lower || m.aliases.some((a) => a.toLowerCase() === lower)) ?? commonDefs.find((c) => c.name.toLowerCase() === lower || c.aliases?.some((a) => a.toLowerCase() === lower));
      if (exact) return exact;
      const prefixed = [...metas.filter((m) => m.name.toLowerCase().startsWith(lower)), ...commonDefs.filter((c) => c.name.toLowerCase().startsWith(lower))];
      if (prefixed.length === 1) return prefixed[0];
      if (prefixed.length > 1) throw this.bindingError(`Parameter cannot be processed because the parameter name '${name}' is ambiguous. Possible matches include: ${prefixed.map((p) => `-${p.name}`).join(" ")}.`, "AmbiguousParameter");
      return null;
    };
    const positional: unknown[] = [];
    for (let i = 0; i < this.args.length; i += 1) {
      const a = this.args[i];
      if (a.kind === "arg") {
        positional.push(a.value);
        continue;
      }
      const meta = findMeta(a.name);
      if (!meta) {
        if (this.advanced) throw this.bindingError(`A parameter cannot be found that matches parameter name '${a.name}'.`, "NamedParameterNotFound");
        extra.push(`-${a.name}${a.hasValue ? ":" : ""}`);
        if (a.hasValue) extra.push(a.value);
        continue;
      }
      const isSwitch = "isSwitch" in meta ? meta.isSwitch : meta.type === "switch";
      let value: unknown;
      if (isSwitch) value = a.hasValue ? toBool(a.value) : true;
      else if (a.hasValue) value = a.value;
      else {
        const next = this.args[i + 1];
        if (next && next.kind === "arg") {
          value = next.value;
          i += 1;
        } else {
          throw this.bindingError(`Missing an argument for parameter '${meta.name}'. Specify a parameter of type '${"typeLabel" in meta ? meta.typeLabel : "System.Object"}' and try again.`, "MissingArgument");
        }
      }
      if ("typeLabel" in meta) {
        if (values.has(meta.name)) throw this.bindingError(`Cannot bind parameter because parameter '${meta.name}' is specified more than once.`, "ParameterAlreadyBound");
        values.set(meta.name, value);
      } else common[meta.name] = value;
    }
    const positionalMetas = metas.some((m) => m.position !== null)
      ? metas.filter((m) => m.position !== null).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))
      : metas.filter((m) => !m.isSwitch);
    for (const value of positional) {
      const next = positionalMetas.find((m) => !values.has(m.name));
      if (next) values.set(next.name, value);
      else if (this.advanced) throw this.bindingError(`A positional parameter cannot be found that accepts argument '${toStr(value)}'.`, "PositionalParameterNotFound");
      else extra.push(value);
    }
    const boundParams = new PSHashtable();
    const set = (name: string, value: unknown) => scope.vars.set(name.toLowerCase(), { name, value });
    this.pipelineParams = metas.filter((m) => m.valueFromPipeline || m.valueFromPipelineByPropertyName).map((m) => ({ meta: m, byValue: m.valueFromPipeline, byName: m.valueFromPipelineByPropertyName }));
    for (const meta of metas) {
      if (values.has(meta.name)) {
        const converted = this.validate(meta, this.convertValue(meta, values.get(meta.name)), scope);
        set(meta.name, converted);
        boundParams.set(meta.name, converted);
      } else {
        const pipelineBound = this.hasUpstream && (meta.valueFromPipeline || meta.valueFromPipelineByPropertyName);
        if (meta.mandatory && !pipelineBound) {
          const missing = metas.filter((m) => m.mandatory && !values.has(m.name) && !(this.hasUpstream && (m.valueFromPipeline || m.valueFromPipelineByPropertyName))).map((m) => m.name);
          throw new PSRuntimeException(makeError(`Cannot process command because of one or more missing mandatory parameters: ${missing.join(" ")}.`, { category: "InvalidArgument", errorId: "MissingMandatoryParameter", exceptionType: "System.Management.Automation.ParameterBindingException", command: this.fn.name }));
        }
        let value: unknown = null;
        if (meta.defaultValue) {
          const saved = this.interp.sourceNow;
          value = this.interp.withSource(this.block.source ?? saved, () => this.interp.evalExpr(meta.defaultValue as Expr, scope));
          if (meta.type) value = this.convertValue(meta, value);
        } else if (meta.isSwitch) value = new SwitchValue(false);
        else if (meta.type) {
          const lower = meta.type.name.toLowerCase();
          if (["int", "int32", "long", "double", "decimal"].includes(lower)) value = 0;
          else if (lower === "string") value = "";
          else if (lower === "bool" || lower === "boolean") value = false;
        }
        set(meta.name, value);
      }
    }
    set("args", extra);
    set("PSBoundParameters", boundParams);
    if (this.advanced) {
      if (common.Verbose === true) set("VerbosePreference", "Continue");
      if (typeof common.ErrorAction === "string") set("ErrorActionPreference", common.ErrorAction);
      if (typeof common.WarningAction === "string") set("WarningPreference", common.WarningAction);
      if (common.WhatIf === true) set("WhatIfPreference", true);
      if (common.Confirm === false) set("ConfirmPreference", "None");
      if (common.Confirm === true) set("ConfirmPreference", "Low");
      set("PSCmdlet", new ScriptCmdletValue(this.interp, scope, this.fn.name, confirmImpact));
    }
    set("MyInvocation", PSObject.from({ MyCommand: this.fn.name, InvocationName: this.fn.name, ScriptName: this.scriptPath ?? "", PSScriptRoot: "C:\\Lab" }, ["System.Management.Automation.InvocationInfo"]));
  }

  private convertValue(meta: ParamMeta, value: unknown): unknown {
    if (meta.isSwitch) return new SwitchValue(toBool(value));
    if (!meta.type) return value;
    try {
      return this.interp.convert(value, meta.type);
    } catch (error) {
      if (error instanceof PSRuntimeException) {
        throw this.bindingError(`Cannot process argument transformation on parameter '${meta.name}'. ${error.record.message}`, "ParameterArgumentTransformationError");
      }
      throw error;
    }
  }

  private validate(meta: ParamMeta, value: unknown, scope: Scope): unknown {
    const fail = (detail: string) => {
      throw this.bindingError(`Cannot validate argument on parameter '${meta.name}'. ${detail}`, "ParameterArgumentValidationError");
    };
    for (const attr of meta.attributes) {
      const name = attr.name.toLowerCase();
      const args = attr.positional.map((e) => this.interp.evalExpr(e, scope));
      if (name === "validateset") {
        const allowed = args.flatMap((a) => enumerate(a)).map(toStr);
        for (const item of isNull(value) ? [] : enumerate(value)) {
          if (!allowed.some((v) => v.toLowerCase() === toStr(item).toLowerCase())) {
            fail(`The argument "${toStr(item)}" does not belong to the set "${allowed.join(",")}" specified by the ValidateSet attribute. Supply an argument that is in the set and then try the command again.`);
          }
        }
      } else if (name === "validatenotnullorempty") {
        if (isNull(value) || value === "" || (isEnumerable(value) && enumerate(value).length === 0)) fail("The argument is null or empty. Provide an argument that is not null or empty, and then try the command again.");
      } else if (name === "validatenotnull") {
        if (isNull(value)) fail("The argument is null. Provide a valid value for the argument, and then try running the command again.");
      } else if (name === "validaterange") {
        const [min, max] = args.map((a) => toNumber(a));
        for (const item of enumerate(value)) {
          const n = toNumber(item);
          if (n < min) fail(`The ${n} argument is less than the minimum allowed range of ${min}. Supply an argument that is greater than or equal to ${min} and then try the command again.`);
          if (n > max) fail(`The ${n} argument is greater than the maximum allowed range of ${max}. Supply an argument that is less than or equal to ${max} and then try the command again.`);
        }
      } else if (name === "validatepattern") {
        const re = new RegExp(netRegex(toStr(args[0])), "i");
        for (const item of enumerate(value)) {
          if (!re.test(toStr(item))) fail(`The argument "${toStr(item)}" does not match the "${toStr(args[0])}" pattern. Supply an argument that matches "${toStr(args[0])}" and try the command again.`);
        }
      } else if (name === "validatelength") {
        const [min, max] = args.map((a) => toNumber(a, true));
        for (const item of enumerate(value)) {
          const len = toStr(item).length;
          if (len < min) fail(`The character length of the ${len} argument is too short. Specify an argument with a length that is greater than or equal to "${min}", and then try the command again.`);
          if (len > max) fail(`The character length (${len}) of the argument is too long. Specify an argument with a length that is less than or equal to "${max}" and then try the command again.`);
        }
      } else if (name === "validatescript") {
        const block = args[0];
        if (block instanceof ScriptBlockValue) {
          for (const item of enumerate(value)) {
            if (!toBool(this.interp.invokeBlock(block, scope, item, []))) fail(`The "${block.text.trim()}" validation script for the argument with value "${toStr(item)}" did not return a result of True. Determine why the validation script failed, and then try the command again.`);
          }
        }
      }
    }
    return value;
  }

  private runBlock(statements: Stmt[]) {
    if (this.exited) return;
    const scope = this.scope as Scope;
    try {
      this.interp.withSource(this.block.source, () => {
        const saved = this.interp.currentScope;
        this.interp.currentScope = scope;
        try {
          this.interp.execStatements(statements, scope, this.downstream);
        } finally {
          this.interp.currentScope = saved;
        }
      });
    } catch (error) {
      if (error instanceof ReturnSignal) return;
      if (error instanceof ExitSignal && this.scriptPath) {
        this.interp.lastExitCode = error.code;
        this.exited = true;
        return;
      }
      throw error;
    }
  }

  process(item: unknown, hasInput: boolean): void {
    const scope = this.scope as Scope;
    const processBlock = this.block.processBlock ?? (this.fn.isFilter ? this.block.endBlock : null);
    if (!processBlock) {
      if (hasInput) this.collected.push(item);
      return;
    }
    if (hasInput) {
      scope.vars.set("_", { name: "_", value: item });
      for (const { meta, byValue, byName } of this.pipelineParams) {
        if (byValue) {
          scope.vars.set(meta.name.toLowerCase(), { name: meta.name, value: this.convertValue(meta, item) });
          break;
        }
        if (byName && item instanceof PSObject) {
          const prop = [meta.name, ...meta.aliases].find((n) => item.has(n));
          if (prop) scope.vars.set(meta.name.toLowerCase(), { name: meta.name, value: this.convertValue(meta, item.get(prop)) });
        }
      }
    }
    this.runBlock(processBlock);
  }

  end(): void {
    try {
      const scope = this.scope as Scope;
      const endBlock = this.fn.isFilter ? null : this.block.endBlock;
      if (endBlock) {
        scope.vars.set("input", { name: "input", value: this.collected });
        if (this.collected.length > 0 && !this.block.processBlock) scope.vars.set("_", { name: "_", value: this.collected.at(-1) });
        this.runBlock(endBlock);
      }
    } finally {
      this.interp.exitCall();
    }
  }
}

interface ParamMeta {
  name: string;
  type: TypeName | null;
  typeLabel: string;
  isSwitch: boolean;
  aliases: string[];
  mandatory: boolean;
  position: number | null;
  valueFromPipeline: boolean;
  valueFromPipelineByPropertyName: boolean;
  hasParameterAttribute: boolean;
  defaultValue: Expr | null;
  attributes: AttributeAst[];
}

function constValue(expr: Expr | null): unknown {
  if (!expr) return true;
  if (expr.kind === "Const") return expr.value;
  if (expr.kind === "Variable") return expr.name.toLowerCase() === "true" ? true : expr.name.toLowerCase() === "false" ? false : null;
  return true;
}

function paramMeta(p: ParamAst): ParamMeta {
  const parameterAttr = p.attributes.find((a) => a.name.toLowerCase() === "parameter");
  const named = (key: string) => parameterAttr?.named.find((n) => n.name.toLowerCase() === key);
  const aliasAttr = p.attributes.find((a) => a.name.toLowerCase() === "alias");
  const aliases = aliasAttr ? aliasAttr.positional.flatMap((e) => (e.kind === "Const" ? [String(e.value)] : e.kind === "ArrayLiteral" ? e.items.filter((i) => i.kind === "Const").map((i) => String((i as { value: unknown }).value)) : [])) : [];
  const isSwitch = p.type?.name.toLowerCase() === "switch";
  const position = named("position");
  return {
    name: p.name,
    type: p.type,
    typeLabel: p.type ? `${p.type.name}${p.type.isArray ? "[]" : ""}` : "System.Object",
    isSwitch,
    aliases,
    mandatory: Boolean(named("mandatory") && toBool(constValue(named("mandatory")?.value ?? null))),
    position: position ? toNumber(constValue(position.value), true) : null,
    valueFromPipeline: Boolean(named("valuefrompipeline") && toBool(constValue(named("valuefrompipeline")?.value ?? null))),
    valueFromPipelineByPropertyName: Boolean(named("valuefrompipelinebypropertyname") && toBool(constValue(named("valuefrompipelinebypropertyname")?.value ?? null))),
    hasParameterAttribute: Boolean(parameterAttr),
    defaultValue: p.defaultValue,
    attributes: p.attributes,
  };
}
