// Built-in functions, types and exceptions for the lab's Python subset.

import type { Interp } from "./interp";
import { openFile } from "./files";
import { fixed } from "./format";
import {
  argsOf,
  isNumeric,
  num,
  objectId,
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
  pyRepr,
  PySet,
  PyTuple,
  PyType,
  truthy,
  typeName,
  type Kwargs,
  type NativeFn,
  type PyValue,
} from "./values";

const EXCEPTIONS: [string, string | null][] = [
  ["BaseException", null],
  ["SystemExit", "BaseException"],
  ["KeyboardInterrupt", "BaseException"],
  ["Exception", "BaseException"],
  ["ArithmeticError", "Exception"],
  ["ZeroDivisionError", "ArithmeticError"],
  ["OverflowError", "ArithmeticError"],
  ["AssertionError", "Exception"],
  ["AttributeError", "Exception"],
  ["EOFError", "Exception"],
  ["ImportError", "Exception"],
  ["ModuleNotFoundError", "ImportError"],
  ["LookupError", "Exception"],
  ["IndexError", "LookupError"],
  ["KeyError", "LookupError"],
  ["NameError", "Exception"],
  ["UnboundLocalError", "NameError"],
  ["OSError", "Exception"],
  ["FileNotFoundError", "OSError"],
  ["FileExistsError", "OSError"],
  ["PermissionError", "OSError"],
  ["IsADirectoryError", "OSError"],
  ["TimeoutError", "OSError"],
  ["ConnectionError", "OSError"],
  ["RuntimeError", "Exception"],
  ["NotImplementedError", "RuntimeError"],
  ["RecursionError", "RuntimeError"],
  ["StopIteration", "Exception"],
  ["SyntaxError", "Exception"],
  ["TypeError", "Exception"],
  ["ValueError", "Exception"],
  ["UnicodeError", "ValueError"],
];

