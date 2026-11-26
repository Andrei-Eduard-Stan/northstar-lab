// Runtime values for the lab's Python subset. ints are JS numbers, floats are
// boxed (PyFloat) so 2 and 2.0 print and divide like Python, str is a JS
// string, None is null, and containers/objects are small classes.

import type { Param, Stmt, Expr } from "./ast";

export class PyFloat {
  constructor(public readonly v: number) {}
}

export class PyList {
  constructor(public items: PyValue[]) {}
}

export class PyTuple {
  constructor(public readonly items: PyValue[]) {}
}

export class PyDict {
  map = new Map<string, [PyValue, PyValue]>();
  /** defaultdict: called for a missing key. */
  defaultFactory: PyValue = null;
  /** collections.Counter: missing keys read as 0. */
  counter = false;
  static from(entries: [PyValue, PyValue][]): PyDict {
    const d = new PyDict();
    for (const [k, v] of entries) d.set(k, v);
    return d;
  }
  get(key: PyValue): PyValue | undefined {
    return this.map.get(hashKey(key))?.[1];
  }
  set(key: PyValue, value: PyValue) {
    const h = hashKey(key);
    const existing = this.map.get(h);
    this.map.set(h, [existing ? existing[0] : key, value]);
  }
  has(key: PyValue): boolean {
    return this.map.has(hashKey(key));
  }
  delete(key: PyValue): boolean {
    return this.map.delete(hashKey(key));
  }
  keys(): PyValue[] {
    return [...this.map.values()].map((e) => e[0]);
  }
  values(): PyValue[] {
    return [...this.map.values()].map((e) => e[1]);
  }
  entries(): [PyValue, PyValue][] {
    return [...this.map.values()];
  }
  get size(): number {
    return this.map.size;
  }
}

export class PySet {
  map = new Map<string, PyValue>();
  constructor(items: PyValue[] = [], public readonly frozen = false) {
    for (const i of items) this.add(i);
  }
  add(v: PyValue) {
    this.map.set(hashKey(v), v);
  }
  has(v: PyValue): boolean {
    return this.map.has(hashKey(v));
  }
  delete(v: PyValue): boolean {
    return this.map.delete(hashKey(v));
  }
  /** Iteration order: small non-negative ints come out ascending, as in CPython; anything else in insertion order. */
  items(): PyValue[] {
    const values = [...this.map.values()];
    if (values.length > 1 && values.every((v) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1e9)) return (values as number[]).sort((a, b) => a - b);
    return values;
  }
}

export class PyRange {
  constructor(
    public readonly start: number,
    public readonly stop: number,
    public readonly step: number,
  ) {}
  get length(): number {
    const n = this.step > 0 ? Math.ceil((this.stop - this.start) / this.step) : Math.ceil((this.start - this.stop) / -this.step);
    return Math.max(0, n);
  }
  at(i: number): number {
    return this.start + i * this.step;
  }
}

export interface Scope {
  vars: Map<string, PyValue>;
  parent: Scope | null;
  globals: Scope;
  /** Names declared global / nonlocal in this (function) scope. */
  globalNames?: Set<string>;
  nonlocalNames?: Set<string>;
}

export class PyFunction {
  constructor(
    public readonly name: string,
    public readonly params: Param[],
    public readonly defaults: Map<string, PyValue>,
    public readonly body: Stmt[] | Expr,
    public readonly closure: Scope,
    public readonly doc: string | null,
  ) {}
}

export type Kwargs = Map<string, PyValue>;
export type NativeFn = (args: PyValue[], kwargs: Kwargs) => PyValue;

/** A function implemented in TypeScript (builtins and bound methods). */
export class PyBuiltin {
  constructor(
    public readonly name: string,
    public readonly fn: NativeFn,
  ) {}
}

/** A type object: int, str, list, ValueError, datetime... Calling it constructs. */
export class PyType {
  constructor(
    public readonly name: string,
    public readonly construct: NativeFn | null,
    public readonly base: PyType | null = null,
    public readonly attrs: Map<string, PyValue> = new Map(),
    public readonly module = "builtins",
  ) {}
  isSubclassOf(other: PyType): boolean {
    if (this === other) return true;
    return this.base ? this.base.isSubclassOf(other) : false;
  }
}

/** An exception instance. */
export class PyException {
  attrs = new Map<string, PyValue>();
  traceback: { line: number; func: string }[] = [];
  cause: PyException | null = null;
  constructor(
    public readonly type: PyType,
    public readonly args: PyValue[],
  ) {}
  get message(): string {
    if (this.args.length === 0) return "";
    if (this.args.length === 1) return pyStr(this.args[0]);
    return pyRepr(new PyTuple(this.args));
  }
}

export class PyModule {
  constructor(
    public readonly name: string,
    public readonly attrs: Map<string, PyValue>,
  ) {}
}

/**
 * A native object with attributes and methods (file objects, csv writers,
 * datetimes, Graph responses...). getattr consults `attrs`, then `getter`.
 */
