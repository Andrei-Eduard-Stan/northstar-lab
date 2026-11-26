// Methods of the built-in types: str, list, tuple, dict, set, int and float.

import { fillDict, sortValues } from "./builtins";
import { strFormat } from "./format";
import type { Interp } from "./interp";
import { argsOf, isNumeric, num, PyBuiltin, PyDict, PyException, PyFloat, PyList, PyObject, pyEquals, pyRepr, PySet, PyTuple, PyType, truthy, typeName, type Kwargs, type PyValue } from "./values";

type Method = (interp: Interp, self: never, args: PyValue[], kwargs: Kwargs) => PyValue;

const WS = /^[\s\u0085\u00a0]+|[\s\u0085\u00a0]+$/g;

function strip(s: string, chars: PyValue, side: "both" | "left" | "right"): string {
  if (chars === undefined || chars === null) {
    if (side === "both") return s.replace(WS, "");
    if (side === "left") return s.replace(/^[\s\u0085\u00a0]+/, "");
    return s.replace(/[\s\u0085\u00a0]+$/, "");
  }
  const set = new Set([...String(chars)]);
  let start = 0;
  let end = s.length;
  if (side !== "right") while (start < end && set.has(s[start])) start += 1;
  if (side !== "left") while (end > start && set.has(s[end - 1])) end -= 1;
  return s.slice(start, end);
}

function split(interp: Interp, s: string, sep: PyValue, maxsplit: number, fromRight: boolean): PyList {
  if (sep === undefined || sep === null) {
    const words = s.trim().split(/\s+/).filter(Boolean);
    if (maxsplit < 0 || words.length <= maxsplit + 1) return new PyList(words);
    if (!fromRight) {
      const out: string[] = [];
      let rest = s.replace(/^\s+/, "");
      for (let i = 0; i < maxsplit; i++) {
        const m = /\s+/.exec(rest);
        if (!m) break;
        out.push(rest.slice(0, m.index));
        rest = rest.slice(m.index + m[0].length);
      }
      if (rest) out.push(rest);
      return new PyList(out);
    }
    const head = words.slice(0, words.length - maxsplit).join(" ");
    return new PyList([head, ...words.slice(words.length - maxsplit)]);
  }
  const d = interp.str(sep);
  if (d === "") interp.raise("ValueError", "empty separator");
  const parts = s.split(d);
  if (maxsplit < 0 || parts.length <= maxsplit + 1) return new PyList(parts);
  if (fromRight) return new PyList([parts.slice(0, parts.length - maxsplit).join(d), ...parts.slice(parts.length - maxsplit)]);
  return new PyList([...parts.slice(0, maxsplit), parts.slice(maxsplit).join(d)]);
}

function affix(interp: Interp, s: string, arg: PyValue, start: PyValue, end: PyValue, fn: (s: string, p: string) => boolean): boolean {
  const sub = s.slice(start === undefined || start === null ? 0 : num(start), end === undefined || end === null ? undefined : num(end));
  if (arg instanceof PyTuple) return arg.items.some((p) => fn(sub, interp.str(p)));
  if (typeof arg !== "string") interp.raise("TypeError", `startswith first arg must be str or a tuple of str, not ${typeName(arg)}`);
  return fn(sub, arg as string);
}

const isTitle = (s: string) => /[A-Za-z]/.test(s) && s.split(/[^A-Za-z]+/).filter(Boolean).every((w) => w[0] === w[0].toUpperCase() && w.slice(1) === w.slice(1).toLowerCase());

