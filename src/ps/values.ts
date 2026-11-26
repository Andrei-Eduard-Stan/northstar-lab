// Runtime values and PowerShell conversion semantics (truthiness, string
// conversion, type casts, comparison) for the interpreter.

import type { ScriptBlockAst } from "./ast";

export const OBJECT_TYPE = "System.Management.Automation.PSCustomObject";

export class PSObject {
  private readonly props = new Map<string, { name: string; value: unknown }>();
  typeNames: string[];
  /** Properties shown by default formatting (others stay accessible). */
  displayProperties?: string[];
  /** Preferred view when formatting: "table" or "list". */
  view?: "table" | "list";
  toStringValue?: string;

  constructor(typeNames: string[] = [OBJECT_TYPE]) {
    this.typeNames = typeNames;
  }

  static from(record: Record<string, unknown>, typeNames?: string[], options: { display?: string[]; view?: "table" | "list"; toStringValue?: string } = {}): PSObject {
    const obj = new PSObject(typeNames ?? [OBJECT_TYPE]);
    for (const [k, v] of Object.entries(record)) obj.set(k, v);
    obj.displayProperties = options.display;
    obj.view = options.view;
    obj.toStringValue = options.toStringValue;
    return obj;
  }

  get(name: string): unknown {
    return this.props.get(name.toLowerCase())?.value;
  }

  has(name: string): boolean {
    return this.props.has(name.toLowerCase());
  }

  propertyName(name: string): string | undefined {
    return this.props.get(name.toLowerCase())?.name;
  }

  set(name: string, value: unknown): void {
    const key = name.toLowerCase();
    const existing = this.props.get(key);
    if (existing) existing.value = value;
    else this.props.set(key, { name, value });
  }

  delete(name: string): void {
    this.props.delete(name.toLowerCase());
  }

  names(): string[] {
    return [...this.props.values()].map((p) => p.name);
  }

  entries(): [string, unknown][] {
    return [...this.props.values()].map((p) => [p.name, p.value]);
  }

  clone(): PSObject {
    const copy = new PSObject([...this.typeNames]);
    for (const [k, v] of this.entries()) copy.set(k, v);
    copy.displayProperties = this.displayProperties;
    copy.view = this.view;
    copy.toStringValue = this.toStringValue;
    return copy;
  }
}

export class PSHashtable {
  private readonly map = new Map<string, { key: unknown; value: unknown }>();
  ordered: boolean;

  constructor(ordered = false) {
    this.ordered = ordered;
  }

  private keyOf(key: unknown): string {
    if (typeof key === "string") return `s:${key.toLowerCase()}`;
    if (typeof key === "number") return `n:${key}`;
    if (typeof key === "boolean") return `b:${key}`;
    if (key === null || key === undefined) throw new Error("Index operation failed; the array index evaluated to null.");
    return `o:${toStr(key)}`;
  }

  get(key: unknown): unknown {
    return this.map.get(this.keyOf(key))?.value;
  }

  has(key: unknown): boolean {
    return this.map.has(this.keyOf(key));
  }

  set(key: unknown, value: unknown): void {
    const k = this.keyOf(key);
    const existing = this.map.get(k);
    if (existing) existing.value = value;
    else this.map.set(k, { key, value });
  }

  add(key: unknown, value: unknown): void {
    if (this.has(key)) {
      throw new Error(`Item has already been added. Key in dictionary: '${toStr(key)}'  Key being added: '${toStr(key)}'`);
    }
    this.set(key, value);
  }

  delete(key: unknown): void {
    this.map.delete(this.keyOf(key));
  }

  clear(): void {
    this.map.clear();
  }

  keys(): unknown[] {
    return [...this.map.values()].map((e) => e.key);
  }

  values(): unknown[] {
    return [...this.map.values()].map((e) => e.value);
  }

  entries(): [unknown, unknown][] {
    return [...this.map.values()].map((e) => [e.key, e.value]);
  }

  get size(): number {
    return this.map.size;
  }

  clone(): PSHashtable {
    const copy = new PSHashtable(this.ordered);
    for (const [k, v] of this.entries()) copy.set(k, v);
    return copy;
  }
}

export class ScriptBlockValue {
  readonly ast: ScriptBlockAst;
  /** Module scope that functions defined in a module run in. */
  readonly moduleScope: unknown;
  constructor(ast: ScriptBlockAst, moduleScope?: unknown) {
    this.ast = ast;
    this.moduleScope = moduleScope;
  }
  get text(): string {
    const { start, end } = this.ast;
    const raw = this.ast.source.text.slice(start, end);
    return raw.startsWith("{") && raw.endsWith("}") ? raw.slice(1, -1) : raw;
  }
}

