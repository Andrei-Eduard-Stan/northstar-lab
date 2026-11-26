// Member access, methods and static members for the value types the
// interpreter supports (a deliberate subset of the .NET surface).

import {
  compareScalars,
  ConversionError,
  convertTo,
  DAYS,
  enumerate,
  ErrorRecordValue,
  formatComposite,
  formatDate,
  formatNumber,
  isEnumerable,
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
  typeNameOf,
  TypeValue,
  parseDateText,
} from "./values";

export class MemberError extends Error {
  readonly category: "InvalidOperation" | "InvalidArgument" | "NotImplemented";
  constructor(message: string, category: MemberError["category"] = "InvalidOperation") {
    super(message);
    this.name = "MemberError";
    this.category = category;
  }
}

export type InvokeBlock = (block: ScriptBlockValue, dollarUnder: unknown, args: unknown[]) => unknown[];

export interface MemberEnv {
  invoke: InvokeBlock;
  now: () => Date;
  userName: string;
  machineName: string;
}

function errorObject(record: ErrorRecordValue): PSObject {
  return PSObject.from(
    {
      Message: record.message,
      InnerException: null,
      Source: record.commandName ?? "",
      HResult: -2146233087,
    },
    [record.exceptionType, "System.Exception"],
    { toStringValue: `${record.exceptionType}: ${record.message}` },
  );
}

function errorMember(record: ErrorRecordValue, name: string): unknown {
  const info = record.lineInfo();
  switch (name.toLowerCase()) {
    case "exception":
      return errorObject(record);
    case "categoryinfo":
      return PSObject.from(
        {
          Category: record.category,
          Activity: record.commandName ?? "",
          Reason: record.reason,
          TargetName: toStr(record.targetObject),
          TargetType: record.targetObject === null ? "" : typeNameOf(record.targetObject),
        },
        ["System.Management.Automation.ErrorCategoryInfo"],
        { toStringValue: `${record.category}: (${toStr(record.targetObject)}:${record.targetObject === null ? "" : typeNameOf(record.targetObject).split(".").pop()}) [${record.commandName ?? ""}], ${record.reason}` },
      );
    case "fullyqualifiederrorid":
      return record.errorId;
    case "targetobject":
      return record.targetObject;
    case "invocationinfo":
      return PSObject.from(
        {
          MyCommand: record.commandName,
          ScriptName: record.position?.scriptName ?? "",
          ScriptLineNumber: info?.line ?? 0,
          OffsetInLine: info?.column ?? 0,
          Line: info?.lineText ?? "",
          PositionMessage: info ? `At ${record.position?.scriptName ?? "line"}:${info.line} char:${info.column}` : "",
        },
        ["System.Management.Automation.InvocationInfo"],
      );
    case "scriptstacktrace":
      return info ? `at <ScriptBlock>, ${record.position?.scriptName ?? "<No file>"}: line ${info.line}` : "";
    case "errordetails":
      return null;
    default:
      return undefined;
  }
}

function dateMember(d: Date, name: string): unknown {
  switch (name.toLowerCase()) {
    case "year":
      return d.getFullYear();
    case "month":
      return d.getMonth() + 1;
    case "day":
      return d.getDate();
    case "hour":
      return d.getHours();
    case "minute":
      return d.getMinutes();
    case "second":
      return d.getSeconds();
    case "millisecond":
      return d.getMilliseconds();
    case "dayofweek":
      return DAYS[d.getDay()];
    case "dayofyear": {
      const start = new Date(d.getFullYear(), 0, 0);
      return Math.floor((d.getTime() - start.getTime()) / 86_400_000);
    }
    case "date":
      return new Date(d.getFullYear(), d.getMonth(), d.getDate());
    case "timeofday":
      return new TimeSpanValue(d.getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime());
    case "ticks":
      return d.getTime() * 10_000 + 621_355_968_000_000_000;
    case "kind":
      return "Local";
    case "datetime":
      return `${formatDate(d, "dd MMMM yyyy")} ${formatDate(d, "HH:mm:ss")}`;
    default:
      return undefined;
  }
}

function timeSpanMember(t: TimeSpanValue, name: string): unknown {
  switch (name.toLowerCase()) {
    case "days":
      return t.days;
    case "hours":
      return t.hours;
    case "minutes":
      return t.minutes;
    case "seconds":
      return t.seconds;
    case "milliseconds":
      return t.milliseconds;
    case "totaldays":
      return t.ms / 86_400_000;
    case "totalhours":
      return t.ms / 3_600_000;
    case "totalminutes":
      return t.ms / 60_000;
    case "totalseconds":
      return t.ms / 1000;
    case "totalmilliseconds":
      return t.ms;
    case "ticks":
      return t.ms * 10_000;
    default:
      return undefined;
  }
}