export class PyObject {
  attrs = new Map<string, PyValue>();
  constructor(
    public readonly type: PyType,
    public getter: ((name: string) => PyValue | undefined) | null = null,
    public data: unknown = null,
  ) {}
}

export class PyIterator {
  constructor(public readonly nextFn: () => { done: boolean; value: PyValue }) {}
}

export type PyValue = null | boolean | number | string | PyFloat | PyList | PyTuple | PyDict | PySet | PyRange | PyFunction | PyBuiltin | PyType | PyException | PyModule | PyObject | PyIterator;

/** A Python exception travelling through the JS stack. */
export class PyThrow extends Error {
  constructor(public readonly exc: PyException) {
    super(exc.message);
  }
}

// ------------------------------------------------------------------ helpers
export function isInt(v: PyValue): v is number {
  return typeof v === "number";
}

export function isNumeric(v: PyValue): v is number | boolean | PyFloat {
  return typeof v === "number" || typeof v === "boolean" || v instanceof PyFloat;
}

export function num(v: PyValue): number {
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v instanceof PyFloat) return v.v;
  return NaN;
}

export function floatRepr(x: number): string {
  if (Number.isNaN(x)) return "nan";
  if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const ax = Math.abs(x);
  if (ax >= 1e16 || ax < 1e-4) {
    const [m, e] = x.toExponential().split("e");
    return `${m}e${e.startsWith("-") ? "-" : "+"}${e.replace(/^[+-]/, "").padStart(2, "0")}`;
  }
  const s = String(x);
  return Number.isInteger(x) ? `${s}.0` : s;
}

function strRepr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  let out = "";
  for (const ch of s) {
    if (ch === "\\") out += "\\\\";
    else if (ch === quote) out += `\\${quote}`;
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127) out += `\\x${ch.charCodeAt(0).toString(16).padStart(2, "0")}`;
    else out += ch;
  }
  return quote + out + quote;
}

export function typeName(v: PyValue): string {
  if (v === null) return "NoneType";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return "int";
  if (typeof v === "string") return "str";
  if (v instanceof PyFloat) return "float";
  if (v instanceof PyList) return "list";
  if (v instanceof PyTuple) return "tuple";
  if (v instanceof PyDict) return v.counter ? "Counter" : v.defaultFactory !== null ? "defaultdict" : "dict";
  if (v instanceof PySet) return v.frozen ? "frozenset" : "set";
  if (v instanceof PyRange) return "range";
  if (v instanceof PyFunction) return "function";
  if (v instanceof PyBuiltin) return "builtin_function_or_method";
  if (v instanceof PyType) return "type";
  if (v instanceof PyException) return v.type.name;
  if (v instanceof PyModule) return "module";
  if (v instanceof PyObject) return v.type.name;
  if (v instanceof PyIterator) return "iterator";
  return "object";
}

export function pyRepr(v: PyValue, seen: Set<unknown> = new Set()): string {
  if (v === null) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "number") return Number.isFinite(v) ? (Number.isInteger(v) ? v.toFixed(0) : String(v)) : floatRepr(v);
  if (typeof v === "string") return strRepr(v);
  if (v instanceof PyFloat) return floatRepr(v.v);
  if (seen.has(v)) return v instanceof PyList ? "[...]" : v instanceof PyDict ? "{...}" : "...";
  if (v instanceof PyList) {
    seen.add(v);
    const s = `[${v.items.map((x) => pyRepr(x, seen)).join(", ")}]`;
    seen.delete(v);
    return s;
  }
  if (v instanceof PyTuple) return v.items.length === 1 ? `(${pyRepr(v.items[0], seen)},)` : `(${v.items.map((x) => pyRepr(x, seen)).join(", ")})`;
  if (v instanceof PyDict) {
    seen.add(v);
    const body = v.entries().map(([k, x]) => `${pyRepr(k, seen)}: ${pyRepr(x, seen)}`).join(", ");
    seen.delete(v);
    if (v.counter) return `Counter({${body}})`;
    if (v.defaultFactory !== null) return `defaultdict(${pyRepr(v.defaultFactory)}, {${body}})`;
    return `{${body}}`;
  }
  if (v instanceof PySet) {
    const items = v.items();
    if (v.frozen) return `frozenset({${items.map((x) => pyRepr(x, seen)).join(", ")}})`;
    return items.length ? `{${items.map((x) => pyRepr(x, seen)).join(", ")}}` : "set()";
  }
  if (v instanceof PyRange) return v.step === 1 ? `range(${v.start}, ${v.stop})` : `range(${v.start}, ${v.stop}, ${v.step})`;
  if (v instanceof PyFunction) return `<function ${v.name}>`;
  if (v instanceof PyBuiltin) return `<built-in function ${v.name}>`;
  if (v instanceof PyType) return v.module === "builtins" ? `<class '${v.name}'>` : `<class '${v.module}.${v.name}'>`;
  if (v instanceof PyException) return `${v.type.name}(${v.args.map((x) => pyRepr(x, seen)).join(", ")})`;
  if (v instanceof PyModule) return `<module '${v.name}'>`;
  if (v instanceof PyObject) {
    const r = v.getter?.("__repr__");
    if (typeof r === "string") return r;
    return `<${v.type.module === "builtins" ? "" : `${v.type.module}.`}${v.type.name} object>`;
  }
  return "<iterator>";
}