export class TypeValue {
  readonly name: string;
  readonly fullName: string;
  readonly isArray: boolean;
  constructor(name: string, fullName: string, isArray = false) {
    this.name = name;
    this.fullName = fullName;
    this.isArray = isArray;
  }
}

export class TimeSpanValue {
  readonly ms: number;
  constructor(ms: number) {
    this.ms = ms;
  }
  get days() {
    return Math.trunc(this.ms / 86_400_000);
  }
  get hours() {
    return Math.trunc((this.ms % 86_400_000) / 3_600_000);
  }
  get minutes() {
    return Math.trunc((this.ms % 3_600_000) / 60_000);
  }
  get seconds() {
    return Math.trunc((this.ms % 60_000) / 1000);
  }
  get milliseconds() {
    return Math.trunc(this.ms % 1000);
  }
  toString(): string {
    const sign = this.ms < 0 ? "-" : "";
    const abs = new TimeSpanValue(Math.abs(this.ms));
    const hms = `${String(abs.hours).padStart(2, "0")}:${String(abs.minutes).padStart(2, "0")}:${String(abs.seconds).padStart(2, "0")}`;
    const frac = abs.milliseconds ? `.${String(abs.milliseconds).padStart(3, "0")}0000` : "";
    return `${sign}${abs.days ? `${abs.days}.` : ""}${hms}${frac}`;
  }
}

/** Holds a password in memory only, for policy validation; it is never displayed or persisted. */
export class SecureStringValue {
  readonly #value: string;
  constructor(value: string) {
    this.#value = value;
  }
  get length(): number {
    return this.#value.length;
  }
  reveal(): string {
    return this.#value;
  }
}

export class SwitchValue {
  readonly isPresent: boolean;
  constructor(isPresent: boolean) {
    this.isPresent = isPresent;
  }
}

export class ListValue {
  items: unknown[];
  readonly typeName: string;
  constructor(items: unknown[] = [], typeName = "System.Collections.ArrayList") {
    this.items = items;
    this.typeName = typeName;
  }
}

export class FormattedText {
  readonly lines: string[];
  constructor(lines: string[]) {
    this.lines = lines;
  }
}

export interface ErrorPosition {
  scriptName: string | null;
  text: string;
  start: number;
  end: number;
}

export class ErrorRecordValue {
  message: string;
  category: string;
  errorId: string;
  exceptionType: string;
  exceptionTypes: string[];
  targetObject: unknown;
  commandName: string | null;
  position: ErrorPosition | null;
  reason: string;
  constructor(init: {
    message: string;
    category?: string;
    errorId?: string;
    exceptionType?: string;
    exceptionTypes?: string[];
    targetObject?: unknown;
    commandName?: string | null;
    position?: ErrorPosition | null;
  }) {
    this.message = init.message;
    this.category = init.category ?? "NotSpecified";
    this.exceptionType = init.exceptionType ?? "System.Management.Automation.RuntimeException";
    this.exceptionTypes = init.exceptionTypes ?? [this.exceptionType, "System.Management.Automation.RuntimeException", "System.SystemException", "System.Exception"];
    this.errorId = init.errorId ?? this.exceptionType.split(".").pop() ?? "RuntimeException";
    this.targetObject = init.targetObject ?? null;
    this.commandName = init.commandName ?? null;
    this.position = init.position ?? null;
    this.reason = this.exceptionType.split(".").pop() ?? "RuntimeException";
  }

  lineInfo(): { line: number; column: number; lineText: string } | null {
    if (!this.position) return null;
    const { text, start } = this.position;
    const before = text.slice(0, start);
    const line = before.split("\n").length;
    const lineStart = before.lastIndexOf("\n") + 1;
    let lineEnd = text.indexOf("\n", start);
    if (lineEnd < 0) lineEnd = text.length;
    return { line, column: start - lineStart + 1, lineText: text.slice(lineStart, lineEnd).replace(/\r$/, "") };
  }
}

// ------------------------------------------------------------ conversions
export function isEnumerable(value: unknown): value is unknown[] | ListValue {
  return Array.isArray(value) || value instanceof ListValue;
}

export function enumerate(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value instanceof ListValue) return value.items;
  return [value];
}