function psobjectView(value: unknown): PSObject {
  const props: PSObject[] = [];
  if (value instanceof PSObject) {
    for (const [name, v] of value.entries()) {
      props.push(PSObject.from({ Name: name, MemberType: "NoteProperty", Value: v, TypeNameOfValue: typeNameOf(v) }, ["System.Management.Automation.PSNoteProperty"]));
    }
  }
  return PSObject.from(
    {
      Properties: props,
      TypeNames: value instanceof PSObject ? [...value.typeNames] : [typeNameOf(value)],
      BaseObject: value,
    },
    ["System.Management.Automation.PSMemberSet"],
  );
}

/** Property access with PowerShell semantics (case-insensitive, member enumeration). */
export function getMember(target: unknown, name: string): unknown {
  const lower = name.toLowerCase();
  // PowerShell 3+ intrinsic members: $null.Count is 0, and any single object has a Count (and Length) of 1.
  if (isNull(target)) return lower === "count" || lower === "length" ? 0 : null;
  if (lower === "psobject") return psobjectView(target);
  if (target instanceof PSObject) {
    if (target.has(name)) return target.get(name);
    if (lower === "pstypenames") return [...target.typeNames];
    if (lower === "count" || lower === "length") return 1;
    return null;
  }
  if (target instanceof PSHashtable) {
    if (target.has(name)) return target.get(name);
    if (lower === "keys") return target.keys();
    if (lower === "values") return target.values();
    if (lower === "count") return target.size;
    return null;
  }
  if (Array.isArray(target) || target instanceof ListValue) {
    const items = enumerate(target);
    if (lower === "count" || lower === "length") return items.length;
    if (lower === "longlength") return items.length;
    if (lower === "rank") return 1;
    if (lower === "issynchronized" || lower === "isreadonly") return false;
    if (lower === "isfixedsize") return Array.isArray(target);
    const out: unknown[] = [];
    for (const item of items) {
      if (isNull(item)) continue;
      const value = getMember(item, name);
      if (value === undefined || value === null) continue;
      if (isEnumerable(value)) out.push(...enumerate(value));
      else out.push(value);
    }
    if (out.length === 0) return null;
    return out.length === 1 ? out[0] : out;
  }
  if (typeof target === "string") {
    if (lower === "length") return target.length;
    if (lower === "count") return 1;
    return null;
  }
  if (target instanceof Date) return dateMember(target, name) ?? (lower === "count" ? 1 : null);
  if (target instanceof TimeSpanValue) return timeSpanMember(target, name) ?? null;
  if (target instanceof SwitchValue) return lower === "ispresent" ? target.isPresent : null;
  if (target instanceof SecureStringValue) return lower === "length" ? target.length : null;
  if (target instanceof TypeValue) {
    if (lower === "name") return target.fullName.split(".").pop();
    if (lower === "fullname") return target.fullName;
    if (lower === "namespace") return target.fullName.split(".").slice(0, -1).join(".");
    return null;
  }
  if (target instanceof ErrorRecordValue) return errorMember(target, name) ?? null;
  if (target instanceof ScriptBlockValue) {
    if (lower === "file") return target.ast.source.name;
    return null;
  }
  if (lower === "count") return 1;
  if (lower === "length" && (typeof target === "number" || typeof target === "boolean")) return 1;
  return null;
}

export function setMember(target: unknown, name: string, value: unknown): void {
  if (target instanceof PSObject) {
    if (!target.has(name) && target.typeNames[0].startsWith("NorthstarLab.ActiveDirectory")) {
      throw new MemberError(`The property '${name}' cannot be found on this object. Verify that the property exists and can be set.`);
    }
    target.set(name, value);
    return;
  }
  if (target instanceof PSHashtable) {
    target.set(name, value);
    return;
  }
  if (isNull(target)) throw new MemberError(`The property '${name}' cannot be found on this object. Verify that the property exists and can be set.`);
  throw new MemberError(`'${name}' is a ReadOnly property.`);
}

function expectArgs(name: string, args: unknown[], min: number, max = min): void {
  if (args.length < min || args.length > max) {
    throw new MemberError(`Cannot find an overload for "${name}" and the argument count: "${args.length}".`, "InvalidArgument");
  }
}

