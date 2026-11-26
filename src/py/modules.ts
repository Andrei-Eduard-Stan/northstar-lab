// The standard-library modules the lab's Python provides. Modules that need a
// network, processes or the real file system aren't here: importing them
// raises ModuleNotFoundError with a hint (see Interp.importModule).

import { labPath, openFile } from "./files";
import type { Interp } from "./interp";
import { csvModule, datetimeModule, jsonModule, reModule, strftime } from "./stdlib-data";
import {
  argsOf,
  isNumeric,
  num,
  PyBuiltin,
  PyDict,
  PyException,
  PyFloat,
  PyIterator,
  PyList,
  PyModule,
  PyObject,
  pyRepr,
  PyTuple,
  PyType,
  type Kwargs,
  type PyValue,
} from "./values";

const mod = (name: string, entries: [string, PyValue][], doc?: string) => new PyModule(name, new Map<string, PyValue>([...entries, ["__name__", name], ...(doc ? ([["__doc__", doc]] as [string, PyValue][]) : [])]));
const f = (name: string, fn: (args: PyValue[], kw: Kwargs) => PyValue): [string, PyValue] => [name, new PyBuiltin(name, fn)];
const float = (x: number) => new PyFloat(x);

function mathModule(interp: Interp): PyModule {
  const need = (x: PyValue | undefined, name: string): number => {
    if (x === undefined || !isNumeric(x)) return interp.raise("TypeError", `must be real number, not ${x === undefined ? "nothing" : typeof x === "string" ? "str" : "object"} (${name})`);
    return num(x);
  };
  const domain = (ok: boolean) => {
    if (!ok) interp.raise("ValueError", "math domain error");
  };
  return mod("math", [
    ["pi", float(Math.PI)],
    ["e", float(Math.E)],
    ["tau", float(Math.PI * 2)],
    ["inf", float(Infinity)],
    ["nan", float(NaN)],
    f("sqrt", ([x]) => {
      const v = need(x, "sqrt");
      domain(v >= 0);
      return float(Math.sqrt(v));
    }),
    f("floor", ([x]) => Math.floor(need(x, "floor"))),
    f("ceil", ([x]) => Math.ceil(need(x, "ceil"))),
    f("trunc", ([x]) => Math.trunc(need(x, "trunc"))),
    f("fabs", ([x]) => float(Math.abs(need(x, "fabs")))),
    f("exp", ([x]) => float(Math.exp(need(x, "exp")))),
    f("log", ([x, base]) => {
      const v = need(x, "log");
      domain(v > 0);
      return float(base === undefined ? Math.log(v) : Math.log(v) / Math.log(need(base, "log")));
    }),
    f("log10", ([x]) => {
      const v = need(x, "log10");
      domain(v > 0);
      return float(Math.log10(v));
    }),
    f("log2", ([x]) => {
      const v = need(x, "log2");
      domain(v > 0);
      return float(Math.log2(v));
    }),
    f("pow", ([x, y]) => float(need(x, "pow") ** need(y, "pow"))),
    f("isclose", (args, kw) => {
      const a = argsOf("isclose", args, kw, ["a", "b", "rel_tol", "abs_tol"], 2);
      const x = num(a.a as PyValue);
      const y = num(a.b as PyValue);
      const rel = a.rel_tol === undefined ? 1e-9 : num(a.rel_tol);
      const abs = a.abs_tol === undefined ? 0 : num(a.abs_tol);
      return Math.abs(x - y) <= Math.max(rel * Math.max(Math.abs(x), Math.abs(y)), abs);
    }),
    f("isnan", ([x]) => Number.isNaN(need(x, "isnan"))),
    f("isinf", ([x]) => !Number.isFinite(need(x, "isinf")) && !Number.isNaN(need(x, "isinf"))),
    f("fsum", ([it]) => float(interp.toList(it).reduce((s: number, v) => s + num(v), 0))),
    f("prod", ([it]) => interp.toList(it).reduce((p: PyValue, v) => interp.binary("*", p, v), 1 as PyValue)),
    f("gcd", (args) => args.map(num).reduce((a, b) => {
      let x = Math.abs(a);
      let y = Math.abs(b);
      while (y) [x, y] = [y, x % y];
      return x;
    }, 0)),
    f("factorial", ([x]) => {
      const n = need(x, "factorial");
      if (n < 0 || !Number.isInteger(n)) interp.raise("ValueError", "factorial() not defined for negative values");
      let r = 1;
      for (let i = 2; i <= n; i++) r *= i;
      return r;
    }),
    f("hypot", (args) => float(Math.hypot(...args.map(num)))),
    f("degrees", ([x]) => float((need(x, "degrees") * 180) / Math.PI)),
    f("radians", ([x]) => float((need(x, "radians") * Math.PI) / 180)),
    f("sin", ([x]) => float(Math.sin(need(x, "sin")))),
    f("cos", ([x]) => float(Math.cos(need(x, "cos")))),
  ]);
}

