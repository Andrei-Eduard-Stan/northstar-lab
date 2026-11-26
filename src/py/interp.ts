// Tree-walking interpreter for the lab's Python subset. Scripts run inside
// the browser with a step budget and time limit; files live in C:\Lab and
// the only "network" is the simulated Microsoft Graph in the northstar module.

import type { Arg, Expr, FPart, Param, Stmt } from "./ast";
import { makeBuiltins } from "./builtins";
import { formatValue, FormatError, percentFormat } from "./format";
import { PySyntaxError } from "./lexer";
import { getMethod } from "./methods";
import { stdModule } from "./modules";
import { parsePython } from "./parser";
import {
  floatRepr,
  hashKey,
  isInt,
  isNumeric,
  num,
  PyBuiltin,
  PyDict,
  PyException,
  PyFloat,
  PyFunction,
  PyIterator,
  PyList,
  PyModule,
  PyObject,
  PyRange,
  pyEquals,
  pyRepr,
  PySet,
  pyStr,
  PyThrow,
  PyTuple,
  PyType,
  NOT_IMPLEMENTED,
  ArgError,
  truthy,
  typeName,
  UnhashableError,
  type Kwargs,
  type PyValue,
  type Scope,
} from "./values";

export interface PyHost {
  /** Text written to stdout (print adds its own newlines). */
  stdout(text: string): void;
  stderr(text: string): void;
  readFile(name: string): string | null;
  /** Returns an error message, or null when saved. */
  writeFile(name: string, content: string): string | null;
  removeFile(name: string): boolean;
  listFiles(): string[];
  /** Lab time (ms since the epoch). */
  now(): number;
  argv: string[];
  env: Record<string, string>;
  /** Extra modules (northstar). */
  module(name: string, interp: Interp): PyModule | null;
}

export interface PyLimits {
  timeMs: number;
  maxSteps: number;
}

/** Stops the script (time or step budget): not catchable by except. */
export class PyHalt extends Error {}

class BreakSig {}
class ContinueSig {}
class ReturnSig {
  constructor(public readonly value: PyValue) {}
}
const BREAK = new BreakSig();
const CONTINUE = new ContinueSig();

interface Frame {
  func: string;
  line: number;
}

const MAX_DEPTH = 120;

export class Interp {
  readonly types: Record<string, PyType>;
  readonly builtins: Map<string, PyValue>;
  readonly globals: Scope;
  private readonly modules = new Map<string, PyModule>();
  private steps = 0;
  private deadline = 0;
  private frames: Frame[] = [];
  /** Exceptions being handled (for bare `raise`). */
  private handling: PyException[] = [];
  filename = "<string>";
  sourceLines: string[] = [];
  /** Run when the script ends: files left open are saved, like CPython at exit. */
  readonly atExit: (() => void)[] = [];

  constructor(
    readonly host: PyHost,
    private readonly limits: PyLimits,
  ) {
    const { builtins, types } = makeBuiltins(this);
    this.builtins = builtins;
    this.types = types;
    const vars = new Map<string, PyValue>();
    this.globals = { vars, parent: null, globals: null as unknown as Scope };
    this.globals.globals = this.globals;
    vars.set("__name__", "__main__");
  }

  // ------------------------------------------------------------- running
  /** Run a script. Returns the exit code (0, 1 for an uncaught exception, or sys.exit's code). */
  run(source: string, filename: string): number {
    this.filename = filename;
    this.sourceLines = source.split(/\r?\n/);
    this.steps = 0;
    this.deadline = Date.now() + this.limits.timeMs;
    this.globals.vars.set("__file__", filename);
    let program: Stmt[];
    try {
      program = parsePython(source);
    } catch (error) {
      if (error instanceof PySyntaxError) {
        const text = this.sourceLines[error.line - 1] ?? "";
        this.host.stderr(`  File "${filename}", line ${error.line}\n    ${text.trim()}\nSyntaxError: ${error.message}\n`);
        return 1;
      }
      throw error;
    }
    this.frames = [{ func: "<module>", line: 1 }];
    try {
      this.execBlock(program, this.globals);
      return 0;
    } catch (error) {
      if (error instanceof PyThrow) {
        const e = error.exc;
        if (e.type.name === "SystemExit") {
          const code = e.args[0];
          if (code === undefined || code === null) return 0;
          if (isInt(code)) return code;
          this.host.stderr(`${pyStr(code)}\n`);
          return 1;
        }
        this.host.stderr(this.formatTraceback(e));
        return 1;
      }
      if (error instanceof PyHalt) {
        this.host.stderr(`${error.message}\n`);
        return 1;
      }
      if (error instanceof BreakSig || error instanceof ContinueSig) {
        this.host.stderr(`SyntaxError: 'break' outside loop\n`);
        return 1;
      }
      if (error instanceof ReturnSig) {
        this.host.stderr(`SyntaxError: 'return' outside function\n`);
        return 1;
      }
      throw error;
    }
  }

  closeFiles(): void {
    for (const fn of this.atExit.splice(0)) {
      try {
        fn();
      } catch {
        // A file that can't be saved at exit is dropped, as CPython does.
      }
    }
  }

  formatTraceback(e: PyException): string {
    let out = "";
    if (e.cause) out += `${this.formatTraceback(e.cause)}\nThe above exception was the direct cause of the following exception:\n\n`;
    out += "Traceback (most recent call last):\n";
    for (const f of e.traceback) {
      out += `  File "${this.filename}", line ${f.line}, in ${f.func}\n`;
      const text = this.sourceLines[f.line - 1];
      if (text?.trim()) out += `    ${text.trim()}\n`;
    }
    const msg = this.excStr(e);
    const qualified = e.type.module === "builtins" ? e.type.name : `${e.type.module}.${e.type.name}`;
    out += msg ? `${qualified}: ${msg}\n` : `${qualified}\n`;
    return out;
  }

  /** str(exception): KeyError shows the key's repr, as Python does. */
  excStr(e: PyException): string {
    if (e.type.isSubclassOf(this.types.KeyError) && e.args.length === 1) return pyRepr(e.args[0]);
    return e.message;
  }

  tick(): void {
    this.steps += 1;
    if (this.steps > this.limits.maxSteps) throw new PyHalt(`The script was stopped after ${this.limits.maxSteps.toLocaleString("en-GB")} steps: is there an endless loop?`);
    if ((this.steps & 1023) === 0 && Date.now() > this.deadline) throw new PyHalt(`The script was stopped after ${Math.round(this.limits.timeMs / 1000)} seconds: is there an endless loop?`);
  }

