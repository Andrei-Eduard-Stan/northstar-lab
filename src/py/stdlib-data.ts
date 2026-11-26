// json, csv, re and datetime for the lab's Python subset.

import { documented } from "./builtins";
import type { Interp } from "./interp";
import {
  argsOf,
  floatRepr,
  isNumeric,
  NOT_IMPLEMENTED,
  num,
  PyBuiltin,
  PyDict,
  PyException,
  PyFloat,
  PyIterator,
  PyList,
  PyModule,
  PyObject,
  PyTuple,
  PyType,
  truthy,
  typeName,
  type Kwargs,
  type PyValue,
} from "./values";

const mod = (name: string, entries: [string, PyValue][], doc?: string) => new PyModule(name, new Map<string, PyValue>([...entries, ["__name__", name], ...(doc ? ([["__doc__", doc]] as [string, PyValue][]) : [])]));
const fnv = (name: string, f: (args: PyValue[], kw: Kwargs) => PyValue): [string, PyValue] => [name, new PyBuiltin(name, f)];

// --------------------------------------------------------------------- json
function jsonError(interp: Interp, type: PyType, msg: string, text: string, pos: number): never {
  const before = text.slice(0, pos);
  const line = before.split("\n").length;
  const col = pos - before.lastIndexOf("\n");
  const e = new PyException(type, [`${msg}: line ${line} column ${col} (char ${pos})`]);
  e.attrs.set("msg", msg);
  e.attrs.set("pos", pos);
  e.attrs.set("lineno", line);
  e.attrs.set("colno", col);
  throw interp.throwExc(e);
}

function jsonParse(interp: Interp, text: string, errType: PyType): PyValue {
  let i = 0;
  const ws = () => {
    while (i < text.length && " \t\n\r".includes(text[i])) i += 1;
  };
  const value = (): PyValue => {
    ws();
    const c = text[i];
    if (c === "{") {
      i += 1;
      const d = new PyDict();
      ws();
      if (text[i] === "}") {
        i += 1;
        return d;
      }
      for (;;) {
        ws();
        if (text[i] !== '"') jsonError(interp, errType, "Expecting property name enclosed in double quotes", text, i);
        const k = str();
        ws();
        if (text[i] !== ":") jsonError(interp, errType, "Expecting ':' delimiter", text, i);
        i += 1;
        d.set(k, value());
        ws();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "}") {
          i += 1;
          return d;
        }
        jsonError(interp, errType, "Expecting ',' delimiter", text, i);
      }
    }
    if (c === "[") {
      i += 1;
      const items: PyValue[] = [];
      ws();
      if (text[i] === "]") {
        i += 1;
        return new PyList(items);
      }
      for (;;) {
        items.push(value());
        ws();
        if (text[i] === ",") {
          i += 1;
          continue;
        }
        if (text[i] === "]") {
          i += 1;
          return new PyList(items);
        }
        jsonError(interp, errType, "Expecting ',' delimiter", text, i);
      }
    }
    if (c === '"') return str();
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (m && m[0] !== "-") {
      i += m[0].length;
      return m[2] || m[3] ? new PyFloat(Number(m[0])) : Number(m[0]);
    }
    for (const [lit, v] of [["true", true], ["false", false], ["null", null], ["NaN", new PyFloat(NaN)], ["Infinity", new PyFloat(Infinity)], ["-Infinity", new PyFloat(-Infinity)]] as [string, PyValue][]) {
      if (text.startsWith(lit, i)) {
        i += lit.length;
        return v;
      }
    }
    return jsonError(interp, errType, "Expecting value", text, i);
  };
  const str = (): string => {
    const start = i;
    i += 1;
    let out = "";
    while (i < text.length && text[i] !== '"') {
      const ch = text[i];
      if (ch === "\\") {
        const n = text[i + 1];
        const map: Record<string, string> = { '"': '"', "\\": "\\", "/": "/", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };
        if (n === "u") {
          out += String.fromCharCode(parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
          continue;
        }
        if (!(n in map)) jsonError(interp, errType, "Invalid \\escape", text, i);
        out += map[n];
        i += 2;
        continue;
      }
      if (ch === "\n") jsonError(interp, errType, "Invalid control character at", text, i);
      out += ch;
      i += 1;
    }
    if (i >= text.length) jsonError(interp, errType, "Unterminated string starting at", text, start);
    i += 1;
    return out;
  };
  const result = value();
  ws();
  if (i < text.length) jsonError(interp, errType, "Extra data", text, i);
  return result;
}

function jsonDump(interp: Interp, v: PyValue, opts: { indent: string | null; sortKeys: boolean; dflt: PyValue; ascii: boolean; itemSep: string; keySep: string }, level: number): string {
  const q = (s: string) => {
    let out = JSON.stringify(s);
    if (opts.ascii) out = out.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
    return out;
  };
  if (v === null) return "null";
  if (v === true) return "true";
  if (v === false) return "false";
  if (typeof v === "number") return String(v);
  if (v instanceof PyFloat) return Number.isFinite(v.v) ? floatRepr(v.v) : Number.isNaN(v.v) ? "NaN" : v.v > 0 ? "Infinity" : "-Infinity";
  if (typeof v === "string") return q(v);
  const nl = opts.indent === null ? "" : `\n${opts.indent.repeat(level + 1)}`;
  const close = opts.indent === null ? "" : `\n${opts.indent.repeat(level)}`;
  const sep = opts.indent === null ? opts.itemSep : opts.itemSep.trimEnd();
  if (v instanceof PyList || v instanceof PyTuple) {
    if (!v.items.length) return "[]";
    return `[${nl}${v.items.map((x) => jsonDump(interp, x, opts, level + 1)).join(sep + nl)}${close}]`;
  }
  if (v instanceof PyDict) {
    if (!v.size) return "{}";
    let entries = v.entries().map(([k, x]): [string, PyValue] => {
      let key: string;
      if (typeof k === "string") key = k;
      else if (k === null) key = "null";
      else if (typeof k === "boolean") key = k ? "true" : "false";
      else if (isNumeric(k)) key = k instanceof PyFloat ? floatRepr(k.v) : String(k);
      else return interp.raise("TypeError", `keys must be str, int, float, bool or None, not ${typeName(k)}`);
      return [key, x];
    });
    if (opts.sortKeys) entries = entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return `{${nl}${entries.map(([k, x]) => `${q(k)}${opts.keySep}${jsonDump(interp, x, opts, level + 1)}`).join(sep + nl)}${close}}`;
  }
  if (opts.dflt !== null) return jsonDump(interp, interp.call(opts.dflt, [v]), opts, level);
  return interp.raise("TypeError", `Object of type ${typeName(v)} is not JSON serializable`);
}