function stringMethod(s: string, name: string, args: unknown[]): unknown {
  const a = args.map((x) => (typeof x === "string" ? x : toStr(x)));
  switch (name) {
    case "toupper":
    case "toupperinvariant":
      return s.toUpperCase();
    case "tolower":
    case "tolowerinvariant":
      return s.toLowerCase();
    case "trim":
      return args.length ? trimChars(s, a.join(""), "both") : s.trim();
    case "trimstart":
      return args.length ? trimChars(s, a.join(""), "start") : s.trimStart();
    case "trimend":
      return args.length ? trimChars(s, a.join(""), "end") : s.trimEnd();
    case "contains":
      expectArgs("Contains", args, 1, 2);
      return s.includes(a[0]);
    case "startswith":
      expectArgs("StartsWith", args, 1, 2);
      return args[1] !== undefined && /ignorecase/i.test(toStr(args[1])) ? s.toLowerCase().startsWith(a[0].toLowerCase()) : s.startsWith(a[0]);
    case "endswith":
      expectArgs("EndsWith", args, 1, 2);
      return args[1] !== undefined && /ignorecase/i.test(toStr(args[1])) ? s.toLowerCase().endsWith(a[0].toLowerCase()) : s.endsWith(a[0]);
    case "indexof":
      return s.indexOf(a[0], args[1] === undefined ? 0 : toNumber(args[1], true));
    case "lastindexof":
      return s.lastIndexOf(a[0]);
    case "substring": {
      expectArgs("Substring", args, 1, 2);
      const start = toNumber(args[0], true);
      const length = args[1] === undefined ? undefined : toNumber(args[1], true);
      if (start < 0 || start > s.length || (length !== undefined && (length < 0 || start + length > s.length))) {
        throw new MemberError(`Exception calling "Substring" with "${args.length}" argument(s): "Index and length must refer to a location within the string."`, "InvalidArgument");
      }
      return length === undefined ? s.slice(start) : s.slice(start, start + length);
    }
    case "replace":
      expectArgs("Replace", args, 2, 3);
      return s.split(a[0]).join(a[1]);
    case "split": {
      if (args.length === 0) return s.split(/\s/);
      const seps = isEnumerable(args[0]) ? enumerate(args[0]).map(toStr) : [a[0]];
      const limit = args[1] !== undefined && typeof args[1] === "number" ? args[1] : undefined;
      const parts = s.split(new RegExp(seps.map((x) => x.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")));
      if (limit !== undefined && parts.length > limit) return [...parts.slice(0, limit - 1), parts.slice(limit - 1).join(seps[0])];
      return parts;
    }
    case "padleft":
      return s.padStart(toNumber(args[0], true), args[1] === undefined ? " " : a[1]);
    case "padright":
      return s.padEnd(toNumber(args[0], true), args[1] === undefined ? " " : a[1]);
    case "insert":
      return s.slice(0, toNumber(args[0], true)) + a[1] + s.slice(toNumber(args[0], true));
    case "remove": {
      const start = toNumber(args[0], true);
      const count = args[1] === undefined ? s.length - start : toNumber(args[1], true);
      return s.slice(0, start) + s.slice(start + count);
    }
    case "equals":
      return s === a[0];
    case "compareto":
      return compareScalars(s, args[0], true);
    case "tochararray":
      return s.split("");
    case "tostring":
      return s;
    case "gettype":
      return new TypeValue("string", "System.String");
    case "normalize":
      return s.normalize();
    case "chars":
      return s[toNumber(args[0], true)] ?? null;
    default:
      return undefined;
  }
}

function trimChars(s: string, chars: string, mode: "both" | "start" | "end"): string {
  let start = 0;
  let end = s.length;
  if (mode !== "end") while (start < end && chars.includes(s[start])) start += 1;
  if (mode !== "start") while (end > start && chars.includes(s[end - 1])) end -= 1;
  return s.slice(start, end);
}

function dateMethod(d: Date, name: string, args: unknown[]): unknown {
  const add = (ms: number) => new Date(d.getTime() + ms);
  switch (name) {
    case "adddays":
      return add(toNumber(args[0]) * 86_400_000);
    case "addhours":
      return add(toNumber(args[0]) * 3_600_000);
    case "addminutes":
      return add(toNumber(args[0]) * 60_000);
    case "addseconds":
      return add(toNumber(args[0]) * 1000);
    case "addmilliseconds":
      return add(toNumber(args[0]));
    case "addmonths": {
      const r = new Date(d.getTime());
      r.setMonth(r.getMonth() + toNumber(args[0], true));
      return r;
    }
    case "addyears": {
      const r = new Date(d.getTime());
      r.setFullYear(r.getFullYear() + toNumber(args[0], true));
      return r;
    }
    case "add":
      return add(args[0] instanceof TimeSpanValue ? args[0].ms : 0);
    case "subtract":
      if (args[0] instanceof Date) return new TimeSpanValue(d.getTime() - args[0].getTime());
      if (args[0] instanceof TimeSpanValue) return add(-args[0].ms);
      throw new MemberError('Cannot find an overload for "Subtract".', "InvalidArgument");
    case "tostring":
      if (args.length === 0) return formatDate(d, "dd/MM/yyyy HH:mm:ss");
      return formatDate(d, toStr(args[0]));
    case "toshortdatestring":
      return formatDate(d, "dd/MM/yyyy");
    case "tolongdatestring":
      return formatDate(d, "dd MMMM yyyy");
    case "toshorttimestring":
      return formatDate(d, "HH:mm");
    case "tolongtimestring":
      return formatDate(d, "HH:mm:ss");
    case "touniversaltime":
      return new Date(d.getTime() + d.getTimezoneOffset() * 60_000);
    case "tolocaltime":
      return d;
    case "tofiletime":
      return d.getTime() * 10_000 + 116_444_736_000_000_000;
    case "compareto":
      return compareScalars(d, args[0]);
    case "equals":
      return scalarEquals(d, args[0]);
    case "gettype":
      return new TypeValue("datetime", "System.DateTime");
    default:
      return undefined;
  }
}

function hashtableMethod(h: PSHashtable, name: string, args: unknown[]): unknown {
  switch (name) {
    case "add":
      expectArgs("Add", args, 2);
      try {
        h.add(args[0], args[1]);
      } catch (e) {
        throw new MemberError(`Exception calling "Add" with "2" argument(s): "${(e as Error).message}"`, "InvalidOperation");
      }
      return VOID_RESULT;
    case "remove":
      h.delete(args[0]);
      return VOID_RESULT;
    case "containskey":
    case "contains":
      return h.has(args[0]);
    case "containsvalue":
      return h.values().some((v) => scalarEquals(v, args[0]));
    case "clear":
      h.clear();
      return VOID_RESULT;
    case "clone":
      return h.clone();
    case "getenumerator":
      return h.entries().map(([k, v]) => PSObject.from({ Name: k, Key: k, Value: v }, ["System.Collections.DictionaryEntry"], { display: ["Name", "Value"], view: "table" }));
    case "gettype":
      return new TypeValue("hashtable", h.ordered ? "System.Collections.Specialized.OrderedDictionary" : "System.Collections.Hashtable");
    case "tostring":
      return toStr(h);
    default:
      return undefined;
  }
}

export const VOID_RESULT = Symbol("void-result");

function arrayMethod(target: unknown[] | ListValue, name: string, args: unknown[], env: MemberEnv): unknown {
  const items = enumerate(target);
  const isList = target instanceof ListValue;
  switch (name) {
    case "contains":
      return items.some((i) => scalarEquals(i, args[0]));
    case "indexof":
      return items.findIndex((i) => scalarEquals(i, args[0]));
    case "where": {
      if (!(args[0] instanceof ScriptBlockValue)) throw new MemberError('Cannot find an overload for "Where".', "InvalidArgument");
      const mode = args[1] === undefined ? "default" : toStr(args[1]).toLowerCase();
      const matched = items.filter((item) => toBool(env.invoke(args[0] as ScriptBlockValue, item, [])));
      if (mode === "first") return matched.slice(0, args[2] === undefined ? 1 : toNumber(args[2], true));
      if (mode === "last") return matched.slice(-(args[2] === undefined ? 1 : toNumber(args[2], true)));
      if (mode === "skipuntil") {
        const idx = items.findIndex((item) => toBool(env.invoke(args[0] as ScriptBlockValue, item, [])));
        return idx < 0 ? [] : items.slice(idx);
      }
      if (mode === "until") {
        const idx = items.findIndex((item) => toBool(env.invoke(args[0] as ScriptBlockValue, item, [])));
        return idx < 0 ? items : items.slice(0, idx);
      }
      if (mode === "split") return [matched, items.filter((i) => !matched.includes(i))];
      return matched;
    }
    case "foreach": {
      const arg = args[0];
      if (arg instanceof ScriptBlockValue) return items.flatMap((item) => env.invoke(arg, item, args.slice(1)));
      if (arg instanceof TypeValue) return items.map((item) => convertTo(item, { name: arg.name, isArray: false }));
      const memberName = toStr(arg);
      return items.map((item) => getMember(item, memberName));
    }
    case "add":
      if (!isList) throw new MemberError('Exception calling "Add" with "1" argument(s): "Collection was of a fixed size."', "InvalidOperation");
      (target as ListValue).items.push(args[0]);
      return (target as ListValue).typeName === "System.Collections.ArrayList" ? (target as ListValue).items.length - 1 : VOID_RESULT;
    case "addrange":
      if (!isList) throw new MemberError('Method invocation failed because [System.Object[]] does not contain a method named \'AddRange\'.');
      (target as ListValue).items.push(...enumerate(args[0]));
      return VOID_RESULT;
    case "insert":
      if (!isList) throw new MemberError('Exception calling "Insert" with "2" argument(s): "Collection was of a fixed size."');
      (target as ListValue).items.splice(toNumber(args[0], true), 0, args[1]);
      return VOID_RESULT;
    case "remove": {
      if (!isList) throw new MemberError('Exception calling "Remove" with "1" argument(s): "Collection was of a fixed size."');
      const list = (target as ListValue).items;
      const idx = list.findIndex((i) => scalarEquals(i, args[0]));
      if (idx >= 0) list.splice(idx, 1);
      return (target as ListValue).typeName === "System.Collections.ArrayList" ? VOID_RESULT : idx >= 0;
    }
    case "removeat":
      if (!isList) throw new MemberError('Exception calling "RemoveAt" with "1" argument(s): "Collection was of a fixed size."');
      (target as ListValue).items.splice(toNumber(args[0], true), 1);
      return VOID_RESULT;
    case "clear":
      if (isList) (target as ListValue).items = [];
      else items.fill(null);
      return VOID_RESULT;
    case "toarray":
      return [...items];
    case "clone":
      return isList ? new ListValue([...items], (target as ListValue).typeName) : [...items];
    case "sort":
      if (isList) (target as ListValue).items.sort((a, b) => compareScalars(a, b));
      return VOID_RESULT;
    case "reverse":
      if (isList) (target as ListValue).items.reverse();
      return VOID_RESULT;
    case "gettype":
      return new TypeValue(isList ? "list" : "array", isList ? (target as ListValue).typeName : "System.Object[]");
    case "tostring":
      return isList ? (target as ListValue).typeName : "System.Object[]";
    default:
      return undefined;
  }
}

/** Instance method call. Returns VOID_RESULT for void methods. */
export function callMethod(target: unknown, method: string, args: unknown[], env: MemberEnv): unknown {
  const name = method.toLowerCase();
  if (isNull(target)) throw new MemberError("You cannot call a method on a null-valued expression.");
  let result: unknown;
  if (typeof target === "string") result = stringMethod(target, name, args);
  else if (target instanceof Date) result = dateMethod(target, name, args);
  else if (target instanceof PSHashtable) result = hashtableMethod(target, name, args);
  else if (Array.isArray(target) || target instanceof ListValue) result = arrayMethod(target, name, args, env);
  else if (target instanceof TimeSpanValue) {
    if (name === "tostring") result = target.toString();
    else if (name === "add") result = new TimeSpanValue(target.ms + (args[0] as TimeSpanValue).ms);
    else if (name === "subtract") result = new TimeSpanValue(target.ms - (args[0] as TimeSpanValue).ms);
  } else if (typeof target === "number") {
    if (name === "tostring") result = args.length ? formatNumber(target, toStr(args[0])) : toStr(target);
    else if (name === "compareto") result = compareScalars(target, args[0]);
    else if (name === "equals") result = scalarEquals(target, args[0]);
  } else if (target instanceof ScriptBlockValue) {
    if (name === "invoke" || name === "invokereturnasis") result = env.invoke(target, null, args);
    else if (name === "tostring") result = target.text;
  } else if (target instanceof SecureStringValue) {
    if (name === "dispose" || name === "clear" || name === "makereadonly") result = VOID_RESULT;
    else if (name === "tostring") result = "System.Security.SecureString";
  } else if (target instanceof PSObject) {
    if (name === "tostring") result = toStr(target);
    else if (name === "psobject") result = psobjectView(target);
  } else if (target instanceof SwitchValue) {
    if (name === "tobool") result = target.isPresent;
  } else if (target instanceof ErrorRecordValue) {
    if (name === "tostring") result = target.message;
  }
  if (result === undefined && name === "gettype") return new TypeValue(typeNameOf(target), typeNameOf(target));
  if (result === undefined && name === "tostring") return toStr(target);
  if (result === undefined && name === "equals") return scalarEquals(target, args[0]);
  if (result === undefined) {
    throw new MemberError(`Method invocation failed because [${typeNameOf(target)}] does not contain a method named '${method}'.`);
  }
  return result;
}

const STATIC_TYPES = new Set([
  "System.Math",
  "System.String",
  "System.DateTime",
  "System.Int32",
  "System.Int64",
  "System.Double",
  "System.Guid",
  "System.IO.Path",
  "System.Text.RegularExpressions.Regex",
  "System.Convert",
  "System.Char",
  "System.Environment",
  "System.TimeSpan",
  "System.Collections.ArrayList",
  "System.Collections.Generic.List[string]",
  "System.Collections.Generic.List[object]",
  "System.Collections.Generic.List[psobject]",
  "System.Collections.Hashtable",
  "System.Boolean",
]);

function bankers(n: number, digits = 0): number {
  const f = 10 ** digits;
  const x = n * f;
  const r = Math.round(x);
  const rounded = Math.abs(x % 1) === 0.5 ? (r % 2 === 0 ? r : r - 1) : r;
  return rounded / f;
}

function regexFrom(pattern: unknown, options?: unknown): RegExp {
  const caseSensitive = options !== undefined && !/ignorecase/i.test(toStr(options));
  return new RegExp(netRegex(toStr(pattern)), caseSensitive ? "g" : "gi");
}

/** Convert the common .NET regex syntax differences to JavaScript. */
export function netRegex(pattern: string): string {
  return pattern.replace(/\(\?<([A-Za-z_][A-Za-z0-9_]*)>/g, "(?<$1>").replace(/\\A/g, "^").replace(/\\Z/gi, "$");
}

function matchObject(m: RegExpExecArray): PSObject {
  const groups = m.map((value, i) => PSObject.from({ Name: String(i), Success: value !== undefined, Value: value ?? "", Index: i === 0 ? m.index : -1 }, ["System.Text.RegularExpressions.Group"]));
  return PSObject.from({ Groups: groups, Success: true, Name: "0", Captures: [m[0]], Index: m.index, Length: m[0].length, Value: m[0] }, ["System.Text.RegularExpressions.Match"], { toStringValue: m[0] });
}

export function getStatic(type: TypeValue, member: string, env: MemberEnv): unknown {
  const name = member.toLowerCase();
  switch (type.fullName) {
    case "System.Math":
      if (name === "pi") return Math.PI;
      if (name === "e") return Math.E;
      break;
    case "System.String":
      if (name === "empty") return "";
      break;
    case "System.DateTime":
      if (name === "now") return env.now();
      if (name === "today") {
        const n = env.now();
        return new Date(n.getFullYear(), n.getMonth(), n.getDate());
      }
      if (name === "utcnow") {
        const n = env.now();
        return new Date(n.getTime() + n.getTimezoneOffset() * 60_000);
      }
      if (name === "minvalue") return new Date(1, 0, 1);
      if (name === "maxvalue") return new Date(9999, 11, 31, 23, 59, 59);
      break;
    case "System.Int32":
      if (name === "maxvalue") return 2147483647;
      if (name === "minvalue") return -2147483648;
      break;
    case "System.Int64":
      if (name === "maxvalue") return Number.MAX_SAFE_INTEGER;
      if (name === "minvalue") return Number.MIN_SAFE_INTEGER;
      break;
    case "System.Double":
      if (name === "maxvalue") return Number.MAX_VALUE;
      if (name === "nan") return Number.NaN;
      break;
    case "System.Guid":
      if (name === "empty") return "00000000-0000-0000-0000-000000000000";
      break;
    case "System.Environment":
      if (name === "username") return env.userName;
      if (name === "machinename") return env.machineName;
      if (name === "newline") return "\n";
      if (name === "userdomainname") return "NORTHSTAR";
      break;
    case "System.TimeSpan":
      if (name === "zero") return new TimeSpanValue(0);
      break;
    default:
      break;
  }
  throw new MemberError(`The property '${member}' cannot be found on type [${type.fullName}].`);
}

export function callStatic(type: TypeValue, method: string, args: unknown[]): unknown {
  const name = method.toLowerCase();
  if (!STATIC_TYPES.has(type.fullName)) {
    throw new MemberError(`Method invocation failed because [${type.fullName}] does not contain a method named '${method}'.`);
  }
  const n = (i: number) => toNumber(args[i]);
  switch (`${type.fullName}::${name}`) {
    case "System.Math::round":
      return bankers(n(0), args[1] === undefined ? 0 : toNumber(args[1], true));
    case "System.Math::floor":
      return Math.floor(n(0));
    case "System.Math::ceiling":
      return Math.ceil(n(0));
    case "System.Math::truncate":
      return Math.trunc(n(0));
    case "System.Math::abs":
      return Math.abs(n(0));
    case "System.Math::max":
      return Math.max(n(0), n(1));
    case "System.Math::min":
      return Math.min(n(0), n(1));
    case "System.Math::pow":
      return n(0) ** n(1);
    case "System.Math::sqrt":
      return Math.sqrt(n(0));
    case "System.Math::log":
      return args.length > 1 ? Math.log(n(0)) / Math.log(n(1)) : Math.log(n(0));
    case "System.Math::log10":
      return Math.log10(n(0));
    case "System.String::isnullorempty":
      return isNull(args[0]) || toStr(args[0]) === "";
    case "System.String::isnullorwhitespace":
      return isNull(args[0]) || toStr(args[0]).trim() === "";
    case "System.String::join":
      return (args.length === 2 && isEnumerable(args[1]) ? enumerate(args[1]) : args.slice(1).flatMap((a) => enumerate(a))).map(toStr).join(toStr(args[0]));
    case "System.String::format":
      return formatComposite(toStr(args[0]), args.length === 2 && isEnumerable(args[1]) ? enumerate(args[1]) : args.slice(1));
    case "System.String::concat":
      return args.flatMap((a) => enumerate(a)).map(toStr).join("");
    case "System.String::equals":
      return toStr(args[0]) === toStr(args[1]);
    case "System.String::compare":
      return compareScalars(args[0], args[1], !(args[2] === true));
    case "System.DateTime::parse": {
      const d = parseDateText(toStr(args[0]));
      if (!d) throw new MemberError(`Exception calling "Parse" with "1" argument(s): "String '${toStr(args[0])}' was not recognized as a valid DateTime."`, "InvalidArgument");
      return d;
    }
    case "System.DateTime::parseexact":
      return toDate(args[0]);
    case "System.DateTime::daysinmonth":
      return new Date(toNumber(args[0], true), toNumber(args[1], true), 0).getDate();
    case "System.DateTime::isleapyear": {
      const y = toNumber(args[0], true);
      return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    }
    case "System.Int32::parse":
    case "System.Int64::parse":
      return toNumber(args[0], true);
    case "System.Double::parse":
      return toNumber(args[0]);
    case "System.Boolean::parse": {
      const s = toStr(args[0]).trim().toLowerCase();
      if (s !== "true" && s !== "false") throw new MemberError(`Exception calling "Parse" with "1" argument(s): "String '${toStr(args[0])}' was not recognized as a valid Boolean."`, "InvalidArgument");
      return s === "true";
    }
    case "System.Guid::newguid": {
      const bytes = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const h = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
      const g = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
      return PSObject.from({ Guid: g }, ["System.Guid"], { toStringValue: g });
    }
    case "System.Guid::parse":
      return convertTo(args[0], { name: "guid", isArray: false });
    case "System.IO.Path::getfilename":
      return toStr(args[0]).split(/[\\/]/).pop() ?? "";
    case "System.IO.Path::getextension": {
      const f = toStr(args[0]).split(/[\\/]/).pop() ?? "";
      const i = f.lastIndexOf(".");
      return i > 0 ? f.slice(i) : "";
    }
    case "System.IO.Path::getfilenamewithoutextension": {
      const f = toStr(args[0]).split(/[\\/]/).pop() ?? "";
      const i = f.lastIndexOf(".");
      return i > 0 ? f.slice(0, i) : f;
    }
    case "System.IO.Path::getdirectoryname": {
      const p = toStr(args[0]);
      const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
      return i > 0 ? p.slice(0, i) : "";
    }
    case "System.IO.Path::combine":
      return args.map(toStr).join("\\").replace(/\\{2,}/g, "\\");
    case "System.Text.RegularExpressions.Regex::escape":
      return toStr(args[0]).replace(/[.*+?^${}()|[\]\\#\s]/g, "\\$&");
    case "System.Text.RegularExpressions.Regex::ismatch":
      return regexFrom(args[1], args[2]).test(toStr(args[0]));
    case "System.Text.RegularExpressions.Regex::match": {
      const re = regexFrom(args[1], args[2]);
      const m = re.exec(toStr(args[0]));
      return m ? matchObject(m) : PSObject.from({ Success: false, Value: "", Groups: [], Index: 0, Length: 0 }, ["System.Text.RegularExpressions.Match"], { toStringValue: "" });
    }
    case "System.Text.RegularExpressions.Regex::matches": {
      const re = regexFrom(args[1], args[2]);
      const out: PSObject[] = [];
      const text = toStr(args[0]);
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        out.push(matchObject(m));
        if (m[0] === "") re.lastIndex += 1;
      }
      return out;
    }
    case "System.Text.RegularExpressions.Regex::replace":
      return toStr(args[0]).replace(regexFrom(args[1], args[3]), toStr(args[2]).replace(/\$\{(\w+)\}/g, "$<$1>"));
    case "System.Text.RegularExpressions.Regex::split":
      return toStr(args[0]).split(new RegExp(netRegex(toStr(args[1]))));
    case "System.Convert::toint32":
      return toNumber(args[0], true);
    case "System.Convert::todouble":
      return toNumber(args[0]);
    case "System.Convert::tostring":
      return toStr(args[0]);
    case "System.Convert::toboolean":
      return toBool(args[0]);
    case "System.Char::isdigit":
      return /^\d$/.test(toStr(args[0]));
    case "System.Char::isletter":
      return /^\p{L}$/u.test(toStr(args[0]));
    case "System.Char::isupper":
      return /^\p{Lu}$/u.test(toStr(args[0]));
    case "System.Char::islower":
      return /^\p{Ll}$/u.test(toStr(args[0]));
    case "System.Char::iswhitespace":
      return /^\s$/.test(toStr(args[0]));
    case "System.TimeSpan::fromdays":
      return new TimeSpanValue(n(0) * 86_400_000);
    case "System.TimeSpan::fromhours":
      return new TimeSpanValue(n(0) * 3_600_000);
    case "System.TimeSpan::fromminutes":
      return new TimeSpanValue(n(0) * 60_000);
    case "System.TimeSpan::fromseconds":
      return new TimeSpanValue(n(0) * 1000);
    case "System.Collections.ArrayList::new":
      return new ListValue(args[0] !== undefined && isEnumerable(args[0]) ? [...enumerate(args[0])] : [], "System.Collections.ArrayList");
    case "System.Collections.Generic.List[string]::new":
    case "System.Collections.Generic.List[object]::new":
    case "System.Collections.Generic.List[psobject]::new":
      return new ListValue(args[0] !== undefined && isEnumerable(args[0]) ? [...enumerate(args[0])] : [], type.fullName);
    case "System.Collections.Hashtable::new":
      return new PSHashtable();
    default:
      throw new MemberError(`Method invocation failed because [${type.fullName}] does not contain a method named '${method}'.`);
  }
}

const STRING_METHODS = ["Contains", "EndsWith", "IndexOf", "Insert", "LastIndexOf", "PadLeft", "PadRight", "Remove", "Replace", "Split", "StartsWith", "Substring", "ToCharArray", "ToLower", "ToString", "ToUpper", "Trim", "TrimEnd", "TrimStart"];
const DATE_METHODS = ["AddDays", "AddHours", "AddMinutes", "AddMonths", "AddSeconds", "AddYears", "CompareTo", "Subtract", "ToLongDateString", "ToShortDateString", "ToString", "ToUniversalTime"];
const DATE_PROPS = ["Date", "Day", "DayOfWeek", "DayOfYear", "Hour", "Minute", "Month", "Second", "Year"];

/** Members for Get-Member. */
export function memberList(target: unknown): { name: string; memberType: string; definition: string }[] {
  const out: { name: string; memberType: string; definition: string }[] = [];
  const method = (name: string, def = `${name}(...)`) => out.push({ name, memberType: "Method", definition: def });
  const prop = (name: string, type: string, memberType = "Property") => out.push({ name, memberType, definition: `${type} ${name} {get;}` });
  if (typeof target === "string") {
    STRING_METHODS.forEach((m) => method(m));
    prop("Length", "int");
  } else if (target instanceof Date) {
    DATE_METHODS.forEach((m) => method(m));
    DATE_PROPS.forEach((p) => prop(p, "int"));
  } else if (target instanceof PSHashtable) {
    ["Add", "Clear", "Clone", "Contains", "ContainsKey", "ContainsValue", "GetEnumerator", "Remove"].forEach((m) => method(m));
    prop("Count", "int");
    prop("Keys", "System.Collections.ICollection");
    prop("Values", "System.Collections.ICollection");
  } else if (target instanceof PSObject) {
    method("Equals", "bool Equals(System.Object obj)");
    method("GetType", "type GetType()");
    method("ToString", "string ToString()");
    for (const [name, value] of target.entries()) {
      out.push({ name, memberType: target.typeNames[0].startsWith("NorthstarLab.ActiveDirectory") ? "Property" : "NoteProperty", definition: `${typeNameOf(value).split(".").pop()} ${name}=${toStr(value).slice(0, 60)}` });
    }
  } else if (typeof target === "number") {
    ["CompareTo", "Equals", "GetType", "ToString"].forEach((m) => method(m));
  } else if (target instanceof ListValue) {
    ["Add", "AddRange", "Clear", "Contains", "IndexOf", "Insert", "Remove", "RemoveAt", "ToArray"].forEach((m) => method(m));
    prop("Count", "int");
  } else {
    ["Equals", "GetType", "ToString"].forEach((m) => method(m));
  }
  return out.sort((a, b) => (a.memberType === b.memberType ? a.name.localeCompare(b.name) : a.memberType.localeCompare(b.memberType)));
}

export function isStaticType(type: TypeValue): boolean {
  return STATIC_TYPES.has(type.fullName);
}

export { ConversionError };