  // ------------------------------------------------------------- errors
  makeExc(type: PyType, args: PyValue[]): PyException {
    return new PyException(type, args);
  }

  /** Raise a builtin exception by type name. */
  raise(typeName: string, message?: string): never {
    const type = this.types[typeName] ?? this.types.Exception;
    throw this.throwExc(new PyException(type, message === undefined ? [] : [message]));
  }

  throwExc(e: PyException): PyThrow {
    if (e.traceback.length === 0) e.traceback = this.frames.map((f) => ({ ...f }));
    return new PyThrow(e);
  }

  // ------------------------------------------------------------- scopes
  private lookup(name: string, scope: Scope): PyValue {
    for (let s: Scope | null = scope; s; s = s.parent) {
      if (s.globalNames?.has(name)) {
        const g = s.globals.vars.get(name);
        if (g !== undefined) return g;
        break;
      }
      const v = s.vars.get(name);
      if (v !== undefined) return v;
    }
    const g = scope.globals.vars.get(name);
    if (g !== undefined) return g;
    const b = this.builtins.get(name);
    if (b !== undefined) return b;
    return this.raise("NameError", `name '${name}' is not defined`);
  }

  private assignName(name: string, value: PyValue, scope: Scope) {
    if (scope.globalNames?.has(name)) {
      scope.globals.vars.set(name, value);
      return;
    }
    if (scope.nonlocalNames?.has(name)) {
      for (let s = scope.parent; s && s !== scope.globals; s = s.parent) {
        if (s.vars.has(name)) {
          s.vars.set(name, value);
          return;
        }
      }
    }
    scope.vars.set(name, value);
  }

  private deleteName(name: string, scope: Scope) {
    const target = scope.globalNames?.has(name) ? scope.globals : scope;
    if (!target.vars.delete(name)) this.raise("NameError", `name '${name}' is not defined`);
  }

  // ---------------------------------------------------------- statements
  execBlock(stmts: Stmt[], scope: Scope): void {
    for (const s of stmts) this.exec(s, scope);
  }

  private exec(s: Stmt, scope: Scope): void {
    this.tick();
    const frame = this.frames[this.frames.length - 1];
    frame.line = s.line;
    switch (s.k) {
      case "expr":
        this.eval(s.value, scope);
        return;
      case "assign": {
        const value = this.eval(s.value, scope);
        for (const t of s.targets) this.assign(t, value, scope);
        return;
      }
      case "annassign":
        if (s.value) this.assign(s.target, this.eval(s.value, scope), scope);
        return;
      case "augassign": {
        if (s.target.k === "name") {
          const current = this.lookup(s.target.id, scope);
          this.assignName(s.target.id, this.inplace(s.op, current, this.eval(s.value, scope)), scope);
        } else if (s.target.k === "index") {
          const obj = this.eval(s.target.value, scope);
          const key = this.eval(s.target.index, scope);
          const current = this.getItem(obj, key);
          this.setItem(obj, key, this.inplace(s.op, current, this.eval(s.value, scope)));
        } else if (s.target.k === "attr") {
          const obj = this.eval(s.target.value, scope);
          const current = this.getAttr(obj, s.target.attr);
          this.setAttr(obj, s.target.attr, this.inplace(s.op, current, this.eval(s.value, scope)));
        }
        return;
      }
      case "if":
        if (truthy(this.eval(s.test, scope))) this.execBlock(s.body, scope);
        else this.execBlock(s.orelse, scope);
        return;
      case "while": {
        let broke = false;
        while (truthy(this.eval(s.test, scope))) {
          this.tick();
          try {
            this.execBlock(s.body, scope);
          } catch (sig) {
            if (sig === BREAK) {
              broke = true;
              break;
            }
            if (sig === CONTINUE) continue;
            throw sig;
          }
        }
        if (!broke) this.execBlock(s.orelse, scope);
        return;
      }
      case "for": {
        let broke = false;
        for (const item of this.iter(this.eval(s.iter, scope))) {
          this.tick();
          this.assign(s.target, item, scope);
          try {
            this.execBlock(s.body, scope);
          } catch (sig) {
            if (sig === BREAK) {
              broke = true;
              break;
            }
            if (sig === CONTINUE) continue;
            throw sig;
          }
        }
        if (!broke) this.execBlock(s.orelse, scope);
        return;
      }
      case "def": {
        const fn = this.makeFunction(s.name, s.params, s.body, scope, s.doc);
        let value: PyValue = fn;
        for (const d of [...s.decorators].reverse()) value = this.call(this.eval(d, scope), [value]);
        this.assignName(s.name, value, scope);
        return;
      }
      case "return":
        throw new ReturnSig(s.value ? this.eval(s.value, scope) : null);
      case "pass":
        return;
      case "break":
        throw BREAK;
      case "continue":
        throw CONTINUE;
      case "raise": {
        if (!s.exc) {
          const current = this.handling[this.handling.length - 1];
          if (!current) this.raise("RuntimeError", "No active exception to reraise");
          throw new PyThrow(current);
        }
        const e = this.toException(this.eval(s.exc, scope));
        if (s.cause) {
          const cause = this.eval(s.cause, scope);
          e.cause = cause === null ? null : this.toException(cause);
        }
        e.traceback = [];
        throw this.throwExc(e);
      }
      case "try":
        this.execTry(s, scope);
        return;
      case "with":
        this.execWith(s.items, 0, s.body, scope);
        return;
      case "import":
        for (const n of s.names) {
          const mod = this.importModule(n.name);
          if (n.asname) this.assignName(n.asname, mod, scope);
          else {
            const top = n.name.split(".")[0];
            this.assignName(top, n.name.includes(".") ? this.importModule(top) : mod, scope);
          }
        }
        return;
      case "from": {
        const mod = this.importModule(s.module);
        for (const n of s.names) {
          if (n.name === "*") {
            for (const [k, v] of mod.attrs) if (!k.startsWith("_")) this.assignName(k, v, scope);
            continue;
          }
          let v = mod.attrs.get(n.name);
          if (v === undefined) {
            try {
              v = this.importModule(`${s.module}.${n.name}`);
            } catch {
              this.raise("ImportError", `cannot import name '${n.name}' from '${s.module}'`);
            }
          }
          this.assignName(n.asname ?? n.name, v as PyValue, scope);
        }
        return;
      }
      case "global":
        scope.globalNames ??= new Set();
        for (const n of s.names) scope.globalNames.add(n);
        return;
      case "nonlocal":
        scope.nonlocalNames ??= new Set();
        for (const n of s.names) scope.nonlocalNames.add(n);
        return;
      case "del":
        for (const t of s.targets) this.del(t, scope);
        return;
      case "assert":
        if (!truthy(this.eval(s.test, scope))) {
          const msg = s.msg ? this.eval(s.msg, scope) : undefined;
          throw this.throwExc(new PyException(this.types.AssertionError, msg === undefined ? [] : [msg]));
        }
        return;
    }
  }

