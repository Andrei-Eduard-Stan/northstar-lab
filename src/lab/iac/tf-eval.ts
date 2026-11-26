// Values, built-in functions and expression evaluation for the lab's
// Terraform. Values are plain JSON-like data; a Mark wraps a value that is
// unknown until apply (carrying the value the lab predicts) or sensitive, and
// marks flow through operators and functions as they do in Terraform.

import { parseTemplate, type HExpr } from "./hcl";

export interface Flags {
  unknown: boolean;
  sensitive: boolean;
}

const NONE: Flags = { unknown: false, sensitive: false };
const or = (a: Flags, b: Flags): Flags => ({ unknown: a.unknown || b.unknown, sensitive: a.sensitive || b.sensitive });

export class Mark {
  readonly v: unknown;
  readonly unknown: boolean;
  readonly sensitive: boolean;
  constructor(v: unknown, unknown: boolean, sensitive: boolean) {
    if (v instanceof Mark) {
      this.v = v.v;
      this.unknown = unknown || v.unknown;
      this.sensitive = sensitive || v.sensitive;
    } else {
      this.v = v;
      this.unknown = unknown;
      this.sensitive = sensitive;
    }
  }
}

/** A value known only after apply; `predicted` is what the lab expects it to be. */
export const unknownValue = (predicted: unknown) => new Mark(predicted, true, false);
export const sensitiveValue = (v: unknown) => new Mark(v, false, true);

/** A lazily resolved namespace (var, local, a resource type, data). */
export class Lazy {
  constructor(
    readonly what: string,
    readonly get: (key: string, line: number) => unknown,
  ) {}
}

export class TfDiag extends Error {
  constructor(
    readonly summary: string,
    readonly detail: string,
    public file?: string,
    public line?: number,
    /** "in resource "azurerm_x" "y"" and similar, shown after the line number. */
    public within?: string,
    /** "with azurerm_x.y," shown above the source line. */
    public subject?: string,
  ) {
    super(`${summary}: ${detail}`);
  }
}

const SETS = new WeakSet<unknown[]>();
export const isSet = (v: unknown): boolean => Array.isArray(v) && SETS.has(v);

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Mark) && !(v instanceof Lazy);
}

/** Remove every mark (deep), leaving the known or predicted value. */
export function strip(v: unknown): unknown {
  if (v instanceof Mark) return strip(v.v);
  if (Array.isArray(v)) {
    const out = v.map(strip);
    if (SETS.has(v)) SETS.add(out);
    return out;
  }
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strip(x)]));
  return v;
}

export function flagsOf(v: unknown): Flags {
  if (v instanceof Mark) return or({ unknown: v.unknown, sensitive: v.sensitive }, flagsOf(v.v));
  if (Array.isArray(v)) return v.reduce<Flags>((f, x) => or(f, flagsOf(x)), NONE);
  if (isObject(v)) return Object.values(v).reduce<Flags>((f, x) => or(f, flagsOf(x)), NONE);
  return NONE;
}

export function wrap(v: unknown, f: Flags): unknown {
  return f.unknown || f.sensitive ? new Mark(v, f.unknown, f.sensitive) : v;
}

/** The value and flags of the outermost mark only (inner marks stay). */
export function top(v: unknown): { value: unknown; flags: Flags } {
  return v instanceof Mark ? { value: v.v, flags: { unknown: v.unknown, sensitive: v.sensitive } } : { value: v, flags: NONE };
}

export function asSet(items: unknown[]): unknown[] {
  const seen = new Map<string, unknown>();
  for (const i of items) seen.set(JSON.stringify(strip(i)), i);
  const out = [...seen.values()];
  if (out.every((x) => typeof strip(x) === "string")) out.sort((a, b) => (String(strip(a)) < String(strip(b)) ? -1 : String(strip(a)) > String(strip(b)) ? 1 : 0));
  SETS.add(out);
  return out;
}

export function typeName(v: unknown): string {
  const x = v instanceof Mark ? v.v : v;
  if (x === null || x === undefined) return "null";
  if (typeof x === "string") return "string";
  if (typeof x === "number") return "number";
  if (typeof x === "boolean") return "bool";
  if (Array.isArray(x)) return SETS.has(x) ? "set" : "tuple";
  if (x instanceof Lazy) return "object";
  return "object";
}

export function numStr(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(15)));
}

/** A primitive as a string (template interpolation and string arguments). */
export function asString(v: unknown, what = "value"): string {
  if (typeof v === "string") return v;
  if (typeof v === "number") return numStr(v);
  if (typeof v === "boolean") return String(v);
  if (v === null || v === undefined) throw new TfDiag("Invalid template interpolation value", `The ${what} is null. A null value cannot be used in a string; use a conditional or coalesce() to supply a default.`);
  throw new TfDiag("Invalid template interpolation value", `Cannot include the given value in a string template: string required, but have ${typeName(v)}.`);
}

function asNumber(v: unknown, what: string): number {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  throw new TfDiag("Invalid operand", `Unsuitable value for ${what}: a number is required.`);
}

function asBool(v: unknown, what: string): boolean {
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "false") return v === "true";
  throw new TfDiag("Invalid operand", `Unsuitable value for ${what}: a bool is required.`);
}

export function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(strip(a))) === JSON.stringify(canonical(strip(b)));
}

function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])]));
  return v;
}

export function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export function didYouMean(name: string, options: string[]): string {
  const best = options.map((o) => ({ o, d: levenshtein(name.toLowerCase(), o.toLowerCase()) })).sort((x, y) => x.d - y.d)[0];
  return best && best.d <= Math.max(2, Math.floor(name.length / 3)) ? ` Did you mean "${best.o}"?` : "";
}