export function jsonModule(interp: Interp): PyModule {
  const decodeError: PyType = new PyType("JSONDecodeError", (args): PyValue => new PyException(decodeError, args), interp.types.ValueError, new Map(), "json.decoder");
  const dumps = (args: PyValue[], kw: Kwargs) => {
    const a = argsOf("dumps", args, kw, ["obj", "skipkeys", "ensure_ascii", "check_circular", "allow_nan", "cls", "indent", "separators", "default", "sort_keys"], 1);
    const indent = a.indent === undefined || a.indent === null ? null : typeof a.indent === "string" ? a.indent : " ".repeat(num(a.indent));
    const seps = a.separators instanceof PyTuple || a.separators instanceof PyList ? a.separators.items.map((s) => interp.str(s)) : null;
    return jsonDump(interp, a.obj as PyValue, { indent, sortKeys: truthy(a.sort_keys ?? false), dflt: a.default ?? null, ascii: a.ensure_ascii === undefined ? true : truthy(a.ensure_ascii), itemSep: seps?.[0] ?? (indent === null ? ", " : ","), keySep: seps?.[1] ?? ": " }, 0);
  };
  const loads = (args: PyValue[]) => {
    const s = args[0];
    if (typeof s !== "string") interp.raise("TypeError", `the JSON object must be str, bytes or bytearray, not ${typeName(s ?? null)}`);
    return jsonParse(interp, s as string, decodeError);
  };
  return mod(
    "json",
    [
      fnv("dumps", dumps),
      fnv("loads", loads),
      fnv("dump", ([obj, fp, ...rest], kw) => {
        interp.call(interp.getAttr(fp, "write"), [dumps([obj, ...rest], kw)]);
        return null;
      }),
      fnv("load", ([fp]) => loads([interp.call(interp.getAttr(fp, "read"), [])])),
      ["JSONDecodeError", decodeError],
    ],
    "JSON encoder and decoder: dumps/loads for strings, dump/load for files.",
  );
}