function osPathModule(interp: Interp): PyModule {
  const join = (parts: PyValue[]) => {
    let out = "";
    for (const p of parts.map((x) => interp.str(x))) {
      if (/^[a-z]:\\/i.test(p) || p.startsWith("\\")) out = p;
      else if (!out || out.endsWith("\\") || out.endsWith("/")) out += p;
      else out += `\\${p}`;
    }
    return out;
  };
  const exists = (p: PyValue) => {
    const path = interp.str(p);
    if (/^(c:\\lab\\?|\.\\?|)$/i.test(path.trim())) return true;
    const name = labPath(path);
    return name !== null && interp.host.readFile(name) !== null;
  };
  return mod("os.path", [
    f("join", (args) => join(args)),
    f("exists", ([p]) => exists(p)),
    f("isfile", ([p]) => exists(p) && !/^(c:\\lab\\?|\.\\?|)$/i.test(interp.str(p).trim())),
    f("isdir", ([p]) => /^(c:\\lab\\?|\.\\?|\.|)$/i.test(interp.str(p).trim())),
    f("basename", ([p]) => interp.str(p).split(/[\\/]/).pop() ?? ""),
    f("dirname", ([p]) => {
      const parts = interp.str(p).split(/[\\/]/);
      parts.pop();
      return parts.join("\\");
    }),
    f("splitext", ([p]) => {
      const s = interp.str(p);
      const m = /^(.*?)(\.[^.\\/]*)?$/.exec(s) as RegExpExecArray;
      return new PyTuple([m[1], m[2] ?? ""]);
    }),
    f("abspath", ([p]) => {
      const name = labPath(interp.str(p));
      return name ? `C:\\Lab\\${name}` : interp.str(p);
    }),
    f("getsize", ([p]) => {
      const name = labPath(interp.str(p));
      const text = name ? interp.host.readFile(name) : null;
      if (text === null) interp.raise("FileNotFoundError", `[WinError 2] The system cannot find the file specified: '${interp.str(p)}'`);
      return new TextEncoder().encode(text as string).length;
    }),
    ["sep", "\\"],
  ]);
}