  private execTry(s: Extract<Stmt, { k: "try" }>, scope: Scope) {
    try {
      let raised = false;
      try {
        this.execBlock(s.body, scope);
      } catch (error) {
        if (!(error instanceof PyThrow) && !(error instanceof UnhashableError) && !(error instanceof FormatError)) throw error;
        const exc = error instanceof PyThrow ? error.exc : this.wrapJsError(error);
        const handler = s.handlers.find((h) => !h.type || this.matches(exc, this.eval(h.type, scope)));
        if (!handler) throw error instanceof PyThrow ? error : this.throwExc(exc);
        raised = true;
        if (handler.name) this.assignName(handler.name, exc, scope);
        this.handling.push(exc);
        try {
          this.execBlock(handler.body, scope);
        } finally {
          this.handling.pop();
          if (handler.name) scope.vars.delete(handler.name);
        }
      }
      if (!raised) this.execBlock(s.orelse, scope);
    } finally {
      if (s.finalbody.length) this.execBlock(s.finalbody, scope);
    }
  }

  private wrapJsError(error: unknown): PyException {
    if (error instanceof UnhashableError) return this.throwExc(new PyException(this.types.TypeError, [error.message])).exc;
    if (error instanceof FormatError) return this.throwExc(new PyException(this.types[error.pyType], [error.message])).exc;
    return this.throwExc(new PyException(this.types.RuntimeError, [String(error)])).exc;
  }

  private matches(exc: PyException, spec: PyValue): boolean {
    if (spec instanceof PyType) return exc.type.isSubclassOf(spec);
    if (spec instanceof PyTuple) return spec.items.some((t) => this.matches(exc, t));
    return this.raise("TypeError", "catching classes that do not inherit from BaseException is not allowed");
  }

  private execWith(items: { expr: Expr; target: Expr | null }[], index: number, body: Stmt[], scope: Scope) {
    if (index >= items.length) {
      this.execBlock(body, scope);
      return;
    }
    const item = items[index];
    const manager = this.eval(item.expr, scope);
    const enter = manager instanceof PyObject ? manager.getter?.("__enter__") : undefined;
    const exit = manager instanceof PyObject ? manager.getter?.("__exit__") : undefined;
    if (!(enter instanceof PyBuiltin) || !(exit instanceof PyBuiltin)) this.raise("TypeError", `'${typeName(manager)}' object does not support the context manager protocol`);
    const value = this.call(enter as PyBuiltin, []);
    if (item.target) this.assign(item.target, value, scope);
    let failed = false;
    try {
      this.execWith(items, index + 1, body, scope);
    } catch (error) {
      failed = true;
      this.call(exit as PyBuiltin, [error instanceof PyThrow ? error.exc.type : null]);
      throw error;
    }
    if (!failed) this.call(exit as PyBuiltin, [null]);
  }

  importModule(name: string): PyModule {
    const cached = this.modules.get(name);
    if (cached) return cached;
    const mod = stdModule(name, this) ?? this.host.module(name, this);
    if (!mod) {
      const hint: Record<string, string> = {
        requests: " The lab has no internet access: use northstar.connect_graph() for the simulated Microsoft Graph.",
        msal: " Sign-in is handled for you: northstar.connect_graph() signs in as your persona.",
        msgraph: " Use northstar.connect_graph(): it speaks the Microsoft Graph REST API.",
        pandas: " Use the csv module and lists of dictionaries instead.",
        subprocess: " The lab's Python can't start processes.",
        socket: " The lab's Python has no network access.",
        urllib: " The lab's Python has no network access.",
      };
      this.raise("ModuleNotFoundError", `No module named '${name}'.${hint[name.split(".")[0]] ?? ""}`);
    }
    this.modules.set(name, mod as PyModule);
    return mod as PyModule;
  }

  // --------------------------------------------------------- assignment
  assign(target: Expr, value: PyValue, scope: Scope): void {
    switch (target.k) {
      case "name":
        this.assignName(target.id, value, scope);
        return;
      case "index":
        this.setItem(this.eval(target.value, scope), this.eval(target.index, scope), value);
        return;
      case "attr":
        this.setAttr(this.eval(target.value, scope), target.attr, value);
        return;
      case "tuple":
      case "list": {
        const items = this.toList(value);
        const star = target.items.findIndex((t) => t.k === "starred");
        if (star < 0) {
          if (items.length !== target.items.length) {
            if (items.length > target.items.length) this.raise("ValueError", `too many values to unpack (expected ${target.items.length})`);
            this.raise("ValueError", `not enough values to unpack (expected ${target.items.length}, got ${items.length})`);
          }
          target.items.forEach((t, i) => this.assign(t, items[i], scope));
          return;
        }
        const after = target.items.length - star - 1;
        if (items.length < target.items.length - 1) this.raise("ValueError", `not enough values to unpack (expected at least ${target.items.length - 1}, got ${items.length})`);
        target.items.slice(0, star).forEach((t, i) => this.assign(t, items[i], scope));
        const starred = target.items[star] as Extract<Expr, { k: "starred" }>;
        this.assign(starred.value, new PyList(items.slice(star, items.length - after)), scope);
        target.items.slice(star + 1).forEach((t, i) => this.assign(t, items[items.length - after + i], scope));
        return;
      }
      default:
        this.raise("SyntaxError", "cannot assign to expression");
    }
  }