export function isNull(value: unknown): value is null | undefined {
  return value === null || value === undefined;
}

export function toBool(value: unknown): boolean {
  if (isNull(value)) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value.length > 0;
  if (value instanceof SwitchValue) return value.isPresent;
  if (isEnumerable(value)) {
    const items = enumerate(value);
    if (items.length === 0) return false;
    if (items.length === 1) return toBool(items[0]);
    return true;
  }
  return true;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function formatNumberInvariant(n: number): string {
  if (Number.isInteger(n)) return Math.abs(n) >= 1e21 ? n.toExponential().replace("e+", "E+") : String(n);
  if (!Number.isFinite(n)) return n > 0 ? "∞" : n < 0 ? "-∞" : "NaN";
  const s = Number(n.toPrecision(15)).toString();
  return s.replace("e+", "E+").replace("e-", "E-");
}

/** PowerShell's string conversion (invariant culture), used for interpolation and casts. */
export function toStr(value: unknown): string {
  if (isNull(value)) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return formatNumberInvariant(value);
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value instanceof Date) return formatDate(value, "MM/dd/yyyy HH:mm:ss");
  if (isEnumerable(value)) return enumerate(value).map(toStr).join(" ");
  if (value instanceof PSObject) {
    if (value.toStringValue !== undefined) return value.toStringValue;
    return `@{${value.entries().map(([k, v]) => `${k}=${toStr(v)}`).join("; ")}}`;
  }
  if (value instanceof PSHashtable) return value.ordered ? "System.Collections.Specialized.OrderedDictionary" : "System.Collections.Hashtable";
  if (value instanceof ScriptBlockValue) return value.text;
  if (value instanceof TypeValue) return value.fullName;
  if (value instanceof TimeSpanValue) return value.toString();
  if (value instanceof SecureStringValue) return "System.Security.SecureString";
  if (value instanceof SwitchValue) return value.isPresent ? "True" : "False";
  if (value instanceof ErrorRecordValue) return value.message;
  if (value instanceof FormattedText) return value.lines.join("\n");
  return String(value);
}

export function typeNameOf(value: unknown): string {
  if (isNull(value)) return "null";
  if (typeof value === "string") return "System.String";
  if (typeof value === "number") return Number.isInteger(value) && Math.abs(value) <= 2147483647 ? "System.Int32" : Number.isInteger(value) && Math.abs(value) < 2 ** 63 ? "System.Int64" : "System.Double";
  if (typeof value === "boolean") return "System.Boolean";
  if (Array.isArray(value)) return "System.Object[]";
  if (value instanceof Date) return "System.DateTime";
  if (value instanceof PSObject) return value.typeNames[0];
  if (value instanceof PSHashtable) return value.ordered ? "System.Collections.Specialized.OrderedDictionary" : "System.Collections.Hashtable";
  if (value instanceof ScriptBlockValue) return "System.Management.Automation.ScriptBlock";
  if (value instanceof TypeValue) return "System.RuntimeType";
  if (value instanceof TimeSpanValue) return "System.TimeSpan";
  if (value instanceof SecureStringValue) return "System.Security.SecureString";
  if (value instanceof SwitchValue) return "System.Management.Automation.SwitchParameter";
  if (value instanceof ListValue) return value.typeName;
  if (value instanceof ErrorRecordValue) return "System.Management.Automation.ErrorRecord";
  if (value instanceof FormattedText) return "Microsoft.PowerShell.Commands.Internal.Format.FormatEntryData";
  return "System.Object";
}

export class ConversionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversionError";
  }
}

function conversionFailure(value: unknown, typeLabel: string, detail?: string): never {
  const shown = isEnumerable(value) ? "System.Object[]" : toStr(value);
  throw new ConversionError(
    `Cannot convert value "${shown}" to type "${typeLabel}".${detail ? ` Error: "${detail}"` : ""}`,
  );
}

function bankersRound(n: number): number {
  const r = Math.round(n);
  return Math.abs(n % 1) === 0.5 ? (r % 2 === 0 ? r : r - 1) : r;
}