function osModule(interp: Interp, path: PyModule): PyModule {
  const environ = PyDict.from(Object.entries(interp.host.env));
  return mod("os", [
    ["path", path],
    ["environ", environ],
    ["sep", "\\"],
    ["linesep", "\r\n"],
    ["name", "nt"],
    f("getcwd", () => "C:\\Lab"),
    f("getenv", ([k, dflt]) => environ.get(interp.str(k)) ?? (dflt === undefined ? null : dflt)),
    f("listdir", ([p]) => {
      if (p !== undefined && p !== null && !/^(c:\\lab\\?|\.\\?|\.|)$/i.test(interp.str(p).trim())) interp.raise("PermissionError", `[WinError 5] Access is denied: '${interp.str(p)}'`);
      return new PyList(interp.host.listFiles());
    }),
    f("remove", ([p]) => {
      const name = labPath(interp.str(p));
      if (!name) interp.raise("PermissionError", `[WinError 5] Access is denied: '${interp.str(p)}'`);
      if (!interp.host.removeFile(name as string)) interp.raise("FileNotFoundError", `[WinError 2] The system cannot find the file specified: '${interp.str(p)}'`);
      return null;
    }),
    f("unlink", ([p]) => {
      const name = labPath(interp.str(p));
      if (!name || !interp.host.removeFile(name)) interp.raise("FileNotFoundError", `[WinError 2] The system cannot find the file specified: '${interp.str(p)}'`);
      return null;
    }),
    f("mkdir", ([p]) => interp.raise("PermissionError", `[WinError 5] Access is denied: '${interp.str(p)}' (C:\\Lab has no subfolders in the lab)`)),
    f("makedirs", ([p]) => interp.raise("PermissionError", `[WinError 5] Access is denied: '${interp.str(p)}' (C:\\Lab has no subfolders in the lab)`)),
    f("system", () => interp.raise("PermissionError", "os.system isn't available: the lab's Python can't start processes.")),
  ]);
}

function sysModule(interp: Interp): PyModule {
  const stream = (name: string, write: (s: string) => void) => {
    const obj = new PyObject(new PyType("TextIOWrapper", null, null, new Map(), "_io"));
    obj.getter = (n) => (n === "write" ? new PyBuiltin("write", ([s]) => (write(interp.str(s)), interp.str(s).length)) : n === "flush" ? new PyBuiltin("flush", () => null) : n === "name" ? name : undefined);
    return obj;
  };
  return mod("sys", [
    ["argv", new PyList([...interp.host.argv])],
    ["version", "3.12.0 (Northstar lab subset) [TypeScript interpreter]"],
    ["version_info", new PyTuple([3, 12, 0, "final", 0])],
    ["platform", "win32"],
    ["maxsize", Number.MAX_SAFE_INTEGER],
    ["path", new PyList(["C:\\Lab"])],
    ["stdout", stream("<stdout>", (s) => interp.host.stdout(s))],
    ["stderr", stream("<stderr>", (s) => interp.host.stderr(s))],
    f("exit", ([code]) => {
      throw interp.throwExc(new PyException(interp.types.SystemExit, code === undefined ? [] : [code]));
    }),
    f("getrecursionlimit", () => 120),
  ]);
}

function timeModule(interp: Interp): PyModule {
  return mod("time", [
    f("time", () => float(interp.host.now() / 1000)),
    f("sleep", ([s]) => {
      if (num(s ?? 0) > 5) interp.host.stderr(`(time.sleep(${num(s ?? 0)}) returns at once: lab scripts don't wait)\n`);
      return null;
    }),
    f("perf_counter", () => float(performance.now() / 1000)),
    f("monotonic", () => float(performance.now() / 1000)),
    f("strftime", ([fmt]) => strftime(interp.host.now(), interp.str(fmt), false)),
  ]);
}