  private del(target: Expr, scope: Scope) {
    if (target.k === "name") this.deleteName(target.id, scope);
    else if (target.k === "index") this.delItem(this.eval(target.value, scope), this.eval(target.index, scope));
    else if (target.k === "tuple" || target.k === "list") for (const t of target.items) this.del(t, scope);
    else if (target.k === "attr") {
      const obj = this.eval(target.value, scope);
      if (obj instanceof PyObject && obj.attrs.delete(target.attr)) return;
      this.raise("AttributeError", `'${typeName(obj)}' object has no attribute '${target.attr}'`);
    } else this.raise("SyntaxError", "cannot delete expression");
  }

  // ---------------------------------------------------------- functions
  makeFunction(name: string, params: Param[], body: Stmt[] | Expr, scope: Scope, doc: string | null): PyFunction {
    const defaults = new Map<string, PyValue>();
    for (const p of params) if (p.default) defaults.set(p.name, this.eval(p.default, scope));
    return new PyFunction(name, params, defaults, body, scope, doc);
  }

  call(fn: PyValue, args: PyValue[], kwargs: Kwargs = new Map()): PyValue {
    if (fn instanceof PyBuiltin) return this.native(() => fn.fn(args, kwargs));
    if (fn instanceof PyFunction) return this.callFunction(fn, args, kwargs);
    if (fn instanceof PyType) {
      if (!fn.construct) this.raise("TypeError", `cannot create '${fn.name}' instances`);
      const construct = fn.construct as NonNullable<PyType["construct"]>;
      return this.native(() => construct(args, kwargs));
    }
    if (fn instanceof PyObject) {
      const c = fn.getter?.("__call__");
      if (c instanceof PyBuiltin) return this.native(() => c.fn(args, kwargs));
    }
    return this.raise("TypeError", `'${typeName(fn)}' object is not callable`);
  }

  /** Native code signals argument and hashing problems with JS errors: surface them as Python exceptions. */
  native<T>(f: () => T): T {
    try {
      return f();
    } catch (error) {
      if (error instanceof ArgError || error instanceof UnhashableError) this.raise("TypeError", error.message);
      if (error instanceof FormatError) this.raise(error.pyType, error.message);
      throw error;
    }
  }

  private callFunction(fn: PyFunction, args: PyValue[], kwargs: Kwargs): PyValue {
    if (this.frames.length > MAX_DEPTH) this.raise("RecursionError", "maximum recursion depth exceeded");
    const scope: Scope = { vars: new Map(), parent: fn.closure, globals: fn.closure.globals };
    this.bindParams(fn, args, kwargs, scope);
    if (!Array.isArray(fn.body)) {
      // lambda
      this.frames.push({ func: "<lambda>", line: this.frames[this.frames.length - 1].line });
      try {
        return this.eval(fn.body as Expr, scope);
      } finally {
        this.frames.pop();
      }
    }
    this.frames.push({ func: fn.name, line: 0 });
    try {
      this.execBlock(fn.body, scope);
      return null;
    } catch (sig) {
      if (sig instanceof ReturnSig) return sig.value;
      throw sig;
    } finally {
      this.frames.pop();
    }
  }

  private bindParams(fn: PyFunction, args: PyValue[], kwargs: Kwargs, scope: Scope) {
    const positional = fn.params.filter((p) => p.kind === "pos");
    const varargs = fn.params.find((p) => p.kind === "varargs");
    const varkw = fn.params.find((p) => p.kind === "varkw");
    const fname = fn.name === "<lambda>" ? "<lambda>" : `${fn.name}()`;
    if (args.length > positional.length && !varargs) {
      const required = positional.filter((p) => !fn.defaults.has(p.name)).length;
      const takes = required === positional.length ? `${positional.length}` : `from ${required} to ${positional.length}`;
      this.raise("TypeError", `${fname} takes ${takes} positional argument${positional.length === 1 ? "" : "s"} but ${args.length} ${args.length === 1 ? "was" : "were"} given`);
    }
    const bound = new Map<string, PyValue>();
    positional.forEach((p, i) => {
      if (i < args.length) bound.set(p.name, args[i]);
    });
    if (varargs) bound.set(varargs.name, new PyTuple(args.slice(positional.length)));
    const extra = new PyDict();
    for (const [k, v] of kwargs) {
      const p = fn.params.find((x) => x.name === k && (x.kind === "pos" || x.kind === "kwonly"));
      if (!p) {
        if (!varkw) this.raise("TypeError", `${fname} got an unexpected keyword argument '${k}'`);
        extra.set(k, v);
        continue;
      }
      if (bound.has(k)) this.raise("TypeError", `${fname} got multiple values for argument '${k}'`);
      bound.set(k, v);
    }
    if (varkw) bound.set(varkw.name, extra);
    const missing: string[] = [];
    for (const p of fn.params) {
      if (p.kind === "varargs" || p.kind === "varkw" || bound.has(p.name)) continue;
      const d = fn.defaults.get(p.name);
      if (d !== undefined) bound.set(p.name, d);
      else missing.push(p.name);
    }
    if (missing.length) {
      const kwOnly = fn.params.find((p) => p.name === missing[0])?.kind === "kwonly";
      this.raise("TypeError", `${fname} missing ${missing.length} required ${kwOnly ? "keyword-only" : "positional"} argument${missing.length === 1 ? "" : "s"}: ${missing.map((m) => `'${m}'`).join(missing.length === 2 ? " and " : ", ")}`);
    }
    for (const [k, v] of bound) scope.vars.set(k, v);
  }

  private evalArgs(args: Arg[], scope: Scope): { pos: PyValue[]; kw: Kwargs } {
    const pos: PyValue[] = [];
    const kw: Kwargs = new Map();
    for (const a of args) {
      if (a.kind === "pos") pos.push(this.eval(a.value, scope));
      else if (a.kind === "star") pos.push(...this.toList(this.eval(a.value, scope)));
      else if (a.kind === "kw") {
        if (kw.has(a.name as string)) this.raise("SyntaxError", `keyword argument repeated: ${a.name}`);
        kw.set(a.name as string, this.eval(a.value, scope));
      } else {
        const d = this.eval(a.value, scope);
        if (!(d instanceof PyDict)) this.raise("TypeError", `argument after ** must be a mapping, not ${typeName(d)}`);
        for (const [k, v] of (d as PyDict).entries()) {
          if (typeof k !== "string") this.raise("TypeError", "keywords must be strings");
          kw.set(k as string, v);
        }
      }
    }
    return { pos, kw };
  }

