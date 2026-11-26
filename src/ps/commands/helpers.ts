// Shared helpers for command implementations.

import type { CmdContext, CommandDef, ParamDef } from "../runtime";
import { formatOutput } from "../format";
import {
  enumerate,
  isEnumerable,
  isNull,
  PSHashtable,
  PSObject,
  ScriptBlockValue,
  toStr,
} from "../values";
import { wildcardMatch, hasWildcard } from "../../lab/util";

export function command(def: CommandDef): CommandDef {
  return def;
}

export const p = {
  str: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "string", ...extra }),
  strs: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "string[]", ...extra }),
  int: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "int", ...extra }),
  sw: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "switch", ...extra }),
  obj: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "object", ...extra }),
  objs: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "object[]", ...extra }),
  block: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "scriptblock", ...extra }),
  hash: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "hashtable", ...extra }),
  date: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "datetime", ...extra }),
  span: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "timespan", ...extra }),
  bool: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "bool", ...extra }),
  secure: (name: string, extra: Partial<ParamDef> = {}): ParamDef => ({ name, type: "securestring", ...extra }),
};

export const input = (extra: Partial<ParamDef> = {}): ParamDef => ({ name: "InputObject", type: "object", pipeline: true, ...extra });

export interface PropertySpec {
  label: string;
  get: (item: unknown) => unknown;
  descending?: boolean;
}

function hashValue(h: PSHashtable, ...keys: string[]): unknown {
  for (const k of keys) if (h.has(k)) return h.get(k);
  return undefined;
}

/** Property specs for Select/Sort/Group/Format: names (with wildcards), calculated hashtables or script blocks. */
export function propertySpecs(ctx: CmdContext, raw: unknown, sample: unknown, allowWildcards = true): PropertySpec[] {
  if (isNull(raw)) return [];
  const specs: PropertySpec[] = [];
  for (const item of enumerate(raw)) {
    if (item instanceof ScriptBlockValue) {
      specs.push({ label: item.text.trim(), get: (obj) => collapseOne(ctx.invoke(item, obj)) });
      continue;
    }
    if (item instanceof PSHashtable) {
      const label = toStr(hashValue(item, "Name", "N", "Label", "L") ?? "");
      const expr = hashValue(item, "Expression", "E");
      const descending = hashValue(item, "Descending") === true;
      const ascending = hashValue(item, "Ascending");
      if (expr instanceof ScriptBlockValue) {
        specs.push({ label: label || expr.text.trim(), get: (obj) => collapseOne(ctx.invoke(expr, obj)), descending: descending || ascending === false });
      } else if (expr !== undefined) {
        const name = toStr(expr);
        specs.push({ label: label || name, get: (obj) => ctx.rt.getMember(obj, name), descending: descending || ascending === false });
      } else if (label) {
        specs.push({ label, get: (obj) => ctx.rt.getMember(obj, label), descending: descending || ascending === false });
      }
      continue;
    }
    const name = toStr(item);
    if (allowWildcards && hasWildcard(name)) {
      const names = propertyNames(sample).filter((n) => wildcardMatch(n, name));
      for (const n of names) specs.push({ label: n, get: (obj) => ctx.rt.getMember(obj, n) });
      continue;
    }
    const canonical = sample instanceof PSObject ? sample.propertyName(name) ?? name : name;
    specs.push({ label: canonical, get: (obj) => ctx.rt.getMember(obj, name) });
  }
  return specs;
}

export function collapseOne(values: unknown[]): unknown {
  if (values.length === 0) return null;
  if (values.length === 1) return values[0];
  return values;
}

export function propertyNames(value: unknown): string[] {
  if (value instanceof PSObject) return value.names();
  if (value instanceof PSHashtable) return value.keys().map(toStr);
  if (typeof value === "string") return ["Length"];
  if (value instanceof Date) return ["DateTime", "Date", "Day", "DayOfWeek", "DayOfYear", "Hour", "Kind", "Millisecond", "Minute", "Month", "Second", "Ticks", "TimeOfDay", "Year"];
  return [];
}

export function formatToText(ctx: CmdContext, items: unknown[]): string {
  return formatOutput(items, ctx.rt.width).join("\n");
}

export function asArray(value: unknown): unknown[] {
  if (isNull(value)) return [];
  return isEnumerable(value) ? [...enumerate(value)] : [value];
}

export function workspacePath(path: string): string | null {
  let p = path.trim().replace(/^["']|["']$/g, "").replace(/\//g, "\\");
  if (/^\.\\/.test(p)) p = p.slice(2);
  else if (/^c:\\lab\\/i.test(p)) p = p.slice(7);
  else if (/^\$psscriptroot\\/i.test(p)) p = p.slice(14);
  else if (/^[a-z]:\\|^\\\\/i.test(p)) return null;
  if (!p || p.includes("\\") || p === "." || p === "..") return null;
  return p;
}

export function csvEscape(value: unknown, delimiter: string): string {
  let text: string;
  if (isNull(value)) text = "";
  else if (Array.isArray(value)) text = "System.Object[]";
  else text = toStr(value);
  void delimiter;
  return `"${text.replace(/"/g, '""')}"`;
}

export function parseCsv(text: string, delimiter = ","): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.some((f) => f !== "") || row.length > 1) rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