function randomModule(interp: Interp): PyModule {
  let state = (Date.now() ^ 0x9e3779b9) >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (a: number, b: number) => a + Math.floor(next() * (b - a + 1));
  return mod("random", [
    f("seed", ([s]) => {
      const text = s === undefined || s === null ? String(Date.now()) : pyRepr(s);
      let h = 2166136261;
      for (const c of text) h = Math.imul(h ^ (c.codePointAt(0) as number), 16777619);
      state = h >>> 0;
      return null;
    }),
    f("random", () => float(next())),
    f("uniform", ([a, b]) => float(num(a) + next() * (num(b) - num(a)))),
    f("randint", ([a, b]) => int(num(a), num(b))),
    f("randrange", ([a, b]) => (b === undefined ? int(0, num(a) - 1) : int(num(a), num(b) - 1))),
    f("choice", ([seq]) => {
      const items = interp.toList(seq);
      if (!items.length) interp.raise("IndexError", "Cannot choose from an empty sequence");
      return items[int(0, items.length - 1)];
    }),
    f("shuffle", ([l]) => {
      if (!(l instanceof PyList)) return interp.raise("TypeError", "shuffle needs a list");
      for (let i = l.items.length - 1; i > 0; i--) {
        const j = int(0, i);
        [l.items[i], l.items[j]] = [l.items[j], l.items[i]];
      }
      return null;
    }),
    f("sample", ([seq, k]) => {
      const items = interp.toList(seq);
      const n = num(k);
      if (n > items.length) interp.raise("ValueError", "Sample larger than population or is negative");
      const out: PyValue[] = [];
      for (let i = 0; i < n; i++) out.push(items.splice(int(0, items.length - 1), 1)[0]);
      return new PyList(out);
    }),
  ]);
}