  // -------------------------------------------------------- expressions
  eval(e: Expr, scope: Scope): PyValue {
    switch (e.k) {
      case "name":
        return this.lookup(e.id, scope);
      case "const":
        return e.float && typeof e.value === "number" ? new PyFloat(e.value) : e.value;
      case "fstr":
        return this.renderF(e.parts, scope);
      case "list":
        return new PyList(this.evalItems(e.items, scope));
      case "tuple":
        return new PyTuple(this.evalItems(e.items, scope));
      case "set": {
        const set = new PySet();
        for (const v of this.evalItems(e.items, scope)) this.hashed(() => set.add(v));
        return set;
      }
      case "dict": {
        const d = new PyDict();
        for (const entry of e.entries) {
          if (entry.key === null) {
            const other = this.eval(entry.value, scope);
            if (!(other instanceof PyDict)) this.raise("TypeError", `'${typeName(other)}' object is not a mapping`);
            for (const [k, v] of (other as PyDict).entries()) d.set(k, v);
          } else {
            const k = this.eval(entry.key, scope);
            const v = this.eval(entry.value, scope);
            this.hashed(() => d.set(k, v));
          }
        }
        return d;
      }
      case "starred":
        return this.raise("SyntaxError", "can't use starred expression here");
      case "unary": {
        const v = this.eval(e.operand, scope);
        if (e.op === "not") return !truthy(v);
        return this.unary(e.op, v);
      }
      case "bin":
        return this.binary(e.op, this.eval(e.left, scope), this.eval(e.right, scope));
      case "bool": {
        let v: PyValue = null;
        for (const item of e.values) {
          v = this.eval(item, scope);
          if (e.op === "and" ? !truthy(v) : truthy(v)) return v;
        }
        return v;
      }
      case "compare": {
        let left = this.eval(e.left, scope);
        for (let i = 0; i < e.ops.length; i++) {
          const right = this.eval(e.rights[i], scope);
          if (!this.compare(e.ops[i], left, right)) return false;
          left = right;
        }
        return true;
      }
      case "ifexp":
        return truthy(this.eval(e.test, scope)) ? this.eval(e.body, scope) : this.eval(e.orelse, scope);
      case "lambda":
        return this.makeFunction("<lambda>", e.params, e.body, scope, null);
      case "call": {
        const fn = this.eval(e.func, scope);
        const { pos, kw } = this.evalArgs(e.args, scope);
        return this.call(fn, pos, kw);
      }
      case "attr":
        return this.getAttr(this.eval(e.value, scope), e.attr);
      case "index":
        return this.getItem(this.eval(e.value, scope), this.eval(e.index, scope));
      case "slice":
        return new PyObject(this.types.slice, null, {
          lower: e.lower ? this.eval(e.lower, scope) : null,
          upper: e.upper ? this.eval(e.upper, scope) : null,
          step: e.step ? this.eval(e.step, scope) : null,
        });
      case "comp":
        return this.comprehension(e, scope);
    }
  }

  private evalItems(items: Expr[], scope: Scope): PyValue[] {
    const out: PyValue[] = [];
    for (const item of items) {
      if (item.k === "starred") out.push(...this.toList(this.eval(item.value, scope)));
      else out.push(this.eval(item, scope));
    }
    return out;
  }

  private hashed(fn: () => void) {
    try {
      fn();
    } catch (error) {
      if (error instanceof UnhashableError) this.raise("TypeError", error.message);
      throw error;
    }
  }

  private renderF(parts: FPart[], scope: Scope): string {
    let out = "";
    for (const p of parts) {
      if (typeof p === "string") {
        out += p;
        continue;
      }
      let v = this.eval(p.expr, scope);
      if (p.conversion === "r" || p.conversion === "a") v = pyRepr(v);
      else if (p.conversion === "s") v = this.str(v);
      const spec = p.spec ? this.renderF(p.spec, scope) : "";
      if (p.debug) out += p.debug;
      out += this.format(v, spec);
    }
    return out;
  }

  format(v: PyValue, spec: string): string {
    try {
      return formatValue(v, spec, (obj, s) => {
        const f = obj.getter?.("__format__");
        if (f instanceof PyBuiltin) return pyStr(this.call(f, [s]));
        return s ? null : this.str(obj);
      });
    } catch (error) {
      if (error instanceof FormatError) this.raise(error.pyType, error.message);
      throw error;
    }
  }

  private comprehension(e: Extract<Expr, { k: "comp" }>, scope: Scope): PyValue {
    const inner: Scope = { vars: new Map(), parent: scope, globals: scope.globals };
    const list: PyValue[] = [];
    const dict = e.kind === "dict" ? new PyDict() : null;
    const run = (level: number) => {
      if (level === e.gens.length) {
        if (dict) {
          const k = this.eval(e.elt, inner);
          const v = this.eval(e.value as Expr, inner);
          this.hashed(() => dict.set(k, v));
        } else list.push(this.eval(e.elt, inner));
        return;
      }
      const g = e.gens[level];
      // The first iterable is evaluated in the enclosing scope, like Python.
      const source = this.eval(g.iter, level === 0 ? scope : inner);
      for (const item of this.iter(source)) {
        this.tick();
        this.assign(g.target, item, inner);
        if (g.ifs.every((c) => truthy(this.eval(c, inner)))) run(level + 1);
      }
    };
    run(0);
    if (dict) return dict;
    if (e.kind === "set") {
      const set = new PySet();
      for (const v of list) this.hashed(() => set.add(v));
      return set;
    }
    if (e.kind === "gen") {
      let i = 0;
      return new PyIterator(() => (i < list.length ? { done: false, value: list[i++] } : { done: true, value: null }));
    }
    return new PyList(list);
  }

  // ---------------------------------------------------------- operators
  private unary(op: "-" | "+" | "~", v: PyValue): PyValue {
    if (typeof v === "boolean") v = v ? 1 : 0;
    if (typeof v === "number") return op === "-" ? -v : op === "+" ? v : ~v;
    if (v instanceof PyFloat && op !== "~") return new PyFloat(op === "-" ? -v.v : v.v);
    if (v instanceof PyObject) {
      const f = v.getter?.(op === "-" ? "__neg__" : "__pos__");
      if (f instanceof PyBuiltin) return this.call(f, []);
    }
    return this.raise("TypeError", `bad operand type for unary ${op}: '${typeName(v)}'`);
  }