// ---------------------------------------------------------------------- csv
function csvRows(text: string, delimiter: string, quote: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let any = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === quote) {
        if (text[i + 1] === quote) {
          field += quote;
          i += 1;
        } else quoted = false;
      } else field += c;
      continue;
    }
    if (c === quote && field === "") {
      quoted = true;
      any = true;
    } else if (c === delimiter) {
      row.push(field);
      field = "";
      any = true;
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      any = false;
    } else {
      field += c;
      any = true;
    }
  }
  if (any || field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function csvModule(interp: Interp): PyModule {
  const csvError: PyType = new PyType("Error", (args): PyValue => new PyException(csvError, args), interp.types.Exception, new Map(), "_csv");
  const QUOTE_MINIMAL = 0;
  const QUOTE_ALL = 1;
  const QUOTE_NONNUMERIC = 2;
  const writerType = new PyType("writer", null, null, new Map(), "_csv");
  const readerType = new PyType("reader", null, null, new Map(), "_csv");
  const dictWriterType = new PyType("DictWriter", null, null, new Map(), "csv");
  const dictReaderType = new PyType("DictReader", null, null, new Map(), "csv");
  const dialect = (kw: Kwargs) => ({
    delimiter: kw.has("delimiter") ? interp.str(kw.get("delimiter") as PyValue) : ",",
    quotechar: kw.has("quotechar") ? interp.str(kw.get("quotechar") as PyValue) : '"',
    lineterminator: kw.has("lineterminator") ? interp.str(kw.get("lineterminator") as PyValue) : "\r\n",
    quoting: kw.has("quoting") ? num(kw.get("quoting") as PyValue) : QUOTE_MINIMAL,
  });
  const formatRow = (d: ReturnType<typeof dialect>, items: PyValue[]) =>
    items
      .map((v) => {
        const s = v === null ? "" : v instanceof PyFloat ? floatRepr(v.v) : interp.str(v);
        const needs = d.quoting === QUOTE_ALL || (d.quoting === QUOTE_NONNUMERIC && !isNumeric(v)) || s.includes(d.delimiter) || s.includes(d.quotechar) || /[\r\n]/.test(s);
        return needs ? d.quotechar + s.split(d.quotechar).join(d.quotechar + d.quotechar) + d.quotechar : s;
      })
      .join(d.delimiter) + d.lineterminator;
  const writeTo = (f: PyValue, text: string) => interp.call(interp.getAttr(f, "write"), [text]);
  const linesOf = (src: PyValue): string => {
    if (src instanceof PyObject && src.getter?.("read")) return interp.str(interp.call(interp.getAttr(src, "read"), []));
    return interp.toList(src).map((l) => interp.str(l).replace(/\r?\n$/, "")).join("\n");
  };

  const writer = (args: PyValue[], kw: Kwargs) => {
    const f = args[0];
    const d = dialect(kw);
    const obj = new PyObject(writerType);
    const writerow = new PyBuiltin("writerow", ([row]) => writeTo(f, formatRow(d, interp.toList(row))));
    const writerows = new PyBuiltin("writerows", ([rows]) => {
      for (const r of interp.iter(rows)) interp.call(writerow, [r]);
      return null;
    });
    obj.getter = (n) => (n === "writerow" ? writerow : n === "writerows" ? writerows : undefined);
    return obj;
  };
  const reader = (args: PyValue[], kw: Kwargs) => {
    const d = dialect(kw);
    const rows = csvRows(linesOf(args[0]), d.delimiter, d.quotechar);
    let i = 0;
    const obj = new PyObject(readerType);
    const it = new PyIterator(() => (i < rows.length ? { done: false, value: new PyList(rows[i++]) } : { done: true, value: null }));
    obj.getter = (n) => (n === "__iter__" ? new PyBuiltin("__iter__", () => it) : n === "line_num" ? i : undefined);
    return obj;
  };
  const DictWriter = (args: PyValue[], kw: Kwargs) => {
    const f = args[0];
    const fieldsValue = args[1] ?? kw.get("fieldnames");
    if (fieldsValue === undefined) interp.raise("TypeError", "DictWriter.__init__() missing 1 required positional argument: 'fieldnames'");
    const fields = interp.toList(fieldsValue as PyValue).map((x) => interp.str(x));
    const restval = kw.has("restval") ? (kw.get("restval") as PyValue) : "";
    const extras = kw.has("extrasaction") ? interp.str(kw.get("extrasaction") as PyValue) : "raise";
    const dk = new Map(kw);
    for (const k of ["fieldnames", "restval", "extrasaction"]) dk.delete(k);
    const d = dialect(dk);
    const obj = new PyObject(dictWriterType);
    const writerow = new PyBuiltin("writerow", ([row]) => {
      if (!(row instanceof PyDict)) return interp.raise("AttributeError", `'${typeName(row ?? null)}' object has no attribute 'keys'`);
      if (extras === "raise") {
        const wrong = row.keys().filter((k) => !fields.includes(interp.str(k)));
        if (wrong.length) interp.raise("ValueError", `dict contains fields not in fieldnames: ${wrong.map((k) => `'${interp.str(k)}'`).join(", ")}`);
      }
      return writeTo(f, formatRow(d, fields.map((k) => row.get(k) ?? restval)));
    });
    obj.getter = (n) => {
      if (n === "writerow") return writerow;
      if (n === "writerows")
        return new PyBuiltin("writerows", ([rows]) => {
          for (const r of interp.iter(rows)) interp.call(writerow, [r]);
          return null;
        });
      if (n === "writeheader") return new PyBuiltin("writeheader", () => writeTo(f, formatRow(d, fields)));
      if (n === "fieldnames") return new PyList(fields);
      return undefined;
    };
    return obj;
  };
  const DictReader = (args: PyValue[], kw: Kwargs) => {
    const dk = new Map(kw);
    const given = args[1] ?? dk.get("fieldnames");
    dk.delete("fieldnames");
    const restkey = dk.get("restkey") ?? null;
    const restval = dk.get("restval") ?? null;
    dk.delete("restkey");
    dk.delete("restval");
    const d = dialect(dk);
    const rows = csvRows(linesOf(args[0]), d.delimiter, d.quotechar).filter((r) => !(r.length === 1 && r[0] === ""));
    const fields = given === undefined || given === null ? (rows.shift() ?? []) : interp.toList(given).map((x) => interp.str(x));
    let i = 0;
    const obj = new PyObject(dictReaderType);
    const it = new PyIterator(() => {
      if (i >= rows.length) return { done: true, value: null };
      const r = rows[i++];
      const out = new PyDict();
      fields.forEach((f, j) => out.set(f, j < r.length ? r[j] : restval));
      if (r.length > fields.length) out.set(restkey, new PyList(r.slice(fields.length)));
      return { done: false, value: out };
    });
    obj.getter = (n) => (n === "__iter__" ? new PyBuiltin("__iter__", () => it) : n === "fieldnames" ? new PyList(fields) : n === "line_num" ? i : undefined);
    return obj;
  };
  return mod(
    "csv",
    [
      ["writer", new PyBuiltin("writer", writer)],
      ["reader", new PyBuiltin("reader", reader)],
      ["DictWriter", new PyType("DictWriter", DictWriter, null, new Map(), "csv")],
      ["DictReader", new PyType("DictReader", DictReader, null, new Map(), "csv")],
      ["QUOTE_MINIMAL", QUOTE_MINIMAL],
      ["QUOTE_ALL", QUOTE_ALL],
      ["QUOTE_NONNUMERIC", QUOTE_NONNUMERIC],
      ["QUOTE_NONE", 3],
      ["Error", csvError],
    ],
    "CSV reading and writing: reader, writer, DictReader and DictWriter over files in C:\\Lab.",
  );
}

// ----------------------------------------------------------------------- re
const RE_FLAGS = { I: 2, M: 8, S: 16, X: 64, A: 256 };

function convertPattern(interp: Interp, pattern: string, flags: number): { source: string; flags: string } {
  let p = pattern;
  let f = flags;
  const inline = /^\(\?([aiLmsux]+)\)/.exec(p);
  if (inline) {
    for (const c of inline[1]) f |= c === "i" ? RE_FLAGS.I : c === "m" ? RE_FLAGS.M : c === "s" ? RE_FLAGS.S : c === "x" ? RE_FLAGS.X : 0;
    p = p.slice(inline[0].length);
  }
  if (f & RE_FLAGS.X) p = p.replace(/\\#/g, "\uE000").replace(/#.*$/gm, "").replace(/\s+/g, "").replace(/\uE000/g, "\\#");
  p = p
    .replace(/\(\?P<([A-Za-z_]\w*)>/g, "(?<$1>")
    .replace(/\(\?P=([A-Za-z_]\w*)\)/g, "\\k<$1>")
    .replace(/\\A/g, "^")
    .replace(/\\Z/g, "$(?![\\s\\S])");
  let js = "u";
  if (f & RE_FLAGS.I) js += "i";
  if (f & RE_FLAGS.M) js += "m";
  if (f & RE_FLAGS.S) js += "s";
  try {
    new RegExp(p, js);
  } catch (error) {
    try {
      new RegExp(p, js.replace("u", ""));
      js = js.replace("u", "");
    } catch {
      interp.raise("ValueError", `invalid regular expression: ${(error as Error).message.replace(/^Invalid regular expression: /, "")}`);
    }
  }
  return { source: p, flags: js };
}

export function reModule(interp: Interp): PyModule {
  const reError: PyType = new PyType("error", (args): PyValue => new PyException(reError, args), interp.types.Exception, new Map(), "re");
  const matchType = new PyType("Match", null, null, new Map(), "re");
  const patternType = new PyType("Pattern", null, null, new Map(), "re");

  const makeMatch = (m: RegExpExecArray, input: string, pattern: string): PyObject => {
    const obj = new PyObject(matchType);
    const groupNames = m.groups ? Object.keys(m.groups) : [];
    const groupValue = (g: PyValue): PyValue => {
      if (typeof g === "string") {
        if (!groupNames.includes(g)) interp.raise("IndexError", "no such group");
        return m.groups?.[g] ?? null;
      }
      const n = num(g);
      if (n < 0 || n >= m.length) interp.raise("IndexError", "no such group");
      return m[n] ?? null;
    };
    const span = (g: PyValue): [number, number] => {
      const n = g === undefined || g === null ? 0 : num(g);
      if (n === 0) return [m.index, m.index + m[0].length];
      const text = m[n];
      if (text === undefined) return [-1, -1];
      const at = input.indexOf(text, m.index);
      return [at, at + text.length];
    };
    obj.getter = (name) => {
      switch (name) {
        case "group":
          return new PyBuiltin("group", (args) => {
            if (args.length <= 1) return groupValue(args[0] ?? 0);
            return new PyTuple(args.map(groupValue));
          });
        case "groups":
          return new PyBuiltin("groups", ([dflt]) => new PyTuple(Array.from({ length: m.length - 1 }, (_, i) => m[i + 1] ?? (dflt === undefined ? null : dflt))));
        case "groupdict":
          return new PyBuiltin("groupdict", () => PyDict.from(groupNames.map((n): [PyValue, PyValue] => [n, m.groups?.[n] ?? null])));
        case "start":
          return new PyBuiltin("start", ([g]) => span(g)[0]);
        case "end":
          return new PyBuiltin("end", ([g]) => span(g)[1]);
        case "span":
          return new PyBuiltin("span", ([g]) => new PyTuple(span(g)));
        case "string":
          return input;
        case "__getitem__":
          return new PyBuiltin("__getitem__", ([g]) => groupValue(g));
        case "__bool__":
          return true;
        case "__repr__":
          return `<re.Match object; span=(${m.index}, ${m.index + m[0].length}), match=${JSON.stringify(m[0]).replace(/^"|"$/g, "'")}>`;
        case "re":
          return pattern;
      }
      return undefined;
    };
    return obj;
  };

  const compile = (pattern: string, flags: number): PyObject => {
    const { source, flags: js } = convertPattern(interp, pattern, flags);
    const regex = (extra: string) => new RegExp(source, js + extra);
    const exec = (s: string, mode: "match" | "search" | "fullmatch", pos = 0): PyValue => {
      if (mode === "fullmatch") {
        const r = new RegExp(`(?:${source})$`, `${js}y`);
        r.lastIndex = pos;
        const m = r.exec(s);
        return m ? makeMatch(m, s, pattern) : null;
      }
      const r = regex(mode === "match" ? "y" : "g");
      r.lastIndex = pos;
      const m = r.exec(s);
      return m ? makeMatch(m, s, pattern) : null;
    };
    const findall = (s: string): PyList => {
      const out: PyValue[] = [];
      for (const m of s.matchAll(regex("g"))) {
        if (m.length === 1) out.push(m[0]);
        else if (m.length === 2) out.push(m[1] ?? "");
        else out.push(new PyTuple(m.slice(1).map((x) => x ?? "")));
      }
      return new PyList(out);
    };
    const sub = (repl: PyValue, s: string, count: number): [string, number] => {
      let n = 0;
      const out = s.replace(regex("g"), (...parts) => {
        if (count > 0 && n >= count) return parts[0] as string;
        n += 1;
        const groupsObj = typeof parts[parts.length - 1] === "object" ? (parts[parts.length - 1] as Record<string, string>) : undefined;
        const offset = parts[groupsObj ? parts.length - 3 : parts.length - 2] as number;
        const groups = parts.slice(0, groupsObj ? parts.length - 3 : parts.length - 2) as (string | undefined)[];
        if (typeof repl === "string") {
          return repl.replace(/\\g<(\w+)>|\\(\d+)|\\n|\\t|\\\\/g, (tok, name: string | undefined, digit: string | undefined) => {
            if (tok === "\\n") return "\n";
            if (tok === "\\t") return "\t";
            if (tok === "\\\\") return "\\";
            const key = name ?? digit ?? "0";
            if (/^\d+$/.test(key)) return groups[Number(key)] ?? "";
            return groupsObj?.[key] ?? "";
          });
        }
        const fake = Object.assign([...groups], { index: offset, input: s, groups: groupsObj }) as unknown as RegExpExecArray;
        return interp.str(interp.call(repl, [makeMatch(fake, s, pattern)]));
      });
      return [out, n];
    };
    const obj = new PyObject(patternType);
    obj.getter = (name) => {
      switch (name) {
        case "match":
        case "search":
        case "fullmatch":
          return new PyBuiltin(name, ([s, pos]) => exec(interp.str(s), name, pos === undefined ? 0 : num(pos)));
        case "findall":
          return new PyBuiltin("findall", ([s]) => findall(interp.str(s)));
        case "finditer":
          return new PyBuiltin("finditer", ([s]) => {
            const text = interp.str(s);
            const all = [...text.matchAll(regex("g"))].map((m) => makeMatch(m, text, pattern));
            let i = 0;
            return new PyIterator(() => (i < all.length ? { done: false, value: all[i++] } : { done: true, value: null }));
          });
        case "sub":
          return new PyBuiltin("sub", (args, kw) => {
            const a = argsOf("sub", args, kw, ["repl", "string", "count"], 2);
            return sub(a.repl as PyValue, interp.str(a.string as PyValue), a.count === undefined ? 0 : num(a.count))[0];
          });
        case "subn":
          return new PyBuiltin("subn", (args, kw) => {
            const a = argsOf("subn", args, kw, ["repl", "string", "count"], 2);
            return new PyTuple(sub(a.repl as PyValue, interp.str(a.string as PyValue), a.count === undefined ? 0 : num(a.count)));
          });
        case "split":
          return new PyBuiltin("split", (args, kw) => {
            const a = argsOf("split", args, kw, ["string", "maxsplit"], 1);
            const text = interp.str(a.string as PyValue);
            const max = a.maxsplit === undefined ? 0 : num(a.maxsplit);
            const out: PyValue[] = [];
            let last = 0;
            let n = 0;
            for (const m of text.matchAll(regex("g"))) {
              if (max > 0 && n >= max) break;
              if (m[0] === "" && m.index === last && last !== 0) continue;
              out.push(text.slice(last, m.index));
              out.push(...m.slice(1).map((x) => x ?? null));
              last = (m.index ?? 0) + m[0].length;
              n += 1;
            }
            out.push(text.slice(last));
            return new PyList(out);
          });
        case "pattern":
          return pattern;
        case "flags":
          return flags;
        case "__repr__":
          return `re.compile(${JSON.stringify(pattern).replace(/^"|"$/g, "'")})`;
      }
      return undefined;
    };
    return obj;
  };
  const cache = new Map<string, PyObject>();
  const compiled = (p: PyValue, flags: PyValue | undefined): PyObject => {
    if (p instanceof PyObject && p.type === patternType) return p;
    const key = `${num(flags ?? 0)}:${interp.str(p)}`;
    let c = cache.get(key);
    if (!c) {
      c = compile(interp.str(p), num(flags ?? 0));
      cache.set(key, c);
    }
    return c;
  };
  const via = (name: string, nargs: number) =>
    fnv(name, (args, kw) => {
      const flags = kw.get("flags") ?? args[nargs] ?? 0;
      const k2 = new Map(kw);
      k2.delete("flags");
      return interp.call(interp.getAttr(compiled(args[0], flags), name), args.slice(1, nargs), k2);
    });
  return mod(
    "re",
    [
      fnv("compile", ([p, flags], kw) => compiled(p, flags ?? kw.get("flags"))),
      via("match", 2),
      via("search", 2),
      via("fullmatch", 2),
      via("findall", 2),
      via("finditer", 2),
      via("sub", 4),
      via("subn", 4),
      via("split", 3),
      fnv("escape", ([s]) => interp.str(s).replace(/[.*+?^${}()|[\]\\\-#&~\s]/g, "\\$&")),
      ["IGNORECASE", RE_FLAGS.I],
      ["I", RE_FLAGS.I],
      ["MULTILINE", RE_FLAGS.M],
      ["M", RE_FLAGS.M],
      ["DOTALL", RE_FLAGS.S],
      ["S", RE_FLAGS.S],
      ["VERBOSE", RE_FLAGS.X],
      ["X", RE_FLAGS.X],
      ["ASCII", RE_FLAGS.A],
      ["A", RE_FLAGS.A],
      ["error", reError],
      ["Match", matchType],
      ["Pattern", patternType],
    ],
    "Regular expressions (Python syntax, run on the browser's regex engine).",
  );
}

// ----------------------------------------------------------------- datetime
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MS_DAY = 86_400_000;

interface DtData {
  ms: number;
  dateOnly: boolean;
  aware: boolean;
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, "0");
}

/** Calendar fields of a lab timestamp (the lab clock is UTC), computed arithmetically. */
interface Civil {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  milli: number;
  /** Monday = 0, as datetime.weekday(). */
  weekday: number;
}

function civil(ms: number): Civil {
  const days = Math.floor(ms / MS_DAY);
  const rem = ms - days * MS_DAY;
  const z = days + 719468;
  const era = Math.floor(z / 146097);
  const doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const day = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const month = mp < 10 ? mp + 3 : mp - 9;
  return {
    year: yoe + era * 400 + (month <= 2 ? 1 : 0),
    month,
    day,
    hour: Math.floor(rem / 3_600_000),
    minute: Math.floor((rem % 3_600_000) / 60_000),
    second: Math.floor((rem % 60_000) / 1000),
    milli: Math.floor(rem % 1000),
    weekday: (((days + 3) % 7) + 7) % 7,
  };
}

export function strftime(ms: number, fmt: string, aware: boolean): string {
  const c = civil(ms);
  const wd = c.weekday;
  const h = c.hour;
  const start = Date.UTC(c.year, 0, 1);
  return fmt.replace(/%([a-zA-Z%])/g, (tok, k: string) => {
    switch (k) {
      case "Y":
        return String(c.year);
      case "y":
        return pad(c.year % 100);
      case "m":
        return pad(c.month);
      case "d":
        return pad(c.day);
      case "e":
        return String(c.day).padStart(2, " ");
      case "H":
        return pad(h);
      case "I":
        return pad(h % 12 || 12);
      case "M":
        return pad(c.minute);
      case "S":
        return pad(c.second);
      case "f":
        return pad(c.milli * 1000, 6);
      case "p":
        return h < 12 ? "AM" : "PM";
      case "b":
        return MONTHS[(c.month - 1)].slice(0, 3);
      case "B":
        return MONTHS[(c.month - 1)];
      case "a":
        return DAYS[wd].slice(0, 3);
      case "A":
        return DAYS[wd];
      case "w":
        return String(((c.weekday + 1) % 7));
      case "j":
        return pad(Math.floor((ms - start) / MS_DAY) + 1, 3);
      case "z":
        return aware ? "+0000" : "";
      case "Z":
        return aware ? "UTC" : "";
      case "c":
        return `${DAYS[wd].slice(0, 3)} ${MONTHS[(c.month - 1)].slice(0, 3)} ${String(c.day).padStart(2, " ")} ${pad(h)}:${pad(c.minute)}:${pad(c.second)} ${c.year}`;
      case "x":
        return `${pad(c.month)}/${pad(c.day)}/${pad(c.year % 100)}`;
      case "X":
        return `${pad(h)}:${pad(c.minute)}:${pad(c.second)}`;
      case "%":
        return "%";
    }
    return tok;
  });
}

function strptime(interp: Interp, text: string, fmt: string): number {
  const fields: string[] = [];
  let re = "^";
  for (let i = 0; i < fmt.length; i++) {
    const c = fmt[i];
    if (c === "%" && i + 1 < fmt.length) {
      const k = fmt[++i];
      const map: Record<string, string> = { Y: "(\\d{4})", y: "(\\d{2})", m: "(\\d{1,2})", d: "(\\d{1,2})", H: "(\\d{1,2})", I: "(\\d{1,2})", M: "(\\d{1,2})", S: "(\\d{1,2})", f: "(\\d{1,6})", p: "(AM|PM|am|pm)", b: "([A-Za-z]{3})", B: "([A-Za-z]+)", a: "[A-Za-z]{3}", A: "[A-Za-z]+", z: "(Z|[+-]\\d{2}:?\\d{2})", "%": "%" };
      if (!(k in map)) interp.raise("ValueError", `'${k}' is a bad directive in format '${fmt}'`);
      re += map[k];
      if (map[k].startsWith("(")) fields.push(k);
    } else {
      re += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  const m = new RegExp(`${re}$`).exec(text);
  if (!m) return interp.raise("ValueError", `time data ${JSON.stringify(text).replace(/^"|"$/g, "'")} does not match format '${fmt}'`);
  let Y = 1900;
  let mo = 1;
  let d = 1;
  let H = 0;
  let M = 0;
  let S = 0;
  let us = 0;
  let pm: boolean | null = null;
  let offsetMin = 0;
  fields.forEach((k, i) => {
    const v = m[i + 1];
    switch (k) {
      case "Y":
        Y = Number(v);
        break;
      case "y":
        Y = Number(v) < 69 ? 2000 + Number(v) : 1900 + Number(v);
        break;
      case "m":
        mo = Number(v);
        break;
      case "d":
        d = Number(v);
        break;
      case "H":
      case "I":
        H = Number(v);
        break;
      case "M":
        M = Number(v);
        break;
      case "S":
        S = Number(v);
        break;
      case "f":
        us = Number(v.padEnd(6, "0"));
        break;
      case "p":
        pm = v.toUpperCase() === "PM";
        break;
      case "b":
      case "B": {
        const idx = MONTHS.findIndex((n) => n.toLowerCase().startsWith(v.toLowerCase().slice(0, 3)));
        if (idx < 0) interp.raise("ValueError", `time data '${text}' does not match format '${fmt}'`);
        mo = idx + 1;
        break;
      }
      case "z":
        if (v !== "Z") {
          const sign = v[0] === "-" ? -1 : 1;
          const digits = v.slice(1).replace(":", "");
          offsetMin = sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2)));
        }
        break;
    }
  });
  if (pm !== null) H = (H % 12) + (pm ? 12 : 0);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || H > 23 || M > 59 || S > 61) interp.raise("ValueError", "unconverted data remains or a value is out of range");
  return Date.UTC(Y, mo - 1, d, H, M, S, Math.floor(us / 1000)) - offsetMin * 60_000;
}

export function datetimeModule(interp: Interp): PyModule {
  const dtType: PyType = new PyType("datetime", (args, kw) => makeDt(fromParts(args, kw, false), false, kw.get("tzinfo") !== undefined && kw.get("tzinfo") !== null), null, new Map(), "datetime");
  const dateType: PyType = new PyType("date", (args, kw) => makeDt(fromParts(args, kw, true), true, false), null, new Map(), "datetime");
  const tdType: PyType = new PyType("timedelta", (args, kw) => {
    const a = argsOf("timedelta", args, kw, ["days", "seconds", "microseconds", "milliseconds", "minutes", "hours", "weeks"], 0);
    const v = (x: PyValue | undefined) => (x === undefined ? 0 : num(x));
    return makeTd(v(a.days) * MS_DAY + v(a.seconds) * 1000 + v(a.microseconds) / 1000 + v(a.milliseconds) + v(a.minutes) * 60_000 + v(a.hours) * 3_600_000 + v(a.weeks) * 7 * MS_DAY);
  }, null, new Map(), "datetime");
  const tzType = new PyType("timezone", (args) => makeTz(args[0] ?? null), null, new Map(), "datetime");
  const utc = makeTz(null);
  tzType.attrs.set("utc", utc);

  function makeTz(offset: PyValue): PyObject {
    const obj = new PyObject(tzType, null, offset);
    obj.getter = (n) => (n === "__repr__" ? "datetime.timezone.utc" : n === "__str__" ? "UTC" : undefined);
    return obj;
  }

  function fromParts(args: PyValue[], kw: Kwargs, dateOnly: boolean): number {
    const names = dateOnly ? ["year", "month", "day"] : ["year", "month", "day", "hour", "minute", "second", "microsecond", "tzinfo"];
    const a = argsOf(dateOnly ? "date" : "datetime", args, kw, names, 3);
    const v = (k: string) => (a[k] === undefined || a[k] === null ? 0 : num(a[k] as PyValue));
    const year = v("year");
    const month = v("month");
    const day = v("day");
    if (month < 1 || month > 12) interp.raise("ValueError", "month must be in 1..12");
    const dim = civil(Date.UTC(year, month, 0)).day;
    if (day < 1 || day > dim) interp.raise("ValueError", "day is out of range for month");
    if (v("hour") > 23) interp.raise("ValueError", "hour must be in 0..23");
    if (v("minute") > 59) interp.raise("ValueError", "minute must be in 0..59");
    if (v("second") > 59) interp.raise("ValueError", "second must be in 0..59");
    return Date.UTC(year, month - 1, day, v("hour"), v("minute"), v("second"), Math.floor(v("microsecond") / 1000));
  }

  const isDt = (v: PyValue): v is PyObject => v instanceof PyObject && (v.type === dtType || v.type === dateType);
  const isTd = (v: PyValue): v is PyObject => v instanceof PyObject && v.type === tdType;
  const dtData = (v: PyObject) => v.data as DtData;
  const tdMs = (v: PyObject) => v.data as number;

  function tdStr(ms: number): string {
    const totalSec = Math.floor(ms / 1000);
    const days = Math.floor(totalSec / 86400);
    let rem = totalSec - days * 86400;
    const h = Math.floor(rem / 3600);
    rem -= h * 3600;
    const m = Math.floor(rem / 60);
    const s = rem - m * 60;
    const frac = Math.round((ms - totalSec * 1000) * 1000);
    const time = `${h}:${pad(m)}:${pad(s)}${frac ? `.${pad(frac, 6)}` : ""}`;
    return days ? `${days} day${Math.abs(days) === 1 ? "" : "s"}, ${time}` : time;
  }

  function makeTd(ms: number): PyObject {
    const obj = new PyObject(tdType, null, ms);
    obj.getter = (n) => {
      switch (n) {
        case "days":
          return Math.floor(ms / MS_DAY);
        case "seconds":
          return Math.floor((ms - Math.floor(ms / MS_DAY) * MS_DAY) / 1000);
        case "microseconds":
          return Math.round((ms - Math.floor(ms / 1000) * 1000) * 1000);
        case "total_seconds":
          return new PyBuiltin("total_seconds", () => new PyFloat(ms / 1000));
        case "__str__":
          return tdStr(ms);
        case "__repr__": {
          const parts: string[] = [];
          const days = Math.floor(ms / MS_DAY);
          const secs = Math.floor((ms - days * MS_DAY) / 1000);
          if (days) parts.push(`days=${days}`);
          if (secs) parts.push(`seconds=${secs}`);
          return `datetime.timedelta(${parts.join(", ")})`;
        }
        case "__sortkey__":
          return ms;
        case "__eqkey__":
          return `td${ms}`;
        case "__hash__":
          return `td${ms}`;
        case "__bool__":
          return ms !== 0;
        case "__neg__":
          return new PyBuiltin("__neg__", () => makeTd(-ms));
        case "__pos__":
          return new PyBuiltin("__pos__", () => obj);
        case "__abs__":
          return new PyBuiltin("__abs__", () => makeTd(Math.abs(ms)));
        case "__op+__":
          return new PyBuiltin("__add__", ([o]) => (isTd(o) ? makeTd(ms + tdMs(o)) : isDt(o) ? makeDt(dtData(o).ms + ms, dtData(o).dateOnly, dtData(o).aware) : NOT_IMPLEMENTED));
        case "__op-__":
          return new PyBuiltin("__sub__", ([o]) => (isTd(o) ? makeTd(ms - tdMs(o)) : NOT_IMPLEMENTED));
        case "__op*__":
          return new PyBuiltin("__mul__", ([o]) => (isNumeric(o) ? makeTd(ms * num(o)) : NOT_IMPLEMENTED));
        case "__rop*__":
          return new PyBuiltin("__rmul__", ([o]) => (isNumeric(o) ? makeTd(ms * num(o)) : NOT_IMPLEMENTED));
        case "__op/__":
          return new PyBuiltin("__truediv__", ([o]) => (isTd(o) ? new PyFloat(ms / tdMs(o)) : isNumeric(o) ? makeTd(ms / num(o)) : NOT_IMPLEMENTED));
        case "__op//__":
          return new PyBuiltin("__floordiv__", ([o]) => (isTd(o) ? Math.floor(ms / tdMs(o)) : isNumeric(o) ? makeTd(Math.floor(ms / num(o))) : NOT_IMPLEMENTED));
      }
      return undefined;
    };
    return obj;
  }

  function makeDt(ms: number, dateOnly: boolean, aware: boolean): PyObject {
    const t = dateOnly ? Math.floor(ms / MS_DAY) * MS_DAY : ms;
    const obj = new PyObject(dateOnly ? dateType : dtType, null, { ms: t, dateOnly, aware } satisfies DtData);
    const c = civil(t);
    const iso = (sep = "T") => (dateOnly ? strftime(t, "%Y-%m-%d", false) : strftime(t, `%Y-%m-%d${sep}%H:%M:%S`, false) + (c.milli ? `.${pad(c.milli * 1000, 6)}` : "") + (aware ? "+00:00" : ""));
    obj.getter = (n) => {
      switch (n) {
        case "year":
          return c.year;
        case "month":
          return c.month;
        case "day":
          return c.day;
        case "hour":
          return dateOnly ? undefined : c.hour;
        case "minute":
          return dateOnly ? undefined : c.minute;
        case "second":
          return dateOnly ? undefined : c.second;
        case "microsecond":
          return dateOnly ? undefined : c.milli * 1000;
        case "tzinfo":
          return aware ? utc : null;
        case "weekday":
          return new PyBuiltin("weekday", () => c.weekday);
        case "isoweekday":
          return new PyBuiltin("isoweekday", () => (c.weekday + 1));
        case "date":
          return new PyBuiltin("date", () => makeDt(t, true, false));
        case "isoformat":
          return new PyBuiltin("isoformat", (args, kw) => iso(args[0] !== undefined ? interp.str(args[0]) : kw.has("sep") ? interp.str(kw.get("sep") as PyValue) : "T"));
        case "strftime":
          return new PyBuiltin("strftime", ([fmt]) => strftime(t, interp.str(fmt), aware));
        case "timestamp":
          return new PyBuiltin("timestamp", () => new PyFloat(t / 1000));
        case "replace":
          return new PyBuiltin("replace", (_args, kw) => {
            const parts = { year: c.year, month: c.month, day: c.day, hour: c.hour, minute: c.minute, second: c.second, microsecond: c.milli * 1000 };
            for (const [k, v] of kw) if (k in parts) (parts as Record<string, number>)[k] = num(v);
            const tz = kw.has("tzinfo") ? kw.get("tzinfo") !== null : aware;
            return makeDt(Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, Math.floor(parts.microsecond / 1000)), dateOnly, tz);
          });
        case "astimezone":
          return new PyBuiltin("astimezone", () => makeDt(t, dateOnly, true));
        case "__format__":
          return new PyBuiltin("__format__", ([spec]) => (spec && interp.str(spec) ? strftime(t, interp.str(spec), aware) : iso(" ")));
        case "__str__":
          return iso(" ");
        case "__repr__": {
          const p = [c.year, c.month, c.day];
          if (!dateOnly) {
            const rest = [c.hour, c.minute, c.second, c.milli * 1000];
            while (rest.length && rest[rest.length - 1] === 0) rest.pop();
            p.push(...rest);
          }
          return `datetime.${dateOnly ? "date" : "datetime"}(${p.join(", ")}${aware ? ", tzinfo=datetime.timezone.utc" : ""})`;
        }
        case "__sortkey__":
          return t;
        case "__eqkey__":
          return `dt${t}`;
        case "__hash__":
          return `dt${t}`;
        case "__op+__":
          return new PyBuiltin("__add__", ([o]) => (isTd(o) ? makeDt(t + tdMs(o), dateOnly, aware) : NOT_IMPLEMENTED));
        case "__op-__":
          return new PyBuiltin("__sub__", ([o]) => (isTd(o) ? makeDt(t - tdMs(o), dateOnly, aware) : isDt(o) ? makeTd(t - dtData(o).ms) : NOT_IMPLEMENTED));
      }
      return undefined;
    };
    return obj;
  }

  const parseIso = (text: string, dateOnly: boolean): PyObject => {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:[T ](\d{2}):?(\d{2})(?::?(\d{2})(?:\.(\d{1,6}))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/.exec(text.trim());
    if (!m) return interp.raise("ValueError", `Invalid isoformat string: ${JSON.stringify(text).replace(/^"|"$/g, "'")}`);
    let ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), Math.floor(Number((m[7] ?? "0").padEnd(6, "0")) / 1000));
    if (m[8] && m[8] !== "Z") {
      const sign = m[8][0] === "-" ? -1 : 1;
      const digits = m[8].slice(1).replace(":", "");
      ms -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
    }
    return makeDt(ms, dateOnly, Boolean(m[8]));
  };

  const now = (tz: PyValue | undefined) => makeDt(interp.host.now(), false, tz !== undefined && tz !== null);
  dtType.attrs.set("now", documented(new PyBuiltin("now", (args, kw) => now(args[0] ?? kw.get("tz"))), "datetime.now(tz=None): the current lab time."));
  dtType.attrs.set("utcnow", new PyBuiltin("utcnow", () => now(undefined)));
  dtType.attrs.set("today", new PyBuiltin("today", () => now(undefined)));
  dtType.attrs.set("fromisoformat", new PyBuiltin("fromisoformat", ([s]) => parseIso(interp.str(s), false)));
  dtType.attrs.set("fromtimestamp", new PyBuiltin("fromtimestamp", ([ts, tz]) => makeDt(num(ts) * 1000, false, tz !== undefined && tz !== null)));
  dtType.attrs.set("strptime", new PyBuiltin("strptime", ([s, fmt]) => makeDt(strptime(interp, interp.str(s), interp.str(fmt)), false, /%z/.test(interp.str(fmt)))));
  dtType.attrs.set("min", makeDt(Date.UTC(1, 0, 1), false, false));
  dateType.attrs.set("today", new PyBuiltin("today", () => makeDt(interp.host.now(), true, false)));
  dateType.attrs.set("fromisoformat", new PyBuiltin("fromisoformat", ([s]) => parseIso(interp.str(s), true)));
  return mod(
    "datetime",
    [
      ["datetime", dtType],
      ["date", dateType],
      ["timedelta", tdType],
      ["timezone", tzType],
      ["UTC", utc],
      ["MINYEAR", 1],
      ["MAXYEAR", 9999],
    ],
    "Dates and times. datetime.now() is the lab's clock (UTC).",
  );
}

export function isDatetime(v: PyValue): boolean {
  return v instanceof PyObject && v.type.module === "datetime" && (v.type.name === "datetime" || v.type.name === "date");
}