function secretsModule(interp: Interp): PyModule {
  const bytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
  return mod("secrets", [
    f("token_hex", ([n]) => [...bytes(n === undefined || n === null ? 32 : num(n))].map((b) => b.toString(16).padStart(2, "0")).join("")),
    f("token_urlsafe", ([n]) => btoa(String.fromCharCode(...bytes(n === undefined || n === null ? 32 : num(n)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")),
    f("randbelow", ([n]) => (bytes(4).reduce((a, b) => a * 256 + b, 0) % num(n))),
    f("choice", ([seq]) => {
      const items = interp.toList(seq);
      if (!items.length) interp.raise("IndexError", "Cannot choose from an empty sequence");
      return items[bytes(4).reduce((a, b) => a * 256 + b, 0) % items.length];
    }),
  ]);
}

function stringModule(): PyModule {
  const lower = "abcdefghijklmnopqrstuvwxyz";
  return mod("string", [
    ["ascii_lowercase", lower],
    ["ascii_uppercase", lower.toUpperCase()],
    ["ascii_letters", lower + lower.toUpperCase()],
    ["digits", "0123456789"],
    ["hexdigits", "0123456789abcdefABCDEF"],
    ["punctuation", "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~"],
    ["whitespace", " \t\n\r\x0b\x0c"],
  ]);
}

function listIterator(items: PyValue[]): PyIterator {
  let i = 0;
  return new PyIterator(() => (i < items.length ? { done: false, value: items[i++] } : { done: true, value: null }));
}

function itertoolsModule(interp: Interp): PyModule {
  const chain = new PyBuiltin("chain", (args) => listIterator(args.flatMap((a) => interp.toList(a))));
  return mod("itertools", [
    ["chain", chain],
    f("islice", (args) => {
      const items = interp.toList(args[0]);
      const [start, stop, step] = args.length === 2 ? [0, args[1], 1] : [num(args[1] ?? 0), args[2], args[3] === undefined || args[3] === null ? 1 : num(args[3])];
      const end = stop === null || stop === undefined ? items.length : num(stop);
      const out: PyValue[] = [];
      for (let i = num(start as PyValue); i < Math.min(end, items.length); i += step) out.push(items[i]);
      return listIterator(out);
    }),
    f("groupby", (args, kw) => {
      const a = argsOf("groupby", args, kw, ["iterable", "key"], 1);
      const key = a.key ?? null;
      const groups: PyValue[] = [];
      let currentKey: PyValue | undefined;
      let current: PyValue[] = [];
      for (const v of interp.iter(a.iterable as PyValue)) {
        const k = key === null ? v : interp.call(key, [v]);
        if (currentKey !== undefined && interp.compare("==", k, currentKey)) current.push(v);
        else {
          if (currentKey !== undefined) groups.push(new PyTuple([currentKey, listIterator(current)]));
          currentKey = k;
          current = [v];
        }
      }
      if (currentKey !== undefined) groups.push(new PyTuple([currentKey, listIterator(current)]));
      return listIterator(groups);
    }),
    f("count", ([start, step]) => {
      let n = start === undefined ? 0 : num(start);
      const s = step === undefined ? 1 : num(step);
      return new PyIterator(() => {
        const v = n;
        n += s;
        return { done: false, value: v };
      });
    }),
    f("product", (args, kw) => {
      const pools = args.map((a) => interp.toList(a));
      const repeat = kw.has("repeat") ? num(kw.get("repeat") as PyValue) : 1;
      const all = Array.from({ length: repeat }, () => pools).flat();
      let result: PyValue[][] = [[]];
      for (const pool of all) result = result.flatMap((r) => pool.map((x) => [...r, x]));
      return listIterator(result.map((r) => new PyTuple(r)));
    }),
    f("combinations", ([it, r]) => {
      const items = interp.toList(it);
      const k = num(r);
      const out: PyValue[] = [];
      const pick = (start: number, acc: PyValue[]) => {
        if (acc.length === k) {
          out.push(new PyTuple(acc));
          return;
        }
        for (let i = start; i < items.length; i++) pick(i + 1, [...acc, items[i]]);
      };
      pick(0, []);
      return listIterator(out);
    }),
    f("zip_longest", (args, kw) => {
      const lists = args.map((a) => interp.toList(a));
      const fill = kw.get("fillvalue") ?? null;
      const n = Math.max(0, ...lists.map((l) => l.length));
      return listIterator(Array.from({ length: n }, (_, i) => new PyTuple(lists.map((l) => (i < l.length ? l[i] : fill)))));
    }),
    f("accumulate", ([it, fn]) => {
      const out: PyValue[] = [];
      let acc: PyValue | undefined;
      for (const v of interp.iter(it)) {
        acc = acc === undefined ? v : fn === undefined || fn === null ? interp.binary("+", acc, v) : interp.call(fn, [acc, v]);
        out.push(acc);
      }
      return listIterator(out);
    }),
  ]);
}

function functoolsModule(interp: Interp): PyModule {
  const identity = new PyBuiltin("decorator", ([fn]) => fn);
  return mod("functools", [
    f("reduce", ([fn, it, initial]) => {
      const items = interp.toList(it);
      if (initial === undefined && !items.length) interp.raise("TypeError", "reduce() of empty iterable with no initial value");
      let acc = initial === undefined ? items.shift() : initial;
      for (const v of items) acc = interp.call(fn, [acc as PyValue, v]);
      return acc as PyValue;
    }),
    f("partial", ([fn, ...bound], boundKw) => new PyBuiltin("partial", (args, kw) => interp.call(fn, [...bound, ...args], new Map([...boundKw, ...kw])))),
    f("lru_cache", ([fn]) => (fn instanceof PyBuiltin && fn.name === "decorator") || fn === undefined || isNumeric(fn) || fn === null ? identity : fn),
    f("cache", ([fn]) => fn),
    f("wraps", () => identity),
  ]);
}

function statisticsModule(interp: Interp): PyModule {
  const values = (it: PyValue | undefined, name: string) => {
    const v = interp.toList(it ?? new PyList([])).map(num);
    if (!v.length) interp.raise("ValueError", `${name} requires at least one data point`);
    return v;
  };
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  return mod("statistics", [
    f("mean", ([it]) => float(mean(values(it, "mean")))),
    f("fmean", ([it]) => float(mean(values(it, "fmean")))),
    f("median", ([it]) => {
      const v = values(it, "median").sort((a, b) => a - b);
      const mid = Math.floor(v.length / 2);
      return v.length % 2 ? v[mid] : float((v[mid - 1] + v[mid]) / 2);
    }),
    f("mode", ([it]) => {
      const items = interp.toList(it ?? new PyList([]));
      if (!items.length) interp.raise("StatisticsError" in interp.types ? "StatisticsError" : "ValueError", "no mode for empty data");
      const counts = new Map<string, { v: PyValue; n: number }>();
      for (const x of items) {
        const k = interp.hashKeyOf(x);
        counts.set(k, { v: x, n: (counts.get(k)?.n ?? 0) + 1 });
      }
      return [...counts.values()].sort((a, b) => b.n - a.n)[0].v;
    }),
    f("stdev", ([it]) => {
      const v = values(it, "stdev");
      if (v.length < 2) interp.raise("ValueError", "stdev requires at least two data points");
      const m = mean(v);
      return float(Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / (v.length - 1)));
    }),
    f("pstdev", ([it]) => {
      const v = values(it, "pstdev");
      const m = mean(v);
      return float(Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length));
    }),
  ]);
}

function collectionsModule(interp: Interp): PyModule {
  const counterType = new PyType("Counter", (args, kw) => {
    const d = new PyDict();
    d.counter = true;
    const src = args[0];
    if (src instanceof PyDict) for (const [k, v] of src.entries()) d.set(k, v);
    else if (src !== undefined && src !== null) for (const k of interp.iter(src)) d.set(k, num(d.get(k) ?? 0) + 1);
    for (const [k, v] of kw) d.set(k, v);
    return d;
  }, interp.types.dict, new Map(), "collections");
  const defaultdictType = new PyType("defaultdict", (args) => {
    const d = new PyDict();
    const factory = args[0] ?? null;
    d.defaultFactory = factory === null ? null : factory;
    if (factory === null) d.defaultFactory = null;
    if (args[1] instanceof PyDict) for (const [k, v] of args[1].entries()) d.set(k, v);
    return d;
  }, interp.types.dict, new Map(), "collections");
  interp.types.Counter = counterType;
  interp.types.defaultdict = defaultdictType;
  return mod("collections", [
    ["Counter", counterType],
    ["defaultdict", defaultdictType],
    ["OrderedDict", interp.types.dict],
    f("namedtuple", () => interp.raise("NotImplementedError", "namedtuple isn't supported in the lab's Python subset: use a dict instead")),
    f("deque", ([it]) => new PyList(it === undefined ? [] : interp.toList(it))),
  ]);
}

function pathlibModule(interp: Interp): PyModule {
  const pathType: PyType = new PyType("WindowsPath", (args) => makePath(args.length ? args.map((a) => (a instanceof PyObject && a.type === pathType ? (a.data as string) : interp.str(a))).join("\\") : "."), null, new Map(), "pathlib");
  function makePath(raw: string): PyObject {
    const p = raw.replace(/\//g, "\\");
    const obj = new PyObject(pathType, null, p);
    const name = p.split("\\").pop() ?? "";
    const dot = name.lastIndexOf(".");
    const file = () => {
      const n = labPath(p);
      if (!n) interp.raise("PermissionError", `[Errno 13] Permission denied: '${p}'`);
      return n as string;
    };
    obj.getter = (attr) => {
      switch (attr) {
        case "name":
          return name;
        case "suffix":
          return dot > 0 ? name.slice(dot) : "";
        case "stem":
          return dot > 0 ? name.slice(0, dot) : name;
        case "parent":
          return makePath(p.split("\\").slice(0, -1).join("\\") || ".");
        case "read_text":
          return new PyBuiltin("read_text", () => {
            const text = interp.host.readFile(file());
            if (text === null) interp.raise("FileNotFoundError", `[Errno 2] No such file or directory: '${p}'`);
            return (text as string).replace(/\r\n/g, "\n");
          });
        case "write_text":
          return new PyBuiltin("write_text", ([text]) => {
            const err = interp.host.writeFile(file(), interp.str(text));
            if (err) interp.raise("PermissionError", `[Errno 13] ${err}: '${p}'`);
            return interp.str(text).length;
          });
        case "exists":
          return new PyBuiltin("exists", () => /^(c:\\lab\\?|\.)$/i.test(p) || (labPath(p) !== null && interp.host.readFile(labPath(p) as string) !== null));
        case "is_file":
          return new PyBuiltin("is_file", () => labPath(p) !== null && interp.host.readFile(labPath(p) as string) !== null);
        case "is_dir":
          return new PyBuiltin("is_dir", () => /^(c:\\lab\\?|\.)$/i.test(p));
        case "unlink":
          return new PyBuiltin("unlink", () => {
            if (!interp.host.removeFile(file())) interp.raise("FileNotFoundError", `[Errno 2] No such file or directory: '${p}'`);
            return null;
          });
        case "open":
          return new PyBuiltin("open", (args, kw) => openFile(interp, [p, ...args], kw));
        case "iterdir":
          return new PyBuiltin("iterdir", () => listIterator(interp.host.listFiles().map((n) => makePath(`C:\\Lab\\${n}`))));
        case "glob":
          return new PyBuiltin("glob", ([pattern]) => {
            const re = new RegExp(`^${interp.str(pattern).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "i");
            return listIterator(interp.host.listFiles().filter((n) => re.test(n)).map((n) => makePath(`C:\\Lab\\${n}`)));
          });
        case "with_suffix":
          return new PyBuiltin("with_suffix", ([s]) => makePath(p.slice(0, p.length - (dot > 0 ? name.length - dot : 0)) + interp.str(s)));
        case "resolve":
        case "absolute":
          return new PyBuiltin(attr, () => makePath(labPath(p) ? `C:\\Lab\\${labPath(p)}` : p));
        case "__str__":
          return p;
        case "__repr__":
          return `WindowsPath('${p}')`;
        case "__fspath__":
          return p;
        case "__op/__":
          return new PyBuiltin("__truediv__", ([o]) => makePath(`${p}\\${o instanceof PyObject ? (o.data as string) : interp.str(o)}`));
        case "__eqkey__":
          return `path:${p.toLowerCase()}`;
        case "__hash__":
          return `path:${p.toLowerCase()}`;
      }
      return undefined;
    };
    return obj;
  }
  pathType.attrs.set("cwd", new PyBuiltin("cwd", () => makePath("C:\\Lab")));
  return mod("pathlib", [
    ["Path", pathType],
    ["WindowsPath", pathType],
  ]);
}

/** A standard-library module by name, or null when the lab doesn't provide it. */
export function stdModule(name: string, interp: Interp): PyModule | null {
  switch (name) {
    case "json":
      return jsonModule(interp);
    case "csv":
      return csvModule(interp);
    case "re":
      return reModule(interp);
    case "datetime":
      return datetimeModule(interp);
    case "math":
      return mathModule(interp);
    case "os": {
      return osModule(interp, osPathModule(interp));
    }
    case "os.path":
      return osPathModule(interp);
    case "sys":
      return sysModule(interp);
    case "time":
      return timeModule(interp);
    case "random":
      return randomModule(interp);
    case "secrets":
      return secretsModule(interp);
    case "string":
      return stringModule();
    case "itertools":
      return itertoolsModule(interp);
    case "functools":
      return functoolsModule(interp);
    case "statistics":
      return statisticsModule(interp);
    case "collections":
      return collectionsModule(interp);
    case "pathlib":
      return pathlibModule(interp);
    case "typing":
      return mod("typing", ["Any", "Optional", "List", "Dict", "Tuple", "Set", "Iterable", "Union", "Callable"].map((n): [string, PyValue] => [n, new PyType(n, null, null, new Map([["__class_getitem__", true]]), "typing")]));
    case "pprint":
      return mod("pprint", [
        f("pprint", ([x]) => {
          interp.host.stdout(`${pyRepr(x ?? null)}\n`);
          return null;
        }),
        f("pformat", ([x]) => pyRepr(x ?? null)),
      ]);
  }
  return null;
}