  private inplace(op: string, a: PyValue, b: PyValue): PyValue {
    if (op === "+" && a instanceof PyList) {
      a.items.push(...this.toList(b));
      return a;
    }
    if (op === "|" && a instanceof PyDict && b instanceof PyDict) {
      for (const [k, v] of b.entries()) a.set(k, v);
      return a;
    }
    return this.binary(op, a, b);
  }

  binary(op: string, a: PyValue, b: PyValue): PyValue {
    const intLike = (v: PyValue): v is number | boolean => typeof v === "number" || typeof v === "boolean";
    if (isNumeric(a) && isNumeric(b)) {
      const x = num(a);
      const y = num(b);
      const ints = intLike(a) && intLike(b);
      switch (op) {
        case "+":
          return ints ? x + y : new PyFloat(x + y);
        case "-":
          return ints ? x - y : new PyFloat(x - y);
        case "*":
          return ints ? x * y : new PyFloat(x * y);
        case "/":
          if (y === 0) this.raise("ZeroDivisionError", "division by zero");
          return new PyFloat(x / y);
        case "//":
          if (y === 0) this.raise("ZeroDivisionError", ints ? "integer division or modulo by zero" : "float floor division by zero");
          return ints ? Math.floor(x / y) : new PyFloat(Math.floor(x / y));
        case "%": {
          if (y === 0) this.raise("ZeroDivisionError", ints ? "integer modulo by zero" : "float modulo");
          const r = x - Math.floor(x / y) * y;
          return ints ? r : new PyFloat(r);
        }
        case "**": {
          if (x === 0 && y < 0) this.raise("ZeroDivisionError", "0.0 cannot be raised to a negative power");
          const r = x ** y;
          return ints && y >= 0 ? r : new PyFloat(r);
        }
        case "&":
        case "|":
        case "^":
        case "<<":
        case ">>":
          if (!ints) break;
          return op === "&" ? x & y : op === "|" ? x | y : op === "^" ? x ^ y : op === "<<" ? x * 2 ** y : Math.floor(x / 2 ** y);
      }
    }
    if (typeof a === "string") {
      if (op === "+" && typeof b === "string") return a + b;
      if (op === "*" && intLike(b)) return a.repeat(Math.max(0, num(b)));
      if (op === "%") {
        try {
          return percentFormat(a, b, (obj, spec) => this.format(obj, spec));
        } catch (error) {
          if (error instanceof FormatError) this.raise(error.pyType, error.message);
          throw error;
        }
      }
      if (op === "+") this.raise("TypeError", `can only concatenate str (not "${typeName(b)}") to str`);
    }
    if (op === "*" && intLike(a) && (typeof b === "string" || b instanceof PyList || b instanceof PyTuple)) return this.binary("*", b, a);
    if (a instanceof PyList) {
      if (op === "+" && b instanceof PyList) return new PyList([...a.items, ...b.items]);
      if (op === "*" && intLike(b)) return new PyList(Array.from({ length: Math.max(0, num(b)) }, () => a.items).flat());
      if (op === "+") this.raise("TypeError", `can only concatenate list (not "${typeName(b)}") to list`);
    }
    if (a instanceof PyTuple) {
      if (op === "+" && b instanceof PyTuple) return new PyTuple([...a.items, ...b.items]);
      if (op === "*" && intLike(b)) return new PyTuple(Array.from({ length: Math.max(0, num(b)) }, () => a.items).flat());
    }
    if (a instanceof PySet && b instanceof PySet) {
      const out = new PySet();
      if (op === "|") for (const v of [...a.items(), ...b.items()]) out.add(v);
      else if (op === "&") {
        for (const v of a.items()) if (b.has(v)) out.add(v);
      } else if (op === "-") {
        for (const v of a.items()) if (!b.has(v)) out.add(v);
      } else if (op === "^") {
        for (const v of a.items()) if (!b.has(v)) out.add(v);
        for (const v of b.items()) if (!a.has(v)) out.add(v);
      } else return this.unsupported(op, a, b);
      return out;
    }
    if (a instanceof PyDict && b instanceof PyDict && op === "|") {
      const out = PyDict.from(a.entries());
      for (const [k, v] of b.entries()) out.set(k, v);
      return out;
    }
    if (a instanceof PyObject) {
      const f = a.getter?.(`__op${op}__`);
      if (f instanceof PyBuiltin) {
        const r = this.call(f, [b]);
        if (r !== NOT_IMPLEMENTED) return r;
      }
    }
    if (b instanceof PyObject) {
      const f = b.getter?.(`__rop${op}__`);
      if (f instanceof PyBuiltin) {
        const r = this.call(f, [a]);
        if (r !== NOT_IMPLEMENTED) return r;
      }
    }
    return this.unsupported(op, a, b);
  }

  private unsupported(op: string, a: PyValue, b: PyValue): never {
    return this.raise("TypeError", `unsupported operand type(s) for ${op}: '${typeName(a)}' and '${typeName(b)}'`);
  }

  /** a < b for sorting and comparisons (TypeError when not comparable). */
  lessThan(a: PyValue, b: PyValue): boolean {
    if (isNumeric(a) && isNumeric(b)) return num(a) < num(b);
    if (typeof a === "string" && typeof b === "string") return a < b;
    if ((a instanceof PyList && b instanceof PyList) || (a instanceof PyTuple && b instanceof PyTuple)) {
      const n = Math.min(a.items.length, b.items.length);
      for (let i = 0; i < n; i++) {
        if (pyEquals(a.items[i], b.items[i])) continue;
        return this.lessThan(a.items[i], b.items[i]);
      }
      return a.items.length < b.items.length;
    }
    if (a instanceof PySet && b instanceof PySet) return a.map.size < b.map.size && a.items().every((v) => b.has(v));
    if (a instanceof PyObject && b instanceof PyObject) {
      const ka = a.getter?.("__sortkey__");
      const kb = b.getter?.("__sortkey__");
      if (typeof ka === "number" && typeof kb === "number" && a.type === b.type) return ka < kb;
    }
    return this.raise("TypeError", `'<' not supported between instances of '${typeName(a)}' and '${typeName(b)}'`);
  }