// ------------------------------------------------------------------ IPv4 / CIDR
function ipToInt(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) throw new Error(`invalid IP address "${ip}"`);
  return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

const intToIp = (n: number) => [24, 16, 8, 0].map((s) => (n >>> s) & 255).join(".");

function parseCidr(prefix: string): { base: number; bits: number } {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/.exec(prefix.trim());
  if (!m) throw new Error(`invalid CIDR address: ${prefix}`);
  const bits = Number(m[2]);
  if (bits > 32) throw new Error(`invalid CIDR address: ${prefix}`);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return { base: (ipToInt(m[1]) & mask) >>> 0, bits };
}

export function cidrsubnet(prefix: string, newbits: number, netnum: number): string {
  const { base, bits } = parseCidr(prefix);
  const total = bits + newbits;
  if (total > 32) throw new Error(`insufficient address space to extend prefix of ${bits} by ${newbits}`);
  if (netnum < 0 || netnum >= 2 ** newbits) throw new Error(`prefix extension of ${newbits} does not accommodate a subnet numbered ${netnum}`);
  return `${intToIp((base + netnum * 2 ** (32 - total)) >>> 0)}/${total}`;
}

function cidrhost(prefix: string, hostnum: number): string {
  const { base, bits } = parseCidr(prefix);
  const size = 2 ** (32 - bits);
  const n = hostnum < 0 ? size + hostnum : hostnum;
  if (n < 0 || n >= size) throw new Error(`prefix of ${bits} does not accommodate a host numbered ${hostnum}`);
  return intToIp((base + n) >>> 0);
}

// -------------------------------------------------------------------- format()
function formatValue(verb: string, flags: string, width: number | null, prec: number | null, v: unknown): string {
  let s: string;
  switch (verb) {
    case "s":
      s = asString(v);
      if (prec !== null) s = s.slice(0, prec);
      break;
    case "q":
      s = JSON.stringify(asString(v));
      break;
    case "v":
      s = typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? asString(v) : JSON.stringify(canonical(v));
      break;
    case "#v":
      s = JSON.stringify(canonical(v));
      break;
    case "t":
      s = String(asBool(v, "%t"));
      break;
    case "d": {
      const n = asNumber(v, "%d");
      if (!Number.isInteger(n)) throw new Error(`unsupported value for "%d": an integer is required`);
      s = String(Math.abs(n));
      if (n < 0) s = `-${s}`;
      else if (flags.includes("+")) s = `+${s}`;
      break;
    }
    case "f":
    case "e":
    case "g": {
      const n = asNumber(v, `%${verb}`);
      s = verb === "f" ? n.toFixed(prec ?? 6) : verb === "e" ? n.toExponential(prec ?? 6) : String(prec === null ? n : Number(n.toPrecision(prec)));
      if (flags.includes("+") && n >= 0) s = `+${s}`;
      break;
    }
    case "x":
    case "X":
    case "o":
    case "b": {
      const n = asNumber(v, `%${verb}`);
      s = Math.trunc(n).toString(verb === "o" ? 8 : verb === "b" ? 2 : 16);
      if (verb === "X") s = s.toUpperCase();
      break;
    }
    default:
      throw new Error(`unsupported format verb %${verb}`);
  }
  if (width !== null && s.length < width) {
    if (flags.includes("-")) s = s.padEnd(width);
    else if (flags.includes("0") && /^[dfegxXob]$/.test(verb)) s = s.startsWith("-") ? `-${s.slice(1).padStart(width - 1, "0")}` : s.padStart(width, "0");
    else s = s.padStart(width);
  }
  return s;
}

export function tfFormat(fmt: string, args: unknown[]): string {
  let out = "";
  let argi = 0;
  const re = /%([-+# 0]*)(\d+)?(?:\.(\d+))?([a-zA-Z%])/g;
  let last = 0;
  for (let m = re.exec(fmt); m; m = re.exec(fmt)) {
    out += fmt.slice(last, m.index);
    last = re.lastIndex;
    if (m[4] === "%") {
      out += "%";
      continue;
    }
    if (argi >= args.length) throw new Error(`not enough arguments for "%${m[4]}" at ${m.index}: need index ${argi + 1} but have ${args.length} total`);
    const verb = m[1].includes("#") && m[4] === "v" ? "#v" : m[4];
    out += formatValue(verb, m[1], m[2] ? Number(m[2]) : null, m[3] ? Number(m[3]) : null, args[argi++]);
  }
  out += fmt.slice(last);
  if (argi < args.length) throw new Error(`too many arguments; only ${argi} used by format string`);
  return out;
}

// ------------------------------------------------------------------ functions
export interface FnHost {
  readFile(path: string): string | null;
  now(): Date;
  random(): number;
}

type Fn = (args: unknown[], host: FnHost) => unknown;
interface FnDef {
  min: number;
  max?: number;
  /** Structural functions keep inner marks (merge, concat, length...); others see plain values. */
  structural?: boolean;
  f: Fn;
}

const str = (v: unknown, param = "str"): string => {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return asString(v);
  throw new Error(`Invalid value for "${param}" parameter: string required`);
};
const num = (v: unknown, param = "num"): number => {
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  throw new Error(`Invalid value for "${param}" parameter: number required`);
};
const list = (v: unknown, param = "list"): unknown[] => {
  const x = v instanceof Mark ? v.v : v;
  if (Array.isArray(x)) return x;
  throw new Error(`Invalid value for "${param}" parameter: list of any single type required`);
};
const map = (v: unknown, param = "map"): Record<string, unknown> => {
  const x = v instanceof Mark ? v.v : v;
  if (isObject(x)) return x;
  throw new Error(`Invalid value for "${param}" parameter: map of any single type required`);
};
const sortedKeys = (o: Record<string, unknown>) => Object.keys(o).sort();
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));