export function toNumber(value: unknown, integer = false, typeLabel = integer ? "System.Int32" : "System.Double"): number {
  if (isNull(value)) return 0;
  if (typeof value === "number") return integer ? bankersRound(value) : value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof SwitchValue) return value.isPresent ? 1 : 0;
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") return 0;
    let n: number;
    if (/^[+-]?0x[0-9a-f]+$/i.test(text)) n = parseInt(text, 16);
    else if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(text)) n = Number(text);
    else if (/^[+-]?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text) && !integer) n = Number(text.replace(/,/g, ""));
    else return conversionFailure(value, typeLabel, "Input string was not in a correct format.");
    return integer ? bankersRound(n) : n;
  }
  if (isEnumerable(value)) {
    const items = enumerate(value);
    if (items.length === 1) return toNumber(items[0], integer, typeLabel);
  }
  if (value instanceof TimeSpanValue) return value.ms;
  return conversionFailure(value, typeLabel);
}

export function parseDateText(text: string): Date | null {
  const t = text.trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(t);
  if (m) {
    if (m[8]) return new Date(t.replace(" ", "T"));
    return new Date(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), m[7] ? +m[7].slice(0, 3).padEnd(3, "0") : 0);
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
  if (m) return new Date(+m[3], +m[1] - 1, +m[2], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  m = /^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
  if (m) {
    const month = MONTHS.findIndex((name) => name.toLowerCase().startsWith(m?.[2].toLowerCase().slice(0, 3) ?? "~"));
    if (month >= 0) return new Date(+m[3], month, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  return null;
}

export function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string") {
    const d = parseDateText(value);
    if (d && !Number.isNaN(d.getTime())) return d;
    return conversionFailure(value, "System.DateTime", "String was not recognized as a valid DateTime.");
  }
  if (isEnumerable(value) && enumerate(value).length === 1) return toDate(enumerate(value)[0]);
  return conversionFailure(value, "System.DateTime");
}

export function parseTimeSpanText(text: string): TimeSpanValue | null {
  const m = /^(-)?(?:(\d+)\.)?(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/.exec(text.trim());
  if (m) {
    const ms = ((+(m[2] ?? 0) * 24 + +m[3]) * 60 + +m[4]) * 60_000 + +(m[5] ?? 0) * 1000 + (m[6] ? +m[6].slice(0, 3).padEnd(3, "0") : 0);
    return new TimeSpanValue(m[1] ? -ms : ms);
  }
  const d = /^(-)?(\d+)$/.exec(text.trim());
  if (d) return new TimeSpanValue((d[1] ? -1 : 1) * +d[2] * 86_400_000);
  return null;
}

/** Canonical names for the type accelerators the interpreter understands. */
const TYPE_ALIASES: Record<string, string> = {
  int: "System.Int32",
  int32: "System.Int32",
  "system.int32": "System.Int32",
  long: "System.Int64",
  int64: "System.Int64",
  "system.int64": "System.Int64",
  byte: "System.Byte",
  short: "System.Int16",
  int16: "System.Int16",
  uint32: "System.UInt32",
  double: "System.Double",
  "system.double": "System.Double",
  float: "System.Single",
  single: "System.Single",
  decimal: "System.Decimal",
  string: "System.String",
  "system.string": "System.String",
  char: "System.Char",
  bool: "System.Boolean",
  boolean: "System.Boolean",
  "system.boolean": "System.Boolean",
  switch: "System.Management.Automation.SwitchParameter",
  datetime: "System.DateTime",
  "system.datetime": "System.DateTime",
  timespan: "System.TimeSpan",
  "system.timespan": "System.TimeSpan",
  array: "System.Array",
  "system.array": "System.Array",
  object: "System.Object",
  "system.object": "System.Object",
  psobject: "System.Management.Automation.PSObject",
  pscustomobject: OBJECT_TYPE,
  hashtable: "System.Collections.Hashtable",
  "system.collections.hashtable": "System.Collections.Hashtable",
  ordered: "System.Collections.Specialized.OrderedDictionary",
  scriptblock: "System.Management.Automation.ScriptBlock",
  securestring: "System.Security.SecureString",
  "system.security.securestring": "System.Security.SecureString",
  void: "System.Void",
  regex: "System.Text.RegularExpressions.Regex",
  math: "System.Math",
  "system.math": "System.Math",
  guid: "System.Guid",
  "system.guid": "System.Guid",
  convert: "System.Convert",
  "system.convert": "System.Convert",
  environment: "System.Environment",
  "system.environment": "System.Environment",
  "system.io.path": "System.IO.Path",
  "io.path": "System.IO.Path",
  "system.collections.arraylist": "System.Collections.ArrayList",
  "collections.arraylist": "System.Collections.ArrayList",
  "system.collections.generic.list[string]": "System.Collections.Generic.List[string]",
  "system.collections.generic.list[object]": "System.Collections.Generic.List[object]",
  "system.collections.generic.list[psobject]": "System.Collections.Generic.List[psobject]",
  "collections.generic.list[string]": "System.Collections.Generic.List[string]",
  "collections.generic.list[object]": "System.Collections.Generic.List[object]",
  "system.management.automation.errorrecord": "System.Management.Automation.ErrorRecord",
  "management.automation.errorrecord": "System.Management.Automation.ErrorRecord",
  "microsoft.activedirectory.management.aduser": "NorthstarLab.ActiveDirectory.ADUser",
  "microsoft.activedirectory.management.adgroup": "NorthstarLab.ActiveDirectory.ADGroup",
  "microsoft.activedirectory.management.adcomputer": "NorthstarLab.ActiveDirectory.ADComputer",
  "microsoft.activedirectory.management.adobject": "NorthstarLab.ActiveDirectory.ADObject",
  "microsoft.activedirectory.management.adaccount": "NorthstarLab.ActiveDirectory.ADAccount",
  "microsoft.activedirectory.management.adprincipal": "NorthstarLab.ActiveDirectory.ADPrincipal",
  "microsoft.activedirectory.management.adorganizationalunit": "NorthstarLab.ActiveDirectory.ADOrganizationalUnit",
  datetimeoffset: "System.DateTime",
  "system.text.stringbuilder": "System.Text.StringBuilder",
};

export function resolveTypeName(name: string): string | null {
  const key = name.toLowerCase().replace(/^system\.(?=(int|string|double|boolean)$)/, "");
  return TYPE_ALIASES[key] ?? TYPE_ALIASES[name.toLowerCase()] ?? null;
}

export function typeValue(name: string, isArray = false): TypeValue {
  const full = resolveTypeName(name);
  if (!full) throw new ConversionError(`Unable to find type [${name}${isArray ? "[]" : ""}].`);
  return new TypeValue(name, isArray ? `${full}[]` : full, isArray);
}

export function convertTo(value: unknown, type: { name: string; isArray: boolean }): unknown {
  const full = resolveTypeName(type.name);
  if (!full) throw new ConversionError(`Unable to find type [${type.name}].`);
  if (type.isArray) {
    if (isNull(value)) return null;
    return enumerate(value).map((item) => convertTo(item, { name: type.name, isArray: false }));
  }
  switch (full) {
    case "System.Int32":
    case "System.Int64":
    case "System.Int16":
    case "System.Byte":
    case "System.UInt32":
      return toNumber(value, true, full);
    case "System.Double":
    case "System.Single":
    case "System.Decimal":
      return toNumber(value, false, full);
    case "System.String":
      return isNull(value) ? "" : toStr(value);
    case "System.Char": {
      if (typeof value === "number") return String.fromCharCode(value);
      const s = toStr(value);
      if (s.length !== 1) conversionFailure(value, "System.Char", "String must be exactly one character long.");
      return s;
    }
    case "System.Boolean":
      return toBool(value);
    case "System.Management.Automation.SwitchParameter":
      return new SwitchValue(toBool(value));
    case "System.DateTime":
      return isNull(value) ? null : toDate(value);
    case "System.TimeSpan": {
      if (value instanceof TimeSpanValue) return value;
      if (typeof value === "number") return new TimeSpanValue(value / 10_000);
      const ts = parseTimeSpanText(toStr(value));
      if (!ts) conversionFailure(value, "System.TimeSpan", "String was not recognized as a valid TimeSpan.");
      return ts;
    }
    case "System.Array":
      return isNull(value) ? null : [...enumerate(value)];
    case "System.Object":
    case "System.Management.Automation.PSObject":
      return value;
    case OBJECT_TYPE: {
      if (value instanceof PSHashtable) {
        const obj = new PSObject();
        for (const [k, v] of value.entries()) obj.set(toStr(k), v);
        return obj;
      }
      return value;
    }
    case "System.Collections.Hashtable":
      if (value instanceof PSHashtable) return value;
      if (isNull(value)) return null;
      return conversionFailure(value, "System.Collections.Hashtable");
    case "System.Management.Automation.ScriptBlock":
      if (value instanceof ScriptBlockValue) return value;
      return conversionFailure(value, "System.Management.Automation.ScriptBlock");
    case "System.Security.SecureString":
      if (value instanceof SecureStringValue) return value;
      return conversionFailure(value, "System.Security.SecureString");
    case "System.Void":
      return VOID;
    case "System.Collections.ArrayList":
    case "System.Collections.Generic.List[string]":
    case "System.Collections.Generic.List[object]":
    case "System.Collections.Generic.List[psobject]":
      return new ListValue(isNull(value) ? [] : [...enumerate(value)], full);
    case "System.Guid": {
      const s = toStr(value);
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s)) conversionFailure(value, "System.Guid", "Unrecognized Guid format.");
      return s.toLowerCase();
    }
    default:
      if (full.startsWith("NorthstarLab.")) {
        if (value instanceof PSObject && value.typeNames.some((t) => t.toLowerCase() === full.toLowerCase())) return value;
        if (typeof value === "string") return value;
        return conversionFailure(value, full);
      }
      return value;
  }
}