  compare(op: string, a: PyValue, b: PyValue): boolean {
    switch (op) {
      case "==":
        return pyEquals(a, b);
      case "!=":
        return !pyEquals(a, b);
      case "<":
        return this.lessThan(a, b);
      case ">":
        return this.lessThan(b, a);
      case "<=":
        return pyEquals(a, b) || this.lessThan(a, b);
      case ">=":
        return pyEquals(a, b) || this.lessThan(b, a);
      case "in":
        return this.contains(b, a);
      case "not in":
        return !this.contains(b, a);
      case "is":
        return a === b;
      case "is not":
        return a !== b;
    }
    return false;
  }

  contains(container: PyValue, item: PyValue): boolean {
    if (typeof container === "string") {
      if (typeof item !== "string") this.raise("TypeError", `'in <string>' requires string as left operand, not ${typeName(item)}`);
      return container.includes(item as string);
    }
    if (container instanceof PyList || container instanceof PyTuple) return container.items.some((x) => pyEquals(x, item));
    if (container instanceof PyDict) return this.hashedHas(() => container.has(item));
    if (container instanceof PySet) return this.hashedHas(() => container.has(item));
    if (container instanceof PyRange) {
      if (!isNumeric(item)) return false;
      const v = num(item);
      const i = (v - container.start) / container.step;
      return Number.isInteger(i) && i >= 0 && i < container.length;
    }
    if (container instanceof PyObject) {
      const f = container.getter?.("__contains__");
      if (f instanceof PyBuiltin) return truthy(this.call(f, [item]));
    }
    for (const v of this.iter(container)) if (pyEquals(v, item)) return true;
    return false;
  }

  private hashedHas(fn: () => boolean): boolean {
    try {
      return fn();
    } catch (error) {
      if (error instanceof UnhashableError) return this.raise("TypeError", error.message);
      throw error;
    }
  }

  // ------------------------------------------------ attributes and items
  getAttr(obj: PyValue, name: string): PyValue {
    if (obj instanceof PyModule) {
      const v = obj.attrs.get(name);
      if (v === undefined) this.raise("AttributeError", `module '${obj.name}' has no attribute '${name}'`);
      return v as PyValue;
    }
    if (obj instanceof PyObject) {
      const v = obj.attrs.get(name) ?? obj.getter?.(name);
      if (v === undefined) this.raise("AttributeError", `'${obj.type.name}' object has no attribute '${name}'`);
      return v as PyValue;
    }
    if (obj instanceof PyException) {
      if (name === "args") return new PyTuple(obj.args);
      if (name === "__class__") return obj.type;
      if (name === "__cause__") return obj.cause;
      const v = obj.attrs.get(name);
      if (v !== undefined) return v;
      this.raise("AttributeError", `'${obj.type.name}' object has no attribute '${name}'`);
    }
    if (obj instanceof PyType) {
      if (name === "__name__") return obj.name;
      const v = obj.attrs.get(name);
      if (v !== undefined) return v;
      // Unbound methods of built-in types: str.lower, list.append, dict.get...
      const samples: Record<string, PyValue> = { str: "", list: new PyList([]), tuple: new PyTuple([]), dict: new PyDict(), set: new PySet(), int: 0, float: new PyFloat(0) };
      const sample = obj.module === "builtins" ? samples[obj.name] : undefined;
      if (sample !== undefined && getMethod(this, sample, name)) {
        return new PyBuiltin(`${obj.name}.${name}`, (args, kwargs) => {
          const self = args[0];
          if (self === undefined || typeName(self) !== obj.name) this.raise("TypeError", `descriptor '${name}' for '${obj.name}' objects doesn't apply to a '${typeName(self ?? null)}' object`);
          return this.call(getMethod(this, self as PyValue, name) as PyBuiltin, args.slice(1), kwargs);
        });
      }
      this.raise("AttributeError", `type object '${obj.name}' has no attribute '${name}'`);
    }
    if (obj instanceof PyFunction) {
      if (name === "__name__") return obj.name;
      if (name === "__doc__") return obj.doc;
      this.raise("AttributeError", `'function' object has no attribute '${name}'`);
    }
    if (obj instanceof PyBuiltin && name === "__name__") return obj.name;
    const m = getMethod(this, obj, name);
    if (m) return m;
    if (obj instanceof PyFloat || typeof obj === "number" || typeof obj === "boolean") {
      if (name === "real") return obj;
      if (name === "imag") return 0;
    }
    return this.raise("AttributeError", `'${typeName(obj)}' object has no attribute '${name}'`);
  }

  setAttr(obj: PyValue, name: string, value: PyValue): void {
    if (obj instanceof PyObject && !obj.type.attrs.get("__readonly__")) {
      obj.attrs.set(name, value);
      return;
    }
    if (obj instanceof PyException) {
      obj.attrs.set(name, value);
      return;
    }
    if (obj instanceof PyFunction || obj instanceof PyModule) {
      if (obj instanceof PyModule) obj.attrs.set(name, value);
      return;
    }
    this.raise("AttributeError", `'${typeName(obj)}' object has no attribute '${name}' and it can't be set`);
  }

  private index(len: number, key: PyValue, kind: string): number {
    if (!isNumeric(key) || key instanceof PyFloat) this.raise("TypeError", `${kind} indices must be integers or slices, not ${typeName(key)}`);
    let i = num(key);
    if (i < 0) i += len;
    if (i < 0 || i >= len) this.raise("IndexError", `${kind} index out of range`);
    return i;
  }

  sliceIndices(len: number, s: PyObject): number[] {
    const d = s.data as { lower: PyValue; upper: PyValue; step: PyValue };
    const step = d.step === null ? 1 : num(d.step);
    if (step === 0) this.raise("ValueError", "slice step cannot be zero");
    const clamp = (v: PyValue, dflt: number, lo: number, hi: number) => {
      if (v === null) return dflt;
      let x = num(v);
      if (Number.isNaN(x)) this.raise("TypeError", "slice indices must be integers or None");
      if (x < 0) x += len;
      return Math.min(Math.max(x, lo), hi);
    };
    const out: number[] = [];
    if (step > 0) {
      const start = clamp(d.lower, 0, 0, len);
      const stop = clamp(d.upper, len, 0, len);
      for (let i = start; i < stop; i += step) out.push(i);
    } else {
      const start = clamp(d.lower, len - 1, -1, len - 1);
      const stop = clamp(d.upper, -1, -1, len - 1);
      for (let i = start; i > stop; i += step) out.push(i);
    }
    return out;
  }