function jsonEncode(v: unknown): string {
  return JSON.stringify(canonical(v));
}

function toRegex(pattern: string): RegExp {
  try {
    return new RegExp(pattern.replace(/\(\?P</g, "(?<"));
  } catch {
    throw new Error(`invalid regular expression pattern: ${pattern}`);
  }
}

function regexResult(m: RegExpExecArray): unknown {
  if (m.groups) return { ...m.groups };
  if (m.length > 1) return m.slice(1).map((x) => x ?? "");
  return m[0];
}

export const NOT_SIMULATED = ["md5", "sha1", "sha256", "sha512", "bcrypt", "filebase64", "filebase64sha256", "filemd5", "filesha256", "yamlencode", "yamldecode", "formatdate", "timeadd", "timecmp", "rsadecrypt", "templatestring", "base64gzip", "textencodebase64", "textdecodebase64", "uuidv5", "fileset", "transpose", "setproduct", "matchkeys", "plantimestamp", "csvdecode", "ephemeralasnull", "issensitive", "provider::"];

export const FUNCTIONS: Record<string, FnDef> = {
  abs: { min: 1, max: 1, f: ([n]) => Math.abs(num(n)) },
  ceil: { min: 1, max: 1, f: ([n]) => Math.ceil(num(n)) },
  floor: { min: 1, max: 1, f: ([n]) => Math.floor(num(n)) },
  max: { min: 1, f: (a) => Math.max(...a.map((x) => num(x))) },
  min: { min: 1, f: (a) => Math.min(...a.map((x) => num(x))) },
  pow: { min: 2, max: 2, f: ([a, b]) => num(a) ** num(b) },
  signum: { min: 1, max: 1, f: ([n]) => Math.sign(num(n)) },
  parseint: {
    min: 2,
    max: 2,
    f: ([s, base]) => {
      const n = parseInt(str(s), num(base));
      if (Number.isNaN(n)) throw new Error(`cannot parse "${str(s)}" as a base ${num(base)} integer`);
      return n;
    },
  },
  format: { min: 1, f: ([f, ...rest]) => tfFormat(str(f, "format"), rest) },
  formatlist: {
    min: 1,
    f: ([f, ...rest]) => {
      const lists = rest.filter(Array.isArray) as unknown[][];
      const n = lists.length ? lists[0].length : 1;
      if (lists.some((l) => l.length !== n)) throw new Error("all list arguments must have the same length");
      return Array.from({ length: n }, (_, i) => tfFormat(str(f, "format"), rest.map((r) => (Array.isArray(r) ? r[i] : r))));
    },
  },
  join: { min: 2, f: ([sep, ...lists]) => lists.flatMap((l) => list(l)).map((x) => str(x)).join(str(sep, "separator")) },
  split: { min: 2, max: 2, f: ([sep, s]) => (str(s) === "" ? [] : str(s).split(str(sep, "separator"))) },
  lower: { min: 1, max: 1, f: ([s]) => str(s).toLowerCase() },
  upper: { min: 1, max: 1, f: ([s]) => str(s).toUpperCase() },
  title: { min: 1, max: 1, f: ([s]) => str(s).replace(/(^|[^A-Za-z0-9])([a-z])/g, (_, a: string, b: string) => a + b.toUpperCase()) },
  replace: {
    min: 3,
    max: 3,
    f: ([s, sub, rep]) => {
      const pattern = str(sub, "substr");
      if (pattern.length > 1 && pattern.startsWith("/") && pattern.endsWith("/")) return str(s).replace(new RegExp(toRegex(pattern.slice(1, -1)).source, "g"), str(rep, "replace").replace(/\$\{(\w+)\}/g, "$<$1>"));
      return str(s).split(pattern).join(str(rep, "replace"));
    },
  },
  trim: { min: 2, max: 2, f: ([s, cut]) => str(s).replace(new RegExp(`^[${str(cut).replace(/[\]\\^-]/g, "\\$&")}]+|[${str(cut).replace(/[\]\\^-]/g, "\\$&")}]+$`, "g"), "") },
  trimprefix: { min: 2, max: 2, f: ([s, p]) => (str(s).startsWith(str(p)) ? str(s).slice(str(p).length) : str(s)) },
  trimsuffix: { min: 2, max: 2, f: ([s, p]) => (str(p) && str(s).endsWith(str(p)) ? str(s).slice(0, -str(p).length) : str(s)) },
  trimspace: { min: 1, max: 1, f: ([s]) => str(s).trim() },
  chomp: { min: 1, max: 1, f: ([s]) => str(s).replace(/(\r?\n)+$/, "") },
  indent: { min: 2, max: 2, f: ([n, s]) => str(s).split("\n").map((l, i) => (i === 0 ? l : " ".repeat(num(n)) + l)).join("\n") },
  strrev: { min: 1, max: 1, f: ([s]) => [...str(s)].reverse().join("") },
  substr: {
    min: 3,
    max: 3,
    f: ([s, off, len]) => {
      const chars = [...str(s)];
      let o = num(off);
      if (o < 0) o = Math.max(0, chars.length + o);
      const l = num(len);
      return chars.slice(o, l < 0 ? undefined : o + l).join("");
    },
  },
  startswith: { min: 2, max: 2, f: ([s, p]) => str(s).startsWith(str(p)) },
  endswith: { min: 2, max: 2, f: ([s, p]) => str(s).endsWith(str(p)) },
  strcontains: { min: 2, max: 2, f: ([s, p]) => str(s).includes(str(p)) },
  regex: {
    min: 2,
    max: 2,
    f: ([pattern, s]) => {
      const m = toRegex(str(pattern, "pattern")).exec(str(s, "string"));
      if (!m) throw new Error("pattern did not match any part of the given string");
      return regexResult(m);
    },
  },
  regexall: {
    min: 2,
    max: 2,
    f: ([pattern, s]) => {
      const re = new RegExp(toRegex(str(pattern, "pattern")).source, "g");
      return [...str(s, "string").matchAll(re)].map((m) => regexResult(m as RegExpExecArray));
    },
  },
  contains: { min: 2, max: 2, f: ([l, v]) => list(l).some((x) => deepEqual(x, v)) },
  index: {
    min: 2,
    max: 2,
    f: ([l, v]) => {
      const i = list(l).findIndex((x) => deepEqual(x, v));
      if (i < 0) throw new Error("item not found");
      return i;
    },
  },
  sort: { min: 1, max: 1, f: ([l]) => list(l).map((x) => str(x)).sort() },
  sum: {
    min: 1,
    max: 1,
    f: ([l]) => {
      const items = list(l);
      if (!items.length) throw new Error("cannot sum an empty list");
      return items.reduce<number>((a, x) => a + num(x), 0);
    },
  },
  range: {
    min: 1,
    max: 3,
    f: (a) => {
      const [start, limit, step] = a.length === 1 ? [0, num(a[0]), 1] : [num(a[0]), num(a[1]), a.length === 3 ? num(a[2]) : num(a[0]) <= num(a[1]) ? 1 : -1];
      if (step === 0) throw new Error("step must not be zero");
      const out: number[] = [];
      for (let i = start; step > 0 ? i < limit : i > limit; i += step) {
        out.push(i);
        if (out.length > 1024) throw new Error("more than 1024 values were generated; either decrease the difference between start and end or use a smaller step");
      }
      return out;
    },
  },
  alltrue: { min: 1, max: 1, f: ([l]) => list(l).every((x) => x === true || x === "true") },
  anytrue: { min: 1, max: 1, f: ([l]) => list(l).some((x) => x === true || x === "true") },
  chunklist: {
    min: 2,
    max: 2,
    structural: true,
    f: ([l, n]) => {
      const items = list(l);
      const size = num(strip(n), "size");
      if (size <= 0) return [items];
      const out: unknown[][] = [];
      for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
      return out;
    },
  },
  compact: { min: 1, max: 1, f: ([l]) => list(l).filter((x) => x !== null && x !== "") },
  base64encode: { min: 1, max: 1, f: ([s]) => b64(str(s)) },
  base64decode: {
    min: 1,
    max: 1,
    f: ([s]) => {
      try {
        return unb64(str(s));
      } catch {
        throw new Error("failed to decode base64 data");
      }
    },
  },
  jsonencode: { min: 1, max: 1, f: ([v]) => jsonEncode(v) },
  jsondecode: {
    min: 1,
    max: 1,
    f: ([s]) => {
      try {
        return JSON.parse(str(s)) as unknown;
      } catch (e) {
        throw new Error(`invalid JSON: ${(e as Error).message}`);
      }
    },
  },
  urlencode: { min: 1, max: 1, f: ([s]) => encodeURIComponent(str(s)).replace(/%20/g, "+") },
  cidrhost: { min: 2, max: 2, f: ([p, n]) => cidrhost(str(p, "prefix"), num(n, "hostnum")) },
  cidrnetmask: {
    min: 1,
    max: 1,
    f: ([p]) => {
      const { bits } = parseCidr(str(p, "prefix"));
      return intToIp(bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0);
    },
  },
  cidrsubnet: { min: 3, max: 3, f: ([p, nb, nn]) => cidrsubnet(str(p, "prefix"), num(nb, "newbits"), num(nn, "netnum")) },
  cidrsubnets: {
    min: 2,
    f: ([p, ...bits]) => {
      const { base, bits: plen } = parseCidr(str(p, "prefix"));
      let cursor = base;
      return bits.map((b) => {
        const len = plen + num(b, "newbits");
        if (len > 32) throw new Error(`would extend prefix to ${len} bits, which is too long for an IPv4 address`);
        const size = 2 ** (32 - len);
        cursor = Math.ceil(cursor / size) * size;
        const out = `${intToIp(cursor >>> 0)}/${len}`;
        cursor += size;
        if (cursor > base + 2 ** (32 - plen)) throw new Error(`not enough remaining address space for a subnet with a prefix of ${len} bits after ${out}`);
        return out;
      });
    },
  },
  tostring: {
    min: 1,
    max: 1,
    f: ([v]) => {
      if (v === null) return null;
      if (typeof v === "object") throw new Error(`Invalid value for "v" parameter: cannot convert ${typeName(v)} to string`);
      return asString(v);
    },
  },
  tonumber: {
    min: 1,
    max: 1,
    f: ([v]) => {
      if (v === null) return null;
      if (typeof v === "number") return v;
      if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
      throw new Error(`Invalid value for "v" parameter: cannot convert "${String(v)}" to number; given string must be a decimal representation of a number`);
    },
  },
  tobool: {
    min: 1,
    max: 1,
    f: ([v]) => {
      if (v === null || typeof v === "boolean") return v;
      if (v === "true" || v === "false") return v === "true";
      throw new Error(`Invalid value for "v" parameter: cannot convert "${String(v)}" to bool; only the strings "true" or "false" are allowed`);
    },
  },
  timestamp: { min: 0, max: 0, f: (_a, host) => unknownValue(host.now().toISOString().replace(/\.\d+Z$/, "Z")) },
  uuid: {
    min: 0,
    max: 0,
    f: (_a, host) => {
      const h = Array.from({ length: 32 }, () => Math.floor(host.random() * 16).toString(16));
      h[12] = "4";
      return unknownValue(`${h.slice(0, 8).join("")}-${h.slice(8, 12).join("")}-${h.slice(12, 16).join("")}-${h.slice(16, 20).join("")}-${h.slice(20).join("")}`);
    },
  },
  file: {
    min: 1,
    max: 1,
    f: ([p], host) => {
      const content = host.readFile(str(p, "path"));
      if (content === null) throw new Error(`Invalid value for "path" parameter: no file exists at "${str(p)}"; this function works only with files that are distributed as part of the configuration source code (in the lab, files in C:\\Lab)`);
      return content;
    },
  },
  fileexists: { min: 1, max: 1, f: ([p], host) => host.readFile(str(p, "path")) !== null },
  basename: { min: 1, max: 1, f: ([p]) => str(p, "path").split(/[\\/]/).pop() ?? "" },
  dirname: { min: 1, max: 1, f: ([p]) => str(p, "path").split(/[\\/]/).slice(0, -1).join("/") || "." },
  abspath: { min: 1, max: 1, f: ([p]) => `C:/Lab/${str(p, "path").replace(/^\.\//, "")}` },
  // ---------------------------------------------------- structural functions
  length: {
    min: 1,
    max: 1,
    structural: true,
    f: ([v]) => {
      if (typeof v === "string") return [...v].length;
      if (Array.isArray(v)) return v.length;
      if (isObject(v)) return Object.keys(v).length;
      if (v === null) throw new Error('Invalid value for "value" parameter: argument must not be null');
      throw new Error(`Invalid value for "value" parameter: collection must be a list, a map or a tuple`);
    },
  },
  keys: { min: 1, max: 1, structural: true, f: ([m]) => sortedKeys(map(m, "inputMap")) },
  values: {
    min: 1,
    max: 1,
    structural: true,
    f: ([m]) => {
      const o = map(m, "mapping");
      return sortedKeys(o).map((k) => o[k]);
    },
  },
  lookup: {
    min: 2,
    max: 3,
    structural: true,
    f: (a) => {
      const o = map(a[0], "inputMap");
      const k = str(strip(a[1]), "key");
      if (k in o) return o[k];
      if (a.length === 3) return a[2];
      throw new Error(`the given object has no attribute "${k}"`);
    },
  },
  element: {
    min: 2,
    max: 2,
    structural: true,
    f: ([l, i]) => {
      const items = list(l);
      if (!items.length) throw new Error("cannot use element function with an empty list");
      const n = num(strip(i), "index");
      if (n < 0) throw new Error("cannot use element function with a negative index");
      return items[Math.floor(n) % items.length];
    },
  },
  slice: {
    min: 3,
    max: 3,
    structural: true,
    f: ([l, s, e]) => {
      const items = list(l);
      const a = num(strip(s), "start_index");
      const b = num(strip(e), "end_index");
      if (a < 0 || b > items.length || a > b) throw new Error(`Invalid value for "end_index" parameter: end index must not be greater than the length of the list`);
      return items.slice(a, b);
    },
  },
  concat: { min: 1, structural: true, f: (a) => a.flatMap((l) => list(l, "seqs")) },
  flatten: {
    min: 1,
    max: 1,
    structural: true,
    f: ([l]) => {
      const out: unknown[] = [];
      const walk = (x: unknown) => (Array.isArray(x) ? x.forEach(walk) : out.push(x));
      list(l).forEach(walk);
      return out;
    },
  },
  distinct: {
    min: 1,
    max: 1,
    structural: true,
    f: ([l]) => {
      const seen = new Set<string>();
      return list(l).filter((x) => {
        const k = JSON.stringify(strip(x));
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    },
  },
  reverse: { min: 1, max: 1, structural: true, f: ([l]) => [...list(l)].reverse() },
  merge: {
    min: 0,
    structural: true,
    f: (a) => {
      const out: Record<string, unknown> = {};
      for (const m of a) if (m !== null) Object.assign(out, map(m, "maps"));
      return out;
    },
  },
  zipmap: {
    min: 2,
    max: 2,
    structural: true,
    f: ([k, v]) => {
      const ks = list(k, "keys");
      const vs = list(v, "values");
      if (ks.length !== vs.length) throw new Error(`number of keys (${ks.length}) does not match number of values (${vs.length})`);
      return Object.fromEntries(ks.map((x, i) => [str(strip(x)), vs[i]]));
    },
  },
  one: {
    min: 1,
    max: 1,
    structural: true,
    f: ([l]) => {
      const items = list(l);
      if (items.length > 1) throw new Error("must be a list, set, or tuple value with either zero or one elements");
      return items[0] ?? null;
    },
  },
  tolist: { min: 1, max: 1, structural: true, f: ([l]) => (l === null ? null : [...list(l)]) },
  toset: { min: 1, max: 1, structural: true, f: ([l]) => (l === null ? null : asSet(list(l))) },
  tomap: { min: 1, max: 1, structural: true, f: ([m]) => (m === null ? null : { ...map(m) }) },
  setunion: { min: 1, structural: true, f: (a) => asSet(a.flatMap((l) => list(l, "first_set"))) },
  setintersection: {
    min: 1,
    structural: true,
    f: ([first, ...rest]) => asSet(list(first, "first_set").filter((x) => rest.every((r) => list(r, "other_sets").some((y) => deepEqual(x, y))))),
  },
  setsubtract: { min: 2, max: 2, structural: true, f: ([a, b]) => asSet(list(a, "a").filter((x) => !list(b, "b").some((y) => deepEqual(x, y)))) },
  coalesce: {
    min: 1,
    structural: true,
    f: (a) => {
      const found = a.find((x) => strip(x) !== null && strip(x) !== "");
      if (found === undefined) throw new Error("no non-null, non-empty-string arguments");
      return found;
    },
  },
  coalescelist: { min: 1, structural: true, f: (a) => a.find((l) => Array.isArray(strip(l)) && (strip(l) as unknown[]).length > 0) ?? [] },
  sensitive: { min: 1, max: 1, structural: true, f: ([v]) => sensitiveValue(v) },
  nonsensitive: {
    min: 1,
    max: 1,
    structural: true,
    f: ([v]) => (v instanceof Mark ? (v.unknown ? new Mark(v.v, true, false) : v.v) : v),
  },
};

// ----------------------------------------------------------------- evaluation
export interface Scope {
  root(name: string, line: number): unknown;
  host: FnHost;
}

export class Evaluator {
  private frames: Record<string, unknown>[] = [];
  /** Line of the innermost expression with a position (for diagnostics). */
  line = 0;

  constructor(private readonly scope: Scope) {}

  /** Evaluate with extra symbols in scope (the iterator of a dynamic block). */
  withFrame<T>(frame: Record<string, unknown>, fn: () => T): T {
    this.frames.push(frame);
    try {
      return fn();
    } finally {
      this.frames.pop();
    }
  }

  /** Evaluate an expression used as a value (a bare resource type or namespace is an error). */
  value(e: HExpr): unknown {
    const v = this.eval(e);
    if (v instanceof Lazy) {
      if (v.what === "var" || v.what === "local" || v.what === "data" || v.what.startsWith("data.")) throw new TfDiag("Invalid reference", `The "${v.what}" object must be followed by an attribute name, for example ${v.what === "var" ? "var.location" : v.what === "local" ? "local.tags" : "data.azurerm_client_config.current"}.`);
      throw new TfDiag("Invalid reference", "A reference to a resource type must be followed by at least one attribute access, specifying the resource name. (If you meant a literal string, put it in quotes.)");
    }
    return v;
  }

  eval(e: HExpr): unknown {
    switch (e.k) {
      case "lit":
        return e.v;
      case "tpl": {
        let f = NONE;
        let s = "";
        for (const part of e.parts) {
          if (typeof part === "string") {
            s += part;
            continue;
          }
          const t = top(this.value(part));
          f = or(f, t.flags);
          const inner = flagsOf(t.value);
          f = or(f, inner);
          const plain = strip(t.value);
          if (f.unknown && (plain === null || plain === undefined)) continue;
          s += asString(plain, "expression result");
        }
        return wrap(s, f);
      }
      case "var": {
        this.line = e.line || this.line;
        for (let i = this.frames.length - 1; i >= 0; i--) if (e.name in this.frames[i]) return this.frames[i][e.name];
        return this.scope.root(e.name, e.line);
      }
      case "attr":
        this.line = e.line || this.line;
        return this.getAttr(this.eval(e.e), e.name, e.line);
      case "index":
        return this.getIndex(this.eval(e.e), this.value(e.i));
      case "splat": {
        const t = top(this.eval(e.e));
        const base = t.value;
        const items = base === null ? [] : Array.isArray(base) ? base : isObject(base) && !e.rest.length ? Object.values(base) : [base];
        return wrap(
          items.map((item) => e.rest.reduce<unknown>((acc, name) => this.getAttr(acc, name, this.line), item)),
          t.flags,
        );
      }
      case "list":
        return e.items.map((x) => this.value(x));
      case "map": {
        const o: Record<string, unknown> = {};
        for (const en of e.entries) {
          const k = top(this.value(en.key));
          if (k.flags.unknown) throw new TfDiag("Invalid object key", "The key of an object must be known during planning; this key depends on a value that is only known after apply.");
          if (k.value === null || typeof k.value === "object") throw new TfDiag("Invalid object key", "An object key must be a string.");
          o[asString(k.value)] = this.value(en.value);
        }
        return o;
      }
      case "un": {
        const t = top(this.value(e.e));
        const v = strip(t.value);
        return wrap(e.op === "!" ? !asBool(v, "the operand") : -asNumber(v, "the operand"), or(t.flags, flagsOf(t.value)));
      }
      case "bin":
        return this.binary(e.op, e.l, e.r);
      case "cond": {
        const c = top(this.value(e.c));
        const cv = strip(c.value);
        if (typeof cv !== "boolean") throw new TfDiag("Incorrect condition type", "The condition expression must be of type bool.");
        const r = cv ? this.value(e.t) : this.value(e.f);
        return c.flags.unknown || c.flags.sensitive ? wrap(r, c.flags) : r;
      }
      case "call":
        this.line = e.line || this.line;
        return this.call(e.name, e.args);
      case "for":
        return this.forExpr(e);
    }
  }

  getAttr(base: unknown, name: string, line: number): unknown {
    if (base instanceof Lazy) return base.get(name, line);
    const t = top(base);
    const v = t.value;
    if (v === null || v === undefined) {
      if (t.flags.unknown) return t.flags.sensitive ? new Mark(null, true, true) : unknownValue(null);
      throw new TfDiag("Attempt to get attribute from null value", "This value is null, so it does not have any attributes.");
    }
    if (v instanceof Lazy) return wrap(v.get(name, line), t.flags);
    const resourceOwner = (v as { tfResource?: { key: string; mode: string } }).tfResource;
    if (resourceOwner && !(isObject(v) && name in v)) throw new TfDiag("Missing resource instance key", `Because ${resourceOwner.key} has "${resourceOwner.mode}" set, its attributes must be accessed on specific instances.\n\nFor example, to correlate with indices of a referring resource, use:\n    ${resourceOwner.key}[${resourceOwner.mode === "count" ? "count.index" : "each.key"}]`);
    if (isObject(v)) {
      if (!(name in v)) {
        if (t.flags.unknown) return wrap(null, t.flags);
        throw new TfDiag("Unsupported attribute", `This object does not have an attribute named "${name}".${didYouMean(name, Object.keys(v))}`);
      }
      return wrap(v[name], t.flags);
    }
    const owner = (v as { tfResource?: { key: string; mode: string } }).tfResource;
    if (owner) throw new TfDiag("Missing resource instance key", `Because ${owner.key} has "${owner.mode}" set, its attributes must be accessed on specific instances.\n\nFor example, to correlate with indices of a referring resource, use:\n    ${owner.key}[${owner.mode === "count" ? "count.index" : "each.key"}]`);
    if (Array.isArray(v)) throw new TfDiag("Unsupported attribute", `Can't access attributes on a list of objects. Did you mean to access attribute "${name}" for a specific element of the list, or across all elements of the list (with [*])?`);
    throw new TfDiag("Unsupported attribute", `Can't access attributes on a primitive-typed value (${typeName(v)}).`);
  }

  getIndex(base: unknown, idx: unknown): unknown {
    const k = top(idx);
    const key = strip(k.value);
    if (base instanceof Lazy) return base.get(asString(key), this.line);
    const t = top(base);
    const v = t.value;
    const flags = or(t.flags, k.flags);
    if (v === null || v === undefined) {
      if (t.flags.unknown) return wrap(null, flags);
      throw new TfDiag("Attempt to index null value", "This value is null, so it does not have any indices.");
    }
    if (Array.isArray(v)) {
      const n = asNumber(key, "the index");
      if (!Number.isInteger(n) || n < 0 || n >= v.length) {
        if (k.flags.unknown) return wrap(null, flags);
        throw new TfDiag("Invalid index", `The given key does not identify an element in this collection value: ${n >= v.length ? "the given index is greater than or equal to the length of the collection" : "a negative number is not a valid index for a sequence"}.`);
      }
      return wrap(v[n], flags);
    }
    if (isObject(v)) {
      const s = asString(key);
      if (!(s in v)) throw new TfDiag("Invalid index", `The given key does not identify an element in this collection value.${didYouMean(s, Object.keys(v))}`);
      return wrap(v[s], flags);
    }
    throw new TfDiag("Invalid index", `This value does not have any indices (it is a ${typeName(v)}).`);
  }

  private binary(op: string, le: HExpr, re: HExpr): unknown {
    if (op === "&&" || op === "||") {
      const l = top(this.value(le));
      const lv = asBool(strip(l.value), "left operand");
      if (!l.flags.unknown && ((op === "&&" && !lv) || (op === "||" && lv))) return wrap(lv, l.flags);
      const r = top(this.value(re));
      return wrap(asBool(strip(r.value), "right operand"), or(l.flags, r.flags));
    }
    const l = this.value(le);
    const r = this.value(re);
    const f = or(flagsOf(l), flagsOf(r));
    const a = strip(l);
    const b = strip(r);
    switch (op) {
      case "==":
        return wrap(deepEqual(a, b), f);
      case "!=":
        return wrap(!deepEqual(a, b), f);
    }
    const x = asNumber(a, "left operand");
    const y = asNumber(b, "right operand");
    switch (op) {
      case "+":
        return wrap(x + y, f);
      case "-":
        return wrap(x - y, f);
      case "*":
        return wrap(x * y, f);
      case "/":
        if (y === 0 && !f.unknown) throw new TfDiag("Operation failed", "Error during operation: can't divide by zero.");
        return wrap(x / y, f);
      case "%":
        return wrap(x % y, f);
      case "<":
        return wrap(x < y, f);
      case ">":
        return wrap(x > y, f);
      case "<=":
        return wrap(x <= y, f);
      case ">=":
        return wrap(x >= y, f);
    }
    throw new TfDiag("Invalid operator", `The operator ${op} isn't supported.`);
  }

  private call(name: string, argExprs: HExpr[]): unknown {
    if (name === "try") {
      for (const a of argExprs) {
        try {
          return this.value(a);
        } catch (error) {
          if (!(error instanceof TfDiag)) throw error;
        }
      }
      throw new TfDiag("Error in function call", 'Call to function "try" failed: no expression succeeded.');
    }
    if (name === "can") {
      if (argExprs.length !== 1) throw new TfDiag("Invalid function argument", 'Function "can" expects 1 argument.');
      try {
        const v = this.value(argExprs[0]);
        return flagsOf(v).unknown ? unknownValue(true) : true;
      } catch (error) {
        if (!(error instanceof TfDiag)) throw error;
        return false;
      }
    }
    if (name === "templatefile") {
      const [pathE, varsE] = argExprs;
      if (!pathE || !varsE) throw new TfDiag("Not enough function arguments", 'Function "templatefile" expects 2 arguments: path and vars.');
      const path = asString(strip(this.value(pathE)));
      const content = this.scope.host.readFile(path);
      if (content === null) throw new TfDiag("Invalid function argument", `Invalid value for "path" parameter: no file exists at "${path}".`);
      const vars = this.value(varsE);
      const vt = top(vars);
      if (!isObject(vt.value)) throw new TfDiag("Invalid function argument", 'Invalid value for "vars" parameter: map of any single type required.');
      const tplVars = vt.value;
      const inner = new Evaluator({
        host: this.scope.host,
        root: (n) => {
          if (n in tplVars) return tplVars[n];
          throw new TfDiag("Invalid function argument", `Invalid value for "path" parameter: vars map does not contain key "${n}", referenced at ${path}.`);
        },
      });
      return wrap(inner.value(parseTemplate(content, path)), vt.flags);
    }
    if (NOT_SIMULATED.includes(name)) throw new TfDiag("Function not simulated", `The function "${name}" exists in Terraform but isn't simulated in the lab.`);
    const def = FUNCTIONS[name];
    if (!def) throw new TfDiag("Call to unknown function", `There is no function named "${name}".${didYouMean(name, Object.keys(FUNCTIONS))}`);
    if (argExprs.length < def.min) throw new TfDiag("Not enough function arguments", `Function "${name}" expects at least ${def.min} argument${def.min === 1 ? "" : "s"}, but ${argExprs.length} ${argExprs.length === 1 ? "was" : "were"} given.`);
    if (def.max !== undefined && argExprs.length > def.max) throw new TfDiag("Too many function arguments", `Function "${name}" expects only ${def.max} argument${def.max === 1 ? "" : "s"}.`);
    const args = argExprs.map((a) => this.value(a));
    try {
      if (def.structural) {
        const f = args.reduce<Flags>((acc, a) => or(acc, top(a).flags), NONE);
        return wrap(def.f(args.map((a) => top(a).value), this.scope.host), f);
      }
      const f = args.reduce<Flags>((acc, a) => or(acc, flagsOf(a)), NONE);
      const result = def.f(args.map(strip), this.scope.host);
      return wrap(result, f);
    } catch (error) {
      if (error instanceof TfDiag) throw error;
      const msg = (error as Error).message;
      if (/^Invalid value for "/.test(msg)) throw new TfDiag("Invalid function argument", `${msg}.`);
      throw new TfDiag("Error in function call", `Call to function "${name}" failed: ${msg}.`);
    }
  }

  private forExpr(e: Extract<HExpr, { k: "for" }>): unknown {
    const src = top(this.value(e.source));
    const coll = src.value;
    let entries: [unknown, unknown][];
    if (Array.isArray(coll)) entries = coll.map((v, i) => [isSet(coll) ? v : i, v]);
    else if (isObject(coll)) entries = Object.keys(coll).sort().map((k) => [k, coll[k]]);
    else if (coll === null && src.flags.unknown) return wrap(e.map ? {} : [], src.flags);
    else throw new TfDiag("Iteration over non-iterable value", `A value of type ${typeName(coll)} cannot be used as the collection in a 'for' expression.`);
    const outList: unknown[] = [];
    const outMap: Record<string, unknown> = {};
    for (const [k, v] of entries) {
      const frame: Record<string, unknown> = { [e.value]: v };
      if (e.key) frame[e.key] = k;
      this.frames.push(frame);
      try {
        if (e.cond) {
          const c = strip(this.value(e.cond));
          if (typeof c !== "boolean") throw new TfDiag("Invalid 'for' condition", "The 'if' clause value is invalid: a bool is required.");
          if (!c) continue;
        }
        if (e.map && e.keyExpr) {
          const key = asString(strip(this.value(e.keyExpr)));
          if (key in outMap) throw new TfDiag("Duplicate object key", `Two different items produced the key "${key}" in this 'for' expression. If duplicates are expected, use the ellipsis (...) after the value expression to enable grouping by key (not supported in the lab).`);
          outMap[key] = this.value(e.body);
        } else outList.push(this.value(e.body));
      } finally {
        this.frames.pop();
      }
    }
    return wrap(e.map ? outMap : outList, src.flags);
  }
}

/** Every root reference in an expression (var.x, local.y, azurerm_x.y, data.t.n), for validation and dependencies. */
export function references(e: HExpr, out: { root: string; parts: string[]; line: number }[] = [], bound: Set<string> = new Set()): { root: string; parts: string[]; line: number }[] {
  const chain = (x: HExpr): { root: string; parts: string[]; line: number } | null => {
    if (x.k === "var") return bound.has(x.name) ? null : { root: x.name, parts: [], line: x.line };
    if (x.k === "attr") {
      const c = chain(x.e);
      return c ? { ...c, parts: [...c.parts, x.name] } : null;
    }
    if (x.k === "index") {
      const c = chain(x.e);
      return c ? { ...c, parts: [...c.parts, "[]"] } : null;
    }
    if (x.k === "splat") {
      const c = chain(x.e);
      return c ? { ...c, parts: [...c.parts, "[*]"] } : null;
    }
    return null;
  };
  const visit = (x: HExpr, b: Set<string>) => {
    const c = x.k === "var" || x.k === "attr" || x.k === "index" || x.k === "splat" ? chain(x) : null;
    if (c && !b.has(c.root)) out.push(c);
    if (c) {
      // Index expressions inside a reference chain (azurerm_subnet.app[local.i].id) are references too.
      for (let y: HExpr = x; y.k === "attr" || y.k === "index" || y.k === "splat"; y = y.e) if (y.k === "index") visit(y.i, b);
      return;
    }
    switch (x.k) {
      case "tpl":
        x.parts.forEach((p) => typeof p !== "string" && visit(p, b));
        break;
      case "list":
        x.items.forEach((i) => visit(i, b));
        break;
      case "map":
        x.entries.forEach((en) => {
          visit(en.key, b);
          visit(en.value, b);
        });
        break;
      case "un":
        visit(x.e, b);
        break;
      case "bin":
        visit(x.l, b);
        visit(x.r, b);
        break;
      case "cond":
        visit(x.c, b);
        visit(x.t, b);
        visit(x.f, b);
        break;
      case "call":
        x.args.forEach((a) => visit(a, b));
        break;
      case "attr":
      case "splat":
        visit(x.e, b);
        break;
      case "index":
        visit(x.e, b);
        visit(x.i, b);
        break;
      case "for": {
        visit(x.source, b);
        const inner = new Set([...b, x.value, ...(x.key ? [x.key] : [])]);
        visit(x.body, inner);
        if (x.keyExpr) visit(x.keyExpr, inner);
        if (x.cond) visit(x.cond, inner);
        break;
      }
      default:
        break;
    }
  };
  visit(e, bound);
  return out;
}