export function makeBuiltins(interp: Interp): { builtins: Map<string, PyValue>; types: Record<string, PyType> } {
  const types: Record<string, PyType> = {};
  const b = new Map<string, PyValue>();
  const fn = (name: string, f: NativeFn) => {
    const v = new PyBuiltin(name, f);
    b.set(name, v);
    return v;
  };
  const type = (name: string, construct: NativeFn | null, base: PyType | null = null) => {
    const t = new PyType(name, construct, base);
    types[name] = t;
    b.set(name, t);
    return t;
  };

  // ------------------------------------------------------------ exceptions
  for (const [name, baseName] of EXCEPTIONS) {
    const t: PyType = new PyType(name, (args) => new PyException(t, args), baseName ? types[baseName] : null);
    types[name] = t;
    b.set(name, t);
  }
  b.set("IOError", types.OSError);
  b.set("EnvironmentError", types.OSError);

  // ----------------------------------------------------------------- types
  const intType = type("int", (args, kw) => {
    const a = argsOf("int", args, kw, ["x", "base"], 0);
    const x = a.x;
    if (x === undefined) return 0;
    if (typeof x === "string") {
      const base = a.base === undefined ? 10 : num(a.base);
      const text = x.trim().replace(/_/g, "");
      const valid = base === 10 ? /^[+-]?\d+$/ : base === 16 ? /^[+-]?(0[xX])?[0-9a-fA-F]+$/ : base === 2 ? /^[+-]?(0[bB])?[01]+$/ : base === 8 ? /^[+-]?(0[oO])?[0-7]+$/ : /^[+-]?[0-9a-zA-Z]+$/;
      if (!valid.test(text)) interp.raise("ValueError", `invalid literal for int() with base ${base}: ${pyRepr(x)}`);
      const n = parseInt(text.replace(/^([+-]?)0[xXbBoO]/, "$1"), base);
      if (Number.isNaN(n)) interp.raise("ValueError", `invalid literal for int() with base ${base}: ${pyRepr(x)}`);
      return n;
    }
    if (x instanceof PyFloat) {
      if (!Number.isFinite(x.v)) interp.raise(Number.isNaN(x.v) ? "ValueError" : "OverflowError", Number.isNaN(x.v) ? "cannot convert float NaN to integer" : "cannot convert float infinity to integer");
      return Math.trunc(x.v);
    }
    if (isNumeric(x)) return num(x);
    return interp.raise("TypeError", `int() argument must be a string, a bytes-like object or a real number, not '${typeName(x)}'`);
  });
  type("bool", (args) => (args.length ? truthy(args[0]) : false), intType);
  type("float", (args) => {
    const x = args[0];
    if (x === undefined) return new PyFloat(0);
    if (typeof x === "string") {
      const t = x.trim().toLowerCase().replace(/_/g, "");
      if (/^[+-]?(nan)$/.test(t)) return new PyFloat(NaN);
      if (/^[+-]?(inf|infinity)$/.test(t)) return new PyFloat(t.startsWith("-") ? -Infinity : Infinity);
      if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(t)) interp.raise("ValueError", `could not convert string to float: ${pyRepr(x)}`);
      return new PyFloat(Number(t));
    }
    if (isNumeric(x)) return new PyFloat(num(x));
    return interp.raise("TypeError", `float() argument must be a string or a real number, not '${typeName(x)}'`);
  });
  type("str", (args) => (args.length ? interp.str(args[0]) : ""));
  type("list", (args) => new PyList(args.length ? interp.toList(args[0]) : []));
  type("tuple", (args) => new PyTuple(args.length ? interp.toList(args[0]) : []));
  const dictType = type("dict", (args, kw) => {
    const d = new PyDict();
    if (args.length) fillDict(interp, d, args[0]);
    for (const [k, v] of kw) d.set(k, v);
    return d;
  });
  dictType.attrs.set(
    "fromkeys",
    new PyBuiltin("fromkeys", (args) => {
      const d = new PyDict();
      for (const k of interp.toList(args[0] ?? new PyList([]))) d.set(k, args[1] ?? null);
      return d;
    }),
  );
  type("set", (args) => new PySet(args.length ? interp.toList(args[0]) : []));
  type("frozenset", (args) => new PySet(args.length ? interp.toList(args[0]) : [], true));
  type("range", (args) => {
    if (args.length === 0) interp.raise("TypeError", "range expected at least 1 argument, got 0");
    for (const a of args) if (typeof a !== "number" && typeof a !== "boolean") interp.raise("TypeError", `'${typeName(a)}' object cannot be interpreted as an integer`);
    const [start, stop, step] = args.length === 1 ? [0, num(args[0]), 1] : [num(args[0]), num(args[1]), args.length > 2 ? num(args[2]) : 1];
    if (step === 0) interp.raise("ValueError", "range() arg 3 must not be zero");
    return new PyRange(start, stop, step);
  });
  type("slice", (args) => new PyObject(types.slice, null, { lower: args.length > 1 ? args[0] : null, upper: args.length > 1 ? args[1] : (args[0] ?? null), step: args[2] ?? null }));
  type("object", () => new PyObject(types.object));
  const typeType = type("type", (args) => typeOf(interp, args[0] ?? null));
  types.NoneType = new PyType("NoneType", null);
  types.function = new PyType("function", null);
  types.module = new PyType("module", null);
  void typeType;

  // ------------------------------------------------------------- functions
  fn("print", (args, kw) => {
    const sep = kw.get("sep");
    const end = kw.get("end");
    const file = kw.get("file");
    const text = args.map((a) => interp.str(a)).join(sep === undefined || sep === null ? " " : interp.str(sep)) + (end === undefined || end === null ? "\n" : interp.str(end));
    if (file instanceof PyObject) {
      const write = interp.getAttr(file, "write");
      interp.call(write, [text]);
    } else {
      interp.host.stdout(text);
    }
    return null;
  });
  fn("len", ([x]) => {
    if (typeof x === "string") return [...x].length;
    if (x instanceof PyList || x instanceof PyTuple) return x.items.length;
    if (x instanceof PyDict) return x.size;
    if (x instanceof PySet) return x.map.size;
    if (x instanceof PyRange) return x.length;
    if (x instanceof PyObject) {
      const n = x.getter?.("__len__");
      if (typeof n === "number") return n;
    }
    return interp.raise("TypeError", `object of type '${typeName(x ?? null)}' has no len()`);
  });
  fn("repr", ([x]) => pyRepr(x ?? null));
  fn("ascii", ([x]) => pyRepr(x ?? null));
  fn("abs", ([x]) => {
    if (x instanceof PyFloat) return new PyFloat(Math.abs(x.v));
    if (isNumeric(x)) return Math.abs(num(x));
    if (x instanceof PyObject) {
      const f = x.getter?.("__abs__");
      if (f instanceof PyBuiltin) return interp.call(f, []);
    }
    return interp.raise("TypeError", `bad operand type for abs(): '${typeName(x ?? null)}'`);
  });
  fn("round", (args, kw) => {
    const a = argsOf("round", args, kw, ["number", "ndigits"], 1);
    const x = a.number as PyValue;
    if (!isNumeric(x)) return interp.raise("TypeError", `type ${typeName(x)} doesn't define __round__ method`);
    const v = num(x);
    if (a.ndigits === undefined || a.ndigits === null) {
      const floor = Math.floor(v);
      const diff = v - floor;
      return diff > 0.5 ? floor + 1 : diff < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
    }
    const nd = num(a.ndigits);
    const r = nd >= 0 ? Number(fixed(v, Math.min(nd, 100))) : Math.round(v / 10 ** -nd) * 10 ** -nd;
    return typeof x === "number" ? Math.round(r) : new PyFloat(r);
  });
  const minmax = (name: "min" | "max") =>
    fn(name, (args, kw) => {
      const key = kw.get("key") ?? null;
      const dflt = kw.get("default");
      const items = args.length === 1 ? interp.toList(args[0]) : args;
      if (!items.length) {
        if (dflt !== undefined) return dflt;
        return interp.raise("ValueError", `${name}() iterable argument is empty`);
      }
      let best = items[0];
      let bestKey = key ? interp.call(key, [best]) : best;
      for (const item of items.slice(1)) {
        const k = key ? interp.call(key, [item]) : item;
        if (name === "min" ? interp.lessThan(k, bestKey) : interp.lessThan(bestKey, k)) {
          best = item;
          bestKey = k;
        }
      }
      return best;
    });
  minmax("min");
  minmax("max");
  fn("sum", (args, kw) => {
    const a = argsOf("sum", args, kw, ["iterable", "start"], 1);
    let total: PyValue = a.start ?? 0;
    if (typeof total === "string") interp.raise("TypeError", "sum() can't sum strings [use ''.join(seq) instead]");
    for (const v of interp.iter(a.iterable as PyValue)) total = interp.binary("+", total, v);
    return total;
  });
  fn("sorted", (args, kw) => {
    const a = argsOf("sorted", args, kw, ["iterable", "key", "reverse"], 1);
    return new PyList(sortValues(interp, interp.toList(a.iterable as PyValue), a.key ?? null, truthy(a.reverse ?? false)));
  });
  fn("reversed", ([x]) => {
    const items = x instanceof PyDict ? x.keys() : interp.toList(x ?? null);
    items.reverse();
    let i = 0;
    return new PyIterator(() => (i < items.length ? { done: false, value: items[i++] } : { done: true, value: null }));
  });
  fn("enumerate", (args, kw) => {
    const a = argsOf("enumerate", args, kw, ["iterable", "start"], 1);
    const it = interp.iterator(a.iterable as PyValue);
    let i = a.start === undefined ? 0 : num(a.start);
    return new PyIterator(() => {
      const r = it.nextFn();
      return r.done ? r : { done: false, value: new PyTuple([i++, r.value]) };
    });
  });
  fn("zip", (args) => {
    const its = args.map((a) => interp.iterator(a));
    return new PyIterator(() => {
      if (!its.length) return { done: true, value: null };
      const row: PyValue[] = [];
      for (const it of its) {
        const r = it.nextFn();
        if (r.done) return { done: true, value: null };
        row.push(r.value);
      }
      return { done: false, value: new PyTuple(row) };
    });
  });
  fn("map", ([f, ...iterables]) => {
    const its = iterables.map((a) => interp.iterator(a));
    return new PyIterator(() => {
      const row: PyValue[] = [];
      for (const it of its) {
        const r = it.nextFn();
        if (r.done) return { done: true, value: null };
        row.push(r.value);
      }
      return { done: false, value: interp.call(f, row) };
    });
  });
  fn("filter", ([f, iterable]) => {
    const it = interp.iterator(iterable);
    return new PyIterator(() => {
      for (;;) {
        const r = it.nextFn();
        if (r.done) return r;
        if (truthy(f === null ? r.value : interp.call(f, [r.value]))) return r;
      }
    });
  });
  fn("any", ([x]) => {
    for (const v of interp.iter(x)) if (truthy(v)) return true;
    return false;
  });
  fn("all", ([x]) => {
    for (const v of interp.iter(x)) if (!truthy(v)) return false;
    return true;
  });
  fn("isinstance", ([x, t]) => {
    const actual = typeOf(interp, x);
    const check = (spec: PyValue): boolean => {
      if (spec instanceof PyTuple) return spec.items.some(check);
      if (!(spec instanceof PyType)) return interp.raise("TypeError", "isinstance() arg 2 must be a type, a tuple of types, or a union");
      return actual.isSubclassOf(spec);
    };
    return check(t);
  });
  fn("issubclass", ([a, t]) => a instanceof PyType && t instanceof PyType && a.isSubclassOf(t));
  fn("hasattr", ([obj, name]) => {
    try {
      interp.getAttr(obj, interp.str(name));
      return true;
    } catch {
      return false;
    }
  });
  fn("getattr", ([obj, name, dflt]) => {
    if (dflt === undefined) return interp.getAttr(obj, interp.str(name));
    try {
      return interp.getAttr(obj, interp.str(name));
    } catch {
      return dflt;
    }
  });
  fn("setattr", ([obj, name, value]) => {
    interp.setAttr(obj, interp.str(name), value);
    return null;
  });
  fn("callable", ([x]) => x instanceof PyFunction || x instanceof PyBuiltin || x instanceof PyType);
  fn("chr", ([x]) => String.fromCodePoint(num(x)));
  fn("ord", ([x]) => {
    if (typeof x !== "string" || [...x].length !== 1) return interp.raise("TypeError", `ord() expected a character, but string of length ${typeof x === "string" ? [...x].length : 0} found`);
    return x.codePointAt(0) as number;
  });
  const radix = (name: string, base: number, prefix: string) => fn(name, ([x]) => (num(x) < 0 ? "-" : "") + prefix + Math.abs(num(x)).toString(base));
  radix("hex", 16, "0x");
  radix("oct", 8, "0o");
  radix("bin", 2, "0b");
  fn("divmod", ([a, c]) => new PyTuple([interp.binary("//", a, c), interp.binary("%", a, c)]));
  fn("pow", ([a, c, m]) => {
    if (m !== undefined && m !== null) {
      let result = 1;
      let base = num(a) % num(m);
      let e = num(c);
      while (e > 0) {
        if (e % 2 === 1) result = (result * base) % num(m);
        base = (base * base) % num(m);
        e = Math.floor(e / 2);
      }
      return result;
    }
    return interp.binary("**", a, c);
  });
  fn("id", ([x]) => (x !== null && typeof x === "object" ? objectId(x) : interp.hashKeyOf(x ?? null).length));
  fn("hash", ([x]) => {
    const key = interp.hashKeyOf(x ?? null);
    let h = 0;
    for (const ch of key) h = (h * 31 + (ch.codePointAt(0) as number)) | 0;
    return isNumeric(x ?? null) && Number.isInteger(num(x as PyValue)) ? num(x as PyValue) : h;
  });
  fn("iter", ([x]) => interp.iterator(x));
  fn("next", ([it, dflt]) => {
    if (!(it instanceof PyIterator)) return interp.raise("TypeError", `'${typeName(it ?? null)}' object is not an iterator`);
    const r = it.nextFn();
    if (!r.done) return r.value;
    if (dflt !== undefined) return dflt;
    throw interp.throwExc(new PyException(types.StopIteration, []));
  });
  fn("format", ([x, spec]) => interp.format(x, spec === undefined ? "" : interp.str(spec)));
  fn("input", () => interp.raise("EOFError", "input() isn't available: scripts run unattended. Pass values with sys.argv or read them from a file in C:\\Lab."));
  fn("open", (args, kw) => openFile(interp, args, kw));
  const exit = (args: PyValue[]) => {
    throw interp.throwExc(new PyException(types.SystemExit, args.length ? [args[0]] : []));
  };
  fn("exit", exit);
  fn("quit", exit);
  fn("dir", ([x]) => {
    if (x instanceof PyModule) return new PyList([...x.attrs.keys()].sort());
    if (x instanceof PyDict) return new PyList(["clear", "copy", "get", "items", "keys", "pop", "setdefault", "update", "values"]);
    if (x instanceof PyObject) return new PyList([...x.attrs.keys()].sort());
    if (x === undefined) return new PyList([...interp.globals.vars.keys()].sort());
    return new PyList([]);
  });
  fn("help", ([x]) => {
    const doc = x instanceof PyFunction ? x.doc : x instanceof PyModule ? (x.attrs.get("__doc__") ?? null) : x instanceof PyBuiltin ? (BUILTIN_DOCS.get(x) ?? null) : null;
    const name = x instanceof PyFunction || x instanceof PyBuiltin ? x.name : x instanceof PyModule ? x.name : typeName(x ?? null);
    interp.host.stdout(`Help on ${x instanceof PyModule ? "module" : "function"} ${name}:\n\n${typeof doc === "string" ? doc.trim() : "(no documentation)"}\n\n`);
    return null;
  });
  fn("vars", ([x]) => {
    if (x instanceof PyModule) return PyDict.from([...x.attrs.entries()]);
    if (x instanceof PyObject) return PyDict.from([...x.attrs.entries()]);
    return PyDict.from([...interp.globals.vars.entries()]);
  });
  fn("globals", () => PyDict.from([...interp.globals.vars.entries()]));
  b.set("NotImplemented", null);
  b.set("Ellipsis", null);
  return { builtins: b, types };
}