export const VOID = Symbol("void");

export function isInstanceOf(value: unknown, type: TypeValue): boolean {
  const full = type.fullName.replace(/\[\]$/, "");
  if (type.isArray) return Array.isArray(value);
  switch (full) {
    case "System.Object":
    case "System.Management.Automation.PSObject":
      return !isNull(value);
    case "System.Int32":
    case "System.Int64":
      return typeof value === "number" && Number.isInteger(value);
    case "System.Double":
    case "System.Single":
    case "System.Decimal":
      return typeof value === "number";
    case "System.String":
      return typeof value === "string";
    case "System.Boolean":
      return typeof value === "boolean";
    case "System.DateTime":
      return value instanceof Date;
    case "System.TimeSpan":
      return value instanceof TimeSpanValue;
    case "System.Array":
      return Array.isArray(value);
    case "System.Collections.Hashtable":
    case "System.Collections.Specialized.OrderedDictionary":
      return value instanceof PSHashtable;
    case OBJECT_TYPE:
      return value instanceof PSObject;
    case "System.Management.Automation.ScriptBlock":
      return value instanceof ScriptBlockValue;
    case "System.Security.SecureString":
      return value instanceof SecureStringValue;
    case "System.Management.Automation.ErrorRecord":
      return value instanceof ErrorRecordValue;
    default:
      if (value instanceof PSObject) return value.typeNames.some((t) => t.toLowerCase() === full.toLowerCase());
      if (value instanceof ListValue) return value.typeName.toLowerCase() === full.toLowerCase();
      return false;
  }
}