  getItem(obj: PyValue, key: PyValue): PyValue {
    const isSlice = key instanceof PyObject && key.type === this.types.slice;
    if (obj instanceof PyList || obj instanceof PyTuple) {
      if (isSlice) {
        const items = this.sliceIndices(obj.items.length, key as PyObject).map((i) => obj.items[i]);
        return obj instanceof PyList ? new PyList(items) : new PyTuple(items);
      }
      return obj.items[this.index(obj.items.length, key, obj instanceof PyList ? "list" : "tuple")];
    }
    if (typeof obj === "string") {
      const chars = [...obj];
      if (isSlice) return this.sliceIndices(chars.length, key as PyObject).map((i) => chars[i]).join("");
      return chars[this.index(chars.length, key, "string")];
    }
    if (obj instanceof PyDict) {
      const v = this.hashedGet(obj, key);
      if (v !== undefined) return v;
      if (obj.counter) return 0;
      if (obj.defaultFactory !== null) {
        const created = this.call(obj.defaultFactory, []);
        obj.set(key, created);
        return created;
      }
      throw this.throwExc(new PyException(this.types.KeyError, [key]));
    }
    if (obj instanceof PyRange) {
      if (isSlice) return new PyList(this.sliceIndices(obj.length, key as PyObject).map((i) => obj.at(i)));
      return obj.at(this.index(obj.length, key, "range object"));
    }
    if (obj instanceof PyObject) {
      const f = obj.getter?.("__getitem__");
      if (f instanceof PyBuiltin) return this.call(f, [key]);
    }
    if (obj instanceof PyType && obj.attrs.has("__class_getitem__")) return obj;
    return this.raise("TypeError", `'${typeName(obj)}' object is not subscriptable`);
  }

  private hashedGet(d: PyDict, key: PyValue): PyValue | undefined {
    try {
      return d.get(key);
    } catch (error) {
      if (error instanceof UnhashableError) return this.raise("TypeError", error.message);
      throw error;
    }
  }

  setItem(obj: PyValue, key: PyValue, value: PyValue): void {
    if (obj instanceof PyList) {
      if (key instanceof PyObject && key.type === this.types.slice) {
        const idx = this.sliceIndices(obj.items.length, key);
        const values = this.toList(value);
        const d = key.data as { step: PyValue };
        if (d.step === null || num(d.step) === 1) {
          const start = idx.length ? idx[0] : Math.min(Math.max(0, (key.data as { lower: PyValue }).lower === null ? 0 : num((key.data as { lower: PyValue }).lower)), obj.items.length);
          obj.items.splice(start, idx.length, ...values);
        } else {
          if (values.length !== idx.length) this.raise("ValueError", `attempt to assign sequence of size ${values.length} to extended slice of size ${idx.length}`);
          idx.forEach((i, j) => (obj.items[i] = values[j]));
        }
        return;
      }
      obj.items[this.index(obj.items.length, key, "list assignment")] = value;
      return;
    }
    if (obj instanceof PyDict) {
      this.hashed(() => obj.set(key, value));
      return;
    }
    if (obj instanceof PyObject) {
      const f = obj.getter?.("__setitem__");
      if (f instanceof PyBuiltin) {
        this.call(f, [key, value]);
        return;
      }
    }
    this.raise("TypeError", `'${typeName(obj)}' object does not support item assignment`);
  }

  private delItem(obj: PyValue, key: PyValue) {
    if (obj instanceof PyList) {
      if (key instanceof PyObject && key.type === this.types.slice) {
        const idx = new Set(this.sliceIndices(obj.items.length, key));
        obj.items = obj.items.filter((_, i) => !idx.has(i));
        return;
      }
      obj.items.splice(this.index(obj.items.length, key, "list assignment"), 1);
      return;
    }
    if (obj instanceof PyDict) {
      if (!this.hashedHas(() => obj.delete(key))) throw this.throwExc(new PyException(this.types.KeyError, [key]));
      return;
    }
    this.raise("TypeError", `'${typeName(obj)}' object doesn't support item deletion`);
  }

  // ----------------------------------------------------------- iteration
  *iter(v: PyValue): Generator<PyValue> {
    if (v instanceof PyList) {
      for (let i = 0; i < v.items.length; i++) yield v.items[i];
      return;
    }
    if (v instanceof PyTuple) {
      yield* v.items;
      return;
    }
    if (typeof v === "string") {
      yield* [...v];
      return;
    }
    if (v instanceof PyDict) {
      const size = v.size;
      for (const k of v.keys()) {
        if (v.size !== size) this.raise("RuntimeError", "dictionary changed size during iteration");
        yield k;
      }
      return;
    }
    if (v instanceof PySet) {
      yield* v.items();
      return;
    }
    if (v instanceof PyRange) {
      for (let i = 0; i < v.length; i++) yield v.at(i);
      return;
    }
    if (v instanceof PyIterator) {
      for (;;) {
        const r = v.nextFn();
        if (r.done) return;
        yield r.value;
      }
    }
    if (v instanceof PyObject) {
      const it = v.getter?.("__iter__");
      if (it instanceof PyBuiltin) {
        yield* this.iter(this.call(it, []));
        return;
      }
    }
    this.raise("TypeError", `'${typeName(v)}' object is not iterable`);
  }

  toList(v: PyValue): PyValue[] {
    if (v instanceof PyList || v instanceof PyTuple) return [...v.items];
    return [...this.iter(v)];
  }

  /** An iterator object over any iterable (iter()). */
  iterator(v: PyValue): PyIterator {
    if (v instanceof PyIterator) return v;
    const gen = this.iter(v);
    return new PyIterator(() => {
      const r = gen.next();
      return r.done ? { done: true, value: null } : { done: false, value: r.value };
    });
  }

  // --------------------------------------------------------- conversion
  str(v: PyValue): string {
    if (v instanceof PyException) return this.excStr(v);
    return pyStr(v);
  }

  toException(v: PyValue): PyException {
    if (v instanceof PyException) return v;
    if (v instanceof PyType && v.isSubclassOf(this.types.BaseException)) {
      const made = this.call(v, []);
      if (made instanceof PyException) return made;
    }
    return this.raise("TypeError", "exceptions must derive from BaseException");
  }

  hashKeyOf(v: PyValue): string {
    try {
      return hashKey(v);
    } catch (error) {
      if (error instanceof UnhashableError) return this.raise("TypeError", error.message);
      throw error;
    }
  }

  floatText(v: number): string {
    return floatRepr(v);
  }
}