export function pyStr(v: PyValue): string {
  if (typeof v === "string") return v;
  if (v instanceof PyException) return v.message;
  if (v instanceof PyObject) {
    const s = v.getter?.("__str__");
    if (typeof s === "string") return s;
  }
  return pyRepr(v);
}

export function truthy(v: PyValue): boolean {
  if (v === null || v === false) return false;
  if (v === true) return true;
  if (typeof v === "number") return v !== 0;
  if (typeof v === "string") return v.length > 0;
  if (v instanceof PyFloat) return v.v !== 0;
  if (v instanceof PyList || v instanceof PyTuple) return v.items.length > 0;
  if (v instanceof PyDict) return v.size > 0;
  if (v instanceof PySet) return v.map.size > 0;
  if (v instanceof PyRange) return v.length > 0;
  if (v instanceof PyObject) {
    const b = v.getter?.("__bool__");
    if (typeof b === "boolean") return b;
    const len = v.getter?.("__len__");
    if (typeof len === "number") return len > 0;
  }
  return true;
}

export class UnhashableError extends Error {}

export function hashKey(v: PyValue): string {
  if (v === null) return "N";
  if (typeof v === "boolean") return `n${v ? 1 : 0}`;
  if (typeof v === "number") return `n${v}`;
  if (v instanceof PyFloat) return `n${v.v}`;
  if (typeof v === "string") return `s${v}`;
  if (v instanceof PyTuple) return `t(${v.items.map(hashKey).join(",")})`;
  if (v instanceof PySet && v.frozen) return `f(${[...v.map.keys()].sort().join(",")})`;
  if (v instanceof PyList || v instanceof PyDict || v instanceof PySet) throw new UnhashableError(`unhashable type: '${typeName(v)}'`);
  if (v instanceof PyObject) {
    const h = v.getter?.("__hash__");
    if (typeof h === "string") return h;
  }
  return `o${objectId(v)}`;
}

const ids = new WeakMap<object, number>();
let nextId = 1;
export function objectId(v: object): number {
  let id = ids.get(v);
  if (!id) {
    id = nextId++;
    ids.set(v, id);
  }
  return id;
}

export function pyEquals(a: PyValue, b: PyValue): boolean {
  if (a === b) return true;
  if (isNumeric(a) && isNumeric(b)) return num(a) === num(b);
  if (typeof a === "string" || typeof b === "string") return false;
  if (a === null || b === null) return false;
  if ((a instanceof PyList && b instanceof PyList) || (a instanceof PyTuple && b instanceof PyTuple)) {
    return a.items.length === b.items.length && a.items.every((x, i) => pyEquals(x, b.items[i]));
  }
  if (a instanceof PyDict && b instanceof PyDict) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a.entries()) {
      const other = b.get(k);
      if (other === undefined || !pyEquals(v, other)) return false;
    }
    return true;
  }
  if (a instanceof PySet && b instanceof PySet) return a.map.size === b.map.size && [...a.map.keys()].every((k) => b.map.has(k));
  if (a instanceof PyRange && b instanceof PyRange) return a.start === b.start && a.stop === b.stop && a.step === b.step;
  if (a instanceof PyObject && b instanceof PyObject) {
    const eq = a.getter?.("__eqkey__");
    const eqb = b.getter?.("__eqkey__");
    return typeof eq === "string" && eq === eqb;
  }
  return false;
}

/** Returned by __op__ hooks that don't handle an operand type. */
export const NOT_IMPLEMENTED: PyValue = new PyObject(new PyType("NotImplementedType", null));

export function isSlice(v: PyValue): v is PyObject {
  return v instanceof PyObject && v.type.name === "slice";
}

/** Bind a native function's arguments: positional names in order, with defaults. */
export function argsOf(name: string, args: PyValue[], kwargs: Kwargs, names: string[], required = names.length): Record<string, PyValue | undefined> {
  if (args.length > names.length) throw new ArgError(`${name}() takes at most ${names.length} argument${names.length === 1 ? "" : "s"} (${args.length} given)`);
  const out: Record<string, PyValue | undefined> = {};
  names.forEach((n, i) => (out[n] = args[i]));
  for (const [k, v] of kwargs) {
    if (!names.includes(k)) throw new ArgError(`${name}() got an unexpected keyword argument '${k}'`);
    if (out[k] !== undefined) throw new ArgError(`${name}() got multiple values for argument '${k}'`);
    out[k] = v;
  }
  for (let i = 0; i < required; i++) if (out[names[i]] === undefined) throw new ArgError(`${name}() missing required argument: '${names[i]}'`);
  return out;
}

/** A TypeError raised while binding native arguments. */
export class ArgError extends Error {}