/** Python's type() of a value. */
export function typeOf(interp: Interp, x: PyValue): PyType {
  if (x instanceof PyException) return x.type;
  if (x instanceof PyObject) return x.type;
  if (x instanceof PyType) return interp.types.type;
  if (x instanceof PyDict && x.counter) return (interp.types.Counter as PyType | undefined) ?? interp.types.dict;
  if (x instanceof PyDict && x.defaultFactory !== null) return (interp.types.defaultdict as PyType | undefined) ?? interp.types.dict;
  const name = typeName(x);
  return interp.types[name] ?? new PyType(name, null);
}

export function fillDict(interp: Interp, d: PyDict, source: PyValue) {
  if (source instanceof PyDict) {
    for (const [k, v] of source.entries()) d.set(k, v);
    return;
  }
  let i = 0;
  for (const pair of interp.iter(source)) {
    const items = interp.toList(pair);
    if (items.length !== 2) interp.raise("ValueError", `dictionary update sequence element #${i} has length ${items.length}; 2 is required`);
    d.set(items[0], items[1]);
    i += 1;
  }
}

export function sortValues(interp: Interp, items: PyValue[], key: PyValue, reverse: boolean): PyValue[] {
  const keyed = items.map((v) => ({ v, k: key === null ? v : interp.call(key, [v]) }));
  keyed.sort((a, b) => {
    if (interp.lessThan(a.k, b.k)) return reverse ? 1 : -1;
    if (interp.lessThan(b.k, a.k)) return reverse ? -1 : 1;
    return 0;
  });
  return keyed.map((x) => x.v);
}

/** Documentation for native functions (help()). */
export const BUILTIN_DOCS = new WeakMap<PyBuiltin, string>();

export function documented(f: PyBuiltin, doc: string): PyBuiltin {
  BUILTIN_DOCS.set(f, doc);
  return f;
}

export function kw(kwargs: Kwargs, name: string, dflt: PyValue): PyValue {
  const v = kwargs.get(name);
  return v === undefined ? dflt : v;
}