// ------------------------------------------------------------ comparison
function sameText(a: string, b: string, caseSensitive: boolean): boolean {
  return caseSensitive ? a === b : a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;
}

/** -eq semantics for scalars: the right operand is converted to the left operand's type. */
export function scalarEquals(left: unknown, right: unknown, caseSensitive = false): boolean {
  if (isNull(left)) return isNull(right);
  if (isNull(right)) return false;
  if (typeof left === "string") return sameText(left, toStr(right), caseSensitive);
  if (typeof left === "number") {
    if (typeof right === "number") return left === right;
    try {
      return left === toNumber(right);
    } catch {
      return false;
    }
  }
  if (typeof left === "boolean" || left instanceof SwitchValue) return toBool(left) === toBool(right);
  if (left instanceof Date) {
    try {
      return left.getTime() === toDate(right).getTime();
    } catch {
      return false;
    }
  }
  if (left instanceof TimeSpanValue && right instanceof TimeSpanValue) return left.ms === right.ms;
  if (left instanceof PSObject && typeof right === "string") return sameText(toStr(left), right, caseSensitive);
  return left === right;
}

/** Ordering for -gt/-lt and Sort-Object. Returns <0, 0, >0. */
export function compareScalars(left: unknown, right: unknown, caseSensitive = false): number {
  if (isNull(left) && isNull(right)) return 0;
  if (isNull(left)) return -1;
  if (isNull(right)) return 1;
  if (typeof left === "number") {
    const r = typeof right === "number" ? right : toNumber(right);
    return left === r ? 0 : left < r ? -1 : 1;
  }
  if (left instanceof Date) {
    const r = toDate(right).getTime();
    return left.getTime() === r ? 0 : left.getTime() < r ? -1 : 1;
  }
  if (left instanceof TimeSpanValue && right instanceof TimeSpanValue) return Math.sign(left.ms - right.ms);
  if (typeof left === "boolean") return Number(left) - Number(toBool(right));
  const a = toStr(left);
  const b = toStr(right);
  if (caseSensitive) return a === b ? 0 : a < b ? -1 : 1;
  return a.localeCompare(b, "en-GB", { sensitivity: "accent" });
}