const STR: Record<string, Method> = {
  upper: (_i, s: string) => s.toUpperCase(),
  lower: (_i, s: string) => s.toLowerCase(),
  casefold: (_i, s: string) => s.toLowerCase(),
  title: (_i, s: string) => s.toLowerCase().replace(/(^|[^A-Za-z])([a-z])/g, (_m, a: string, c: string) => a + c.toUpperCase()),
  capitalize: (_i, s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase(),
  swapcase: (_i, s: string) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(""),
  strip: (_i, s: string, [c]) => strip(s, c, "both"),
  lstrip: (_i, s: string, [c]) => strip(s, c, "left"),
  rstrip: (_i, s: string, [c]) => strip(s, c, "right"),
  split: (i, s: string, args, kw) => {
    const a = argsOf("split", args, kw, ["sep", "maxsplit"], 0);
    return split(i, s, a.sep ?? null, a.maxsplit === undefined ? -1 : num(a.maxsplit), false);
  },
  rsplit: (i, s: string, args, kw) => {
    const a = argsOf("rsplit", args, kw, ["sep", "maxsplit"], 0);
    return split(i, s, a.sep ?? null, a.maxsplit === undefined ? -1 : num(a.maxsplit), true);
  },
  splitlines: (_i, s: string, [keep]) => {
    const parts = s.split(/(\r\n|\r|\n)/);
    const out: string[] = [];
    for (let j = 0; j < parts.length; j += 2) {
      if (j === parts.length - 1 && parts[j] === "") break;
      out.push(truthy(keep ?? false) ? parts[j] + (parts[j + 1] ?? "") : parts[j]);
    }
    return new PyList(out);
  },
  join: (i, s: string, [items]) => {
    const list = i.toList(items);
    list.forEach((v, idx) => {
      if (typeof v !== "string") i.raise("TypeError", `sequence item ${idx}: expected str instance, ${typeName(v)} found`);
    });
    return list.join(s);
  },
  startswith: (i, s: string, [p, start, end]) => affix(i, s, p, start, end, (x, y) => x.startsWith(y)),
  endswith: (i, s: string, [p, start, end]) => affix(i, s, p, start, end, (x, y) => x.endsWith(y)),
  replace: (i, s: string, [old, rep, count]) => {
    const o = i.str(old);
    const r = i.str(rep);
    const n = count === undefined || count === null ? -1 : num(count);
    if (n < 0) return s.split(o).join(r);
    let out = s;
    let from = 0;
    for (let k = 0; k < n; k++) {
      const at = out.indexOf(o, from);
      if (at < 0) break;
      out = out.slice(0, at) + r + out.slice(at + o.length);
      from = at + r.length;
    }
    return out;
  },
  find: (i, s: string, [sub, start, end]) => {
    const at = s.slice(0, end === undefined || end === null ? undefined : num(end)).indexOf(i.str(sub), start === undefined || start === null ? 0 : num(start));
    return at;
  },
  rfind: (i, s: string, [sub]) => s.lastIndexOf(i.str(sub)),
  index: (i, s: string, [sub, start]) => {
    const at = s.indexOf(i.str(sub), start === undefined || start === null ? 0 : num(start));
    if (at < 0) i.raise("ValueError", "substring not found");
    return at;
  },
  rindex: (i, s: string, [sub]) => {
    const at = s.lastIndexOf(i.str(sub));
    if (at < 0) i.raise("ValueError", "substring not found");
    return at;
  },
  count: (i, s: string, [sub]) => {
    const t = i.str(sub);
    if (!t) return [...s].length + 1;
    return s.split(t).length - 1;
  },
  format: (i, s: string, args, kw) =>
    strFormat(s, args, kw, { attr: (v, n) => i.getAttr(v, n), item: (v, k) => i.getItem(v, k) }, (obj, spec) => {
      const f = obj.getter?.("__format__");
      return f instanceof PyBuiltin ? i.str(i.call(f, [spec])) : null;
    }),
  format_map: (i, s: string, [mapping]) => strFormat(s, [], new Map(mapping instanceof PyDict ? mapping.entries().map(([k, v]) => [i.str(k), v] as [string, PyValue]) : []), { attr: (v, n) => i.getAttr(v, n), item: (v, k) => i.getItem(v, k) }),
  isdigit: (_i, s: string) => /^\d+$/.test(s),
  isnumeric: (_i, s: string) => /^\d+$/.test(s),
  isdecimal: (_i, s: string) => /^\d+$/.test(s),
  isalpha: (_i, s: string) => /^\p{L}+$/u.test(s),
  isalnum: (_i, s: string) => /^[\p{L}\d]+$/u.test(s),
  isspace: (_i, s: string) => /^\s+$/.test(s),
  islower: (_i, s: string) => /[a-z]/.test(s) && s === s.toLowerCase(),
  isupper: (_i, s: string) => /[A-Z]/.test(s) && s === s.toUpperCase(),
  istitle: (_i, s: string) => isTitle(s),
  isidentifier: (_i, s: string) => /^[A-Za-z_]\w*$/.test(s),
  zfill: (_i, s: string, [w]) => {
    const width = num(w);
    const sign = /^[+-]/.test(s) ? s[0] : "";
    return sign + s.slice(sign.length).padStart(width - sign.length, "0");
  },
  ljust: (i, s: string, [w, f]) => s.padEnd(num(w), f === undefined ? " " : i.str(f)),
  rjust: (i, s: string, [w, f]) => s.padStart(num(w), f === undefined ? " " : i.str(f)),
  center: (i, s: string, [w, f]) => {
    const width = num(w);
    const fill = f === undefined ? " " : i.str(f);
    if (s.length >= width) return s;
    const total = width - s.length;
    const left = Math.floor(total / 2) + (total % 2 && width % 2 ? 1 : 0);
    return fill.repeat(left) + s + fill.repeat(total - left);
  },
  partition: (i, s: string, [sep]) => {
    const d = i.str(sep);
    const at = s.indexOf(d);
    return at < 0 ? new PyTuple([s, "", ""]) : new PyTuple([s.slice(0, at), d, s.slice(at + d.length)]);
  },
  rpartition: (i, s: string, [sep]) => {
    const d = i.str(sep);
    const at = s.lastIndexOf(d);
    return at < 0 ? new PyTuple(["", "", s]) : new PyTuple([s.slice(0, at), d, s.slice(at + d.length)]);
  },
  removeprefix: (i, s: string, [p]) => (s.startsWith(i.str(p)) ? s.slice(i.str(p).length) : s),
  removesuffix: (i, s: string, [p]) => (i.str(p) && s.endsWith(i.str(p)) ? s.slice(0, s.length - i.str(p).length) : s),
  encode: (_i, s: string) => s,
  expandtabs: (_i, s: string, [n]) => s.replace(/\t/g, " ".repeat(n === undefined ? 8 : num(n))),
};

function listIndex(i: Interp, items: PyValue[], x: PyValue, kind: string): number {
  const at = items.findIndex((v) => pyEquals(v, x));
  if (at < 0) i.raise("ValueError", kind === "list" ? `${pyRepr(x)} is not in list` : "tuple.index(x): x not in tuple");
  return at;
}

const LIST: Record<string, Method> = {
  append: (_i, l: PyList, [x]) => {
    l.items.push(x);
    return null;
  },
  extend: (i, l: PyList, [x]) => {
    l.items.push(...i.toList(x));
    return null;
  },
  insert: (_i, l: PyList, [at, x]) => {
    let n = num(at);
    if (n < 0) n = Math.max(0, l.items.length + n);
    l.items.splice(Math.min(n, l.items.length), 0, x);
    return null;
  },
  pop: (i, l: PyList, [at]) => {
    if (!l.items.length) i.raise("IndexError", "pop from empty list");
    let n = at === undefined ? l.items.length - 1 : num(at);
    if (n < 0) n += l.items.length;
    if (n < 0 || n >= l.items.length) i.raise("IndexError", "pop index out of range");
    return l.items.splice(n, 1)[0];
  },
  remove: (i, l: PyList, [x]) => {
    const at = l.items.findIndex((v) => pyEquals(v, x));
    if (at < 0) i.raise("ValueError", "list.remove(x): x not in list");
    l.items.splice(at, 1);
    return null;
  },
  index: (i, l: PyList, [x]) => listIndex(i, l.items, x, "list"),
  count: (_i, l: PyList, [x]) => l.items.filter((v) => pyEquals(v, x)).length,
  sort: (i, l: PyList, args, kw) => {
    if (args.length) i.raise("TypeError", "sort() takes no positional arguments");
    const a = argsOf("sort", [], kw, ["key", "reverse"], 0);
    l.items = sortValues(i, l.items, a.key ?? null, truthy(a.reverse ?? false));
    return null;
  },
  reverse: (_i, l: PyList) => {
    l.items.reverse();
    return null;
  },
  copy: (_i, l: PyList) => new PyList([...l.items]),
  clear: (_i, l: PyList) => {
    l.items = [];
    return null;
  },
};

const TUPLE: Record<string, Method> = {
  index: (i, t: PyTuple, [x]) => listIndex(i, t.items, x, "tuple"),
  count: (_i, t: PyTuple, [x]) => t.items.filter((v) => pyEquals(v, x)).length,
};

const viewType = (name: string) => new PyType(name, null);
const VIEW_TYPES = { keys: viewType("dict_keys"), values: viewType("dict_values"), items: viewType("dict_items") };

function dictView(i: Interp, d: PyDict, kind: "keys" | "values" | "items"): PyObject {
  const list = () => (kind === "keys" ? d.keys() : kind === "values" ? d.values() : d.entries().map(([k, v]) => new PyTuple([k, v])));
  const obj = new PyObject(VIEW_TYPES[kind]);
  obj.getter = (name) => {
    if (name === "__iter__") return new PyBuiltin("__iter__", () => new PyList(list()));
    if (name === "__len__") return d.size;
    if (name === "__contains__") return new PyBuiltin("__contains__", ([x]) => (kind === "keys" ? d.has(x) : list().some((v) => pyEquals(v, x))));
    if (name === "__repr__") return `${VIEW_TYPES[kind].name}(${pyRepr(new PyList(list()))})`;
    if (name === "__eqkey__") return pyRepr(new PyList(list()));
    return undefined;
  };
  void i;
  return obj;
}

const DICT: Record<string, Method> = {
  get: (_i, d: PyDict, [k, dflt]) => d.get(k) ?? (dflt === undefined ? null : dflt),
  keys: (i, d: PyDict) => dictView(i, d, "keys"),
  values: (i, d: PyDict) => dictView(i, d, "values"),
  items: (i, d: PyDict) => dictView(i, d, "items"),
  pop: (i, d: PyDict, [k, dflt]) => {
    const v = d.get(k);
    if (v === undefined) {
      if (dflt !== undefined) return dflt;
      throw i.throwExc(new PyException(i.types.KeyError, [k]));
    }
    d.delete(k);
    return v;
  },
  popitem: (i, d: PyDict) => {
    const entries = d.entries();
    if (!entries.length) i.raise("KeyError", "popitem(): dictionary is empty");
    const [k, v] = entries[entries.length - 1];
    d.delete(k);
    return new PyTuple([k, v]);
  },
  setdefault: (_i, d: PyDict, [k, dflt]) => {
    const v = d.get(k);
    if (v !== undefined) return v;
    d.set(k, dflt === undefined ? null : dflt);
    return dflt === undefined ? null : dflt;
  },
  update: (i, d: PyDict, [other], kw) => {
    if (d.counter && other !== undefined && !(other instanceof PyDict)) {
      for (const k of i.iter(other)) d.set(k, num(d.get(k) ?? 0) + 1);
    } else if (d.counter && other instanceof PyDict) {
      for (const [k, v] of other.entries()) d.set(k, num(d.get(k) ?? 0) + num(v));
    } else if (other !== undefined) fillDict(i, d, other);
    for (const [k, v] of kw) d.set(k, v);
    return null;
  },
  copy: (_i, d: PyDict) => {
    const c = PyDict.from(d.entries());
    c.counter = d.counter;
    c.defaultFactory = d.defaultFactory;
    return c;
  },
  clear: (_i, d: PyDict) => {
    d.map.clear();
    return null;
  },
  most_common: (i, d: PyDict, [n]) => {
    if (!d.counter) i.raise("AttributeError", "'dict' object has no attribute 'most_common'");
    const sorted = d.entries().sort((a, b) => num(b[1]) - num(a[1]));
    return new PyList((n === undefined || n === null ? sorted : sorted.slice(0, num(n))).map(([k, v]) => new PyTuple([k, v])));
  },
  total: (_i, d: PyDict) => d.values().reduce((s: number, v) => s + num(v), 0),
  subtract: (i, d: PyDict, [other]) => {
    if (other instanceof PyDict) for (const [k, v] of other.entries()) d.set(k, num(d.get(k) ?? 0) - num(v));
    else for (const k of i.iter(other)) d.set(k, num(d.get(k) ?? 0) - 1);
    return null;
  },
};

const SET: Record<string, Method> = {
  add: (i, s: PySet, [x]) => {
    if (s.frozen) i.raise("AttributeError", "'frozenset' object has no attribute 'add'");
    i.hashKeyOf(x);
    s.add(x);
    return null;
  },
  remove: (i, s: PySet, [x]) => {
    if (!s.delete(x)) throw i.throwExc(new PyException(i.types.KeyError, [x]));
    return null;
  },
  discard: (_i, s: PySet, [x]) => {
    s.delete(x);
    return null;
  },
  pop: (i, s: PySet) => {
    const first = s.items()[0];
    if (first === undefined) i.raise("KeyError", "pop from an empty set");
    s.delete(first);
    return first;
  },
  clear: (_i, s: PySet) => {
    s.map.clear();
    return null;
  },
  copy: (_i, s: PySet) => new PySet(s.items(), s.frozen),
  union: (i, s: PySet, others) => new PySet([...s.items(), ...others.flatMap((o) => i.toList(o))]),
  update: (i, s: PySet, others) => {
    for (const o of others) for (const v of i.iter(o)) s.add(v);
    return null;
  },
  intersection: (i, s: PySet, others) => new PySet(s.items().filter((v) => others.every((o) => i.contains(o, v)))),
  difference: (i, s: PySet, others) => new PySet(s.items().filter((v) => !others.some((o) => i.contains(o, v)))),
  symmetric_difference: (i, s: PySet, [o]) => {
    const other = new PySet(i.toList(o));
    return new PySet([...s.items().filter((v) => !other.has(v)), ...other.items().filter((v) => !s.has(v))]);
  },
  issubset: (i, s: PySet, [o]) => s.items().every((v) => i.contains(o, v)),
  issuperset: (i, s: PySet, [o]) => i.toList(o).every((v) => s.has(v)),
  isdisjoint: (i, s: PySet, [o]) => !i.toList(o).some((v) => s.has(v)),
};

const INT: Record<string, Method> = {
  bit_length: (_i, n: number) => (n === 0 ? 0 : Math.floor(Math.log2(Math.abs(n))) + 1),
  is_integer: () => true,
  __format__: (i, n: number, [spec]) => i.format(n, i.str(spec ?? "")),
};

const FLOAT: Record<string, Method> = {
  is_integer: (_i, f: PyFloat) => Number.isInteger(f.v),
  __format__: (i, f: PyFloat, [spec]) => i.format(f, i.str(spec ?? "")),
};

/** A bound method of a built-in value, or null. */
export function getMethod(interp: Interp, obj: PyValue, name: string): PyBuiltin | null {
  let table: Record<string, Method> | null = null;
  if (typeof obj === "string") table = STR;
  else if (obj instanceof PyList) table = LIST;
  else if (obj instanceof PyTuple) table = TUPLE;
  else if (obj instanceof PyDict) table = DICT;
  else if (obj instanceof PySet) table = SET;
  else if (typeof obj === "number" || typeof obj === "boolean") table = INT;
  else if (obj instanceof PyFloat) table = FLOAT;
  if (!table || !Object.prototype.hasOwnProperty.call(table, name)) return null;
  const m = table[name];
  return new PyBuiltin(name, (args, kwargs) => m(interp, obj as never, args, kwargs));
}

/** For dir()-style listings. */
export function methodNames(obj: PyValue): string[] {
  if (typeof obj === "string") return Object.keys(STR);
  if (obj instanceof PyList) return Object.keys(LIST);
  if (obj instanceof PyDict) return Object.keys(DICT);
  if (obj instanceof PySet) return Object.keys(SET);
  if (isNumeric(obj)) return Object.keys(obj instanceof PyFloat ? FLOAT : INT);
  return [];
}

