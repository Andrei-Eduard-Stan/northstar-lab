// open() and file objects over the C:\Lab workspace. Scripts can read and
// write files in C:\Lab only; anything else is refused like an ACL would.

import type { Interp } from "./interp";
import { argsOf, PyBuiltin, PyException, PyIterator, PyList, PyObject, PyType, type PyValue } from "./values";

const fileType = new PyType("TextIOWrapper", null, null, new Map(), "_io");

/** C:\Lab\x.csv, .\x.csv, ./x.csv or x.csv -> x.csv; null for paths outside C:\Lab. */
export function labPath(path: string): string | null {
  let p = path.trim().replace(/\//g, "\\");
  p = p.replace(/^\.\\/, "");
  const m = /^c:\\lab\\(.+)$/i.exec(p);
  if (m) p = m[1];
  if (/^[a-z]:/i.test(p) || p.startsWith("\\") || p.includes("\\") || p === ".." || p.startsWith("..")) return null;
  return p;
}

function osError(interp: Interp, typeName: string, errno: number, message: string, path: string): never {
  const e = new PyException(interp.types[typeName], [errno, message]);
  e.attrs.set("errno", errno);
  e.attrs.set("strerror", message);
  e.attrs.set("filename", path);
  // str(e) is "[Errno 2] No such file or directory: 'x'".
  const shown = new PyException(interp.types[typeName], [`[Errno ${errno}] ${message}: '${path}'`]);
  for (const [k, v] of e.attrs) shown.attrs.set(k, v);
  throw interp.throwExc(shown);
}

interface FileState {
  name: string;
  path: string;
  mode: string;
  buffer: string;
  pos: number;
  closed: boolean;
  dirty: boolean;
}

export function openFile(interp: Interp, args: PyValue[], kwargs: Map<string, PyValue>): PyObject {
  const a = argsOf("open", args, kwargs, ["file", "mode", "buffering", "encoding", "errors", "newline"], 1);
  const path = interp.str(a.file as PyValue);
  const mode = a.mode === undefined ? "r" : interp.str(a.mode);
  if (!/^[rwax]b?t?\+?$/.test(mode.replace("t", ""))) interp.raise("ValueError", `invalid mode: '${mode}'`);
  if (mode.includes("b")) interp.raise("ValueError", "binary files aren't supported in the lab's Python: open text files instead");
  const name = labPath(path);
  if (!name) osError(interp, "PermissionError", 13, "Permission denied (scripts can use files in C:\\Lab only)", path);
  const existing = interp.host.readFile(name as string);
  const kind = mode[0];
  // newline=None (the default) translates \r\n to \n on read; newline='' returns lines untranslated.
  const translate = a.newline === undefined || a.newline === null;
  const tr = (text: string) => (translate ? text.replace(/\r\n/g, "\n") : text);
  if (kind === "r" && existing === null) osError(interp, "FileNotFoundError", 2, "No such file or directory", path);
  if (kind === "x" && existing !== null) osError(interp, "FileExistsError", 17, "File exists", path);
  const state: FileState = { name: name as string, path, mode, buffer: kind === "w" || kind === "x" ? "" : (existing ?? ""), pos: 0, closed: false, dirty: kind === "w" || kind === "x" };
  if (kind === "a") state.pos = state.buffer.length;
  const obj = new PyObject(fileType, null, state);
  const readable = kind === "r" || mode.includes("+");
  const writable = kind !== "r" || mode.includes("+");
  const check = (op: "read" | "write") => {
    if (state.closed) interp.raise("ValueError", "I/O operation on closed file.");
    if (op === "read" && !readable) interp.raise("OSError", "not readable");
    if (op === "write" && !writable) interp.raise("OSError", "not writable");
  };
  const flush = () => {
    if (!state.dirty) return;
    const error = interp.host.writeFile(state.name, state.buffer);
    if (error) osError(interp, "PermissionError", 13, error, state.path);
    state.dirty = false;
  };
  const close = () => {
    if (state.closed) return;
    flush();
    state.closed = true;
  };
  const readline = (): string => {
    check("read");
    if (state.pos >= state.buffer.length) return "";
    const nl = state.buffer.indexOf("\n", state.pos);
    const end = nl < 0 ? state.buffer.length : nl + 1;
    const line = state.buffer.slice(state.pos, end);
    state.pos = end;
    return line;
  };
  const methods: Record<string, PyBuiltin> = {
    read: new PyBuiltin("read", ([size]) => {
      check("read");
      const n = size === undefined || size === null || (typeof size === "number" && size < 0) ? Infinity : Number(size);
      const text = state.buffer.slice(state.pos, n === Infinity ? undefined : state.pos + n);
      state.pos += text.length;
      return tr(text);
    }),
    readline: new PyBuiltin("readline", () => tr(readline())),
    readlines: new PyBuiltin("readlines", () => {
      const lines: PyValue[] = [];
      for (let l = readline(); l; l = readline()) lines.push(tr(l));
      return new PyList(lines);
    }),
    write: new PyBuiltin("write", ([text]) => {
      check("write");
      if (typeof text !== "string") interp.raise("TypeError", `write() argument must be str, not ${text === null ? "None" : typeof text === "number" ? "int" : "object"}`);
      const s = text as string;
      state.buffer = kind === "a" ? state.buffer + s : state.buffer.slice(0, state.pos) + s + state.buffer.slice(state.pos + s.length);
      state.pos = kind === "a" ? state.buffer.length : state.pos + s.length;
      state.dirty = true;
      return [...s].length;
    }),
    writelines: new PyBuiltin("writelines", ([lines]) => {
      for (const l of interp.iter(lines)) interp.call(methods.write, [l]);
      return null;
    }),
    close: new PyBuiltin("close", () => {
      close();
      return null;
    }),
    flush: new PyBuiltin("flush", () => {
      flush();
      return null;
    }),
    seek: new PyBuiltin("seek", ([offset]) => {
      state.pos = Math.max(0, Math.min(state.buffer.length, Number(offset ?? 0)));
      return state.pos;
    }),
    tell: new PyBuiltin("tell", () => state.pos),
    readable: new PyBuiltin("readable", () => readable),
    writable: new PyBuiltin("writable", () => writable),
    __enter__: new PyBuiltin("__enter__", () => obj),
    __exit__: new PyBuiltin("__exit__", () => {
      close();
      return false;
    }),
    __iter__: new PyBuiltin("__iter__", () => {
      check("read");
      return new PyIterator(() => {
        const l = readline();
        return l ? { done: false, value: tr(l) } : { done: true, value: null };
      });
    }),
  };
  interp.atExit.push(() => {
    if (!state.closed) close();
  });
  obj.getter = (attr) => {
    if (attr === "name") return state.path;
    if (attr === "mode") return state.mode;
    if (attr === "closed") return state.closed;
    if (attr === "encoding") return "utf-8";
    if (attr === "__repr__") return `<_io.TextIOWrapper name='${state.path}' mode='${state.mode}' encoding='utf-8'>`;
    return methods[attr];
  };
  return obj;
}

/** Files opened for writing but never closed are saved when the script ends, like CPython at exit. */
export function isFile(v: PyValue): boolean {
  return v instanceof PyObject && v.type === fileType;
}