// ----------------------------------------------------------- formatting
export const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** .NET-style custom and standard date format strings (en-GB culture). */
export function formatDate(date: Date, format: string): string {
  const standard: Record<string, string> = {
    d: "dd/MM/yyyy",
    D: "dd MMMM yyyy",
    t: "HH:mm",
    T: "HH:mm:ss",
    f: "dd MMMM yyyy HH:mm",
    F: "dd MMMM yyyy HH:mm:ss",
    g: "dd/MM/yyyy HH:mm",
    G: "dd/MM/yyyy HH:mm:ss",
    s: "yyyy'-'MM'-'dd'T'HH':'mm':'ss",
    u: "yyyy'-'MM'-'dd HH':'mm':'ss'Z'",
    M: "dd MMMM",
    m: "dd MMMM",
    Y: "MMMM yyyy",
    y: "MMMM yyyy",
  };
  if (format === "o" || format === "O") {
    const offset = -date.getTimezoneOffset();
    const sign = offset >= 0 ? "+" : "-";
    return `${formatDate(date, "yyyy'-'MM'-'dd'T'HH':'mm':'ss")}.${pad(date.getMilliseconds(), 3)}0000${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
  }
  const fmt = standard[format] ?? format;
  let out = "";
  for (let i = 0; i < fmt.length; ) {
    const c = fmt[i];
    if (c === "'" || c === '"') {
      const close = fmt.indexOf(c, i + 1);
      out += fmt.slice(i + 1, close < 0 ? fmt.length : close);
      i = close < 0 ? fmt.length : close + 1;
      continue;
    }
    if (c === "\\" && i + 1 < fmt.length) {
      out += fmt[i + 1];
      i += 2;
      continue;
    }
    let run = 1;
    while (fmt[i + run] === c) run += 1;
    const h = date.getHours();
    switch (c) {
      case "y":
        out += run <= 2 ? pad(date.getFullYear() % 100) : pad(date.getFullYear(), run);
        break;
      case "M":
        out += run >= 4 ? MONTHS[date.getMonth()] : run === 3 ? MONTHS[date.getMonth()].slice(0, 3) : run === 2 ? pad(date.getMonth() + 1) : String(date.getMonth() + 1);
        break;
      case "d":
        out += run >= 4 ? DAYS[date.getDay()] : run === 3 ? DAYS[date.getDay()].slice(0, 3) : run === 2 ? pad(date.getDate()) : String(date.getDate());
        break;
      case "H":
        out += run >= 2 ? pad(h) : String(h);
        break;
      case "h":
        out += run >= 2 ? pad(h % 12 || 12) : String(h % 12 || 12);
        break;
      case "m":
        out += run >= 2 ? pad(date.getMinutes()) : String(date.getMinutes());
        break;
      case "s":
        out += run >= 2 ? pad(date.getSeconds()) : String(date.getSeconds());
        break;
      case "f":
      case "F":
        out += pad(date.getMilliseconds(), 3).padEnd(run, "0").slice(0, run);
        break;
      case "t":
        out += run >= 2 ? (h < 12 ? "AM" : "PM") : h < 12 ? "A" : "P";
        break;
      case "z": {
        const offset = -date.getTimezoneOffset();
        const sign = offset >= 0 ? "+" : "-";
        out += run >= 3 ? `${sign}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}` : `${sign}${run === 2 ? pad(Math.floor(Math.abs(offset) / 60)) : Math.floor(Math.abs(offset) / 60)}`;
        break;
      }
      default:
        out += c.repeat(run);
    }
    i += run;
  }
  return out;
}

function groupThousands(intPart: string): string {
  return intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** .NET numeric format strings: N, F, D, P, X, C, E, G and simple custom patterns. */
export function formatNumber(n: number, format: string): string {
  const m = /^([NnFfDdPpXxCcEeGgRr])(\d*)$/.exec(format);
  if (m) {
    const kind = m[1].toUpperCase();
    const digits = m[2] === "" ? undefined : Number(m[2]);
    switch (kind) {
      case "N": {
        const fixed = Math.abs(n).toFixed(digits ?? 2);
        const [i, f] = fixed.split(".");
        return `${n < 0 ? "-" : ""}${groupThousands(i)}${f ? `.${f}` : ""}`;
      }
      case "F":
        return n.toFixed(digits ?? 2);
      case "D":
        return `${n < 0 ? "-" : ""}${String(Math.abs(Math.trunc(n))).padStart(digits ?? 0, "0")}`;
      case "P": {
        const fixed = Math.abs(n * 100).toFixed(digits ?? 2);
        const [i, f] = fixed.split(".");
        return `${n < 0 ? "-" : ""}${groupThousands(i)}${f ? `.${f}` : ""}%`;
      }
      case "X": {
        const hex = Math.trunc(n).toString(16).padStart(digits ?? 0, "0");
        return m[1] === "X" ? hex.toUpperCase() : hex;
      }
      case "C": {
        const fixed = Math.abs(n).toFixed(digits ?? 2);
        const [i, f] = fixed.split(".");
        return `${n < 0 ? "-" : ""}£${groupThousands(i)}${f ? `.${f}` : ""}`;
      }
      case "E":
        return n.toExponential(digits ?? 6).toUpperCase().replace(/E([+-])(\d)$/, "E$10$2");
      default:
        return formatNumberInvariant(n);
    }
  }
  if (/^[0#,.%]+$/.test(format)) {
    const percent = format.includes("%");
    const value = percent ? n * 100 : n;
    const [intPat, fracPat = ""] = format.replace(/%/g, "").split(".");
    const minFrac = (fracPat.match(/0/g) ?? []).length;
    const maxFrac = fracPat.length;
    let fixed = Math.abs(value).toFixed(maxFrac);
    if (maxFrac > minFrac) fixed = fixed.replace(new RegExp(`0{1,${maxFrac - minFrac}}$`), "").replace(/\.$/, "");
    const parts = fixed.split(".");
    const f = parts[1];
    let i = parts[0];
    const minInt = (intPat.match(/0/g) ?? []).length;
    i = i.padStart(minInt, "0");
    if (intPat.includes(",")) i = groupThousands(i);
    if (i === "" && minInt === 0) i = "";
    return `${value < 0 ? "-" : ""}${i}${f ? `.${f}` : ""}${percent ? "%" : ""}`;
  }
  return formatNumberInvariant(n);
}

/** .NET composite formatting for -f and [string]::Format. */
export function formatComposite(format: string, args: unknown[]): string {
  let out = "";
  for (let i = 0; i < format.length; i += 1) {
    const c = format[i];
    if (c === "{") {
      if (format[i + 1] === "{") {
        out += "{";
        i += 1;
        continue;
      }
      const close = format.indexOf("}", i);
      if (close < 0) throw new ConversionError("Error formatting a string: Input string was not in a correct format.");
      const spec = format.slice(i + 1, close);
      const m = /^\s*(\d+)\s*(?:,\s*(-?\d+))?\s*(?::(.*))?$/.exec(spec);
      if (!m) throw new ConversionError("Error formatting a string: Input string was not in a correct format.");
      const index = Number(m[1]);
      if (index >= args.length) throw new ConversionError("Error formatting a string: Index (zero based) must be greater than or equal to zero and less than the size of the argument list.");
      const value = args[index];
      let text: string;
      if (m[3] !== undefined && typeof value === "number") text = formatNumber(value, m[3]);
      else if (m[3] !== undefined && value instanceof Date) text = formatDate(value, m[3]);
      else text = toStr(value);
      if (m[2]) {
        const width = Number(m[2]);
        text = width < 0 ? text.padEnd(-width) : text.padStart(width);
      }
      out += text;
      i = close;
    } else if (c === "}") {
      if (format[i + 1] === "}") i += 1;
      out += "}";
    } else out += c;
  }
  return out;
}

/** Culture display of a value inside tables and lists (en-GB). */
export function displayValue(value: unknown): string {
  if (isNull(value)) return "";
  if (value instanceof Date) return formatDate(value, "dd/MM/yyyy HH:mm:ss");
  if (typeof value === "number") return formatNumberInvariant(value);
  if (isEnumerable(value)) {
    const items = enumerate(value).map((v) => displayValue(v));
    const joined = items.slice(0, 4).join(", ");
    return `{${joined}${items.length > 4 ? "…" : ""}}`;
  }
  if (value instanceof PSHashtable) return toStr(value);
  if (value instanceof PSObject) {
    if (value.toStringValue !== undefined) return value.toStringValue;
    return `@{${value.entries().map(([k, v]) => `${k}=${toStr(v)}`).join("; ")}}`;
  }
  return toStr(value);
}
