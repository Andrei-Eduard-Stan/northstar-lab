// Out-Default style formatting: objects become table or list text the way
// PowerShell 7 prints them (default view by property count, en-GB dates).

import {
  displayValue,
  ErrorRecordValue,
  FormattedText,
  isNull,
  PSHashtable,
  PSObject,
  toStr,
} from "./values";

export interface Column {
  label: string;
  get: (item: unknown) => unknown;
  align?: "left" | "right";
  width?: number;
}

const MAX_COLUMN = 48;

function cellText(value: unknown): string {
  return displayValue(value).replace(/\r?\n/g, " ");
}

function truncate(text: string, width: number): string {
  if (text.length <= width) return text;
  if (width <= 1) return "…".slice(0, width);
  return `${text.slice(0, width - 1)}…`;
}

export function renderTable(items: unknown[], columns: Column[], width = 120, header = true): string[] {
  if (columns.length === 0) return [];
  const cells = items.map((item) => columns.map((col) => cellText(col.get(item))));
  const raw = items.map((item) => columns.map((col) => col.get(item)));
  const align = columns.map((col, i) => col.align ?? (raw.length > 0 && raw.every((r) => typeof r[i] === "number" || isNull(r[i])) && raw.some((r) => typeof r[i] === "number") ? "right" : "left"));
  const widths = columns.map((col, i) => {
    const longest = Math.max(col.label.length, ...cells.map((row) => row[i].length));
    return col.width ?? Math.min(longest, i === columns.length - 1 ? Math.max(longest, 1) : MAX_COLUMN);
  });
  const total = widths.reduce((a, b) => a + b, 0) + (columns.length - 1);
  if (total > width) {
    const fixed = widths.slice(0, -1).reduce((a, b) => a + b + 1, 0);
    widths[widths.length - 1] = Math.max(columns[columns.length - 1].label.length, width - fixed);
  }
  const line = (values: string[]) =>
    values
      .map((v, i) => {
        const text = truncate(v, widths[i]);
        if (i === values.length - 1 && align[i] === "left") return text;
        return align[i] === "right" ? text.padStart(widths[i]) : text.padEnd(widths[i]);
      })
      .join(" ")
      .replace(/\s+$/, "");
  const out: string[] = [];
  if (header) {
    out.push("");
    out.push(line(columns.map((c) => c.label)));
    out.push(line(columns.map((c, i) => "-".repeat(Math.min(c.label.length, widths[i])))));
  }
  for (const row of cells) out.push(line(row));
  out.push("");
  return out;
}

export function renderList(items: unknown[], propsFor: (item: unknown) => Column[]): string[] {
  const out: string[] = [""];
  for (const item of items) {
    const columns = propsFor(item);
    const labelWidth = Math.max(0, ...columns.map((c) => c.label.length));
    for (const col of columns) {
      const value = col.get(item);
      const text = displayValue(value);
      const lines = text.split(/\r?\n/);
      out.push(`${col.label.padEnd(labelWidth)} : ${lines[0]}`);
      for (const extra of lines.slice(1)) out.push(`${" ".repeat(labelWidth + 3)}${extra}`);
    }
    out.push("");
  }
  return out;
}

export function objectColumns(obj: PSObject, names?: string[]): Column[] {
  const props = names ?? obj.displayProperties ?? obj.names();
  return props.map((name) => ({ label: obj.propertyName(name) ?? name, get: (item) => (item instanceof PSObject ? item.get(name) : undefined) }));
}

function shapeKey(value: unknown): string {
  if (value instanceof PSObject) {
    return `obj:${value.typeNames[0]}:${value.view ?? ""}:${(value.displayProperties ?? value.names()).join("|")}`;
  }
  if (value instanceof PSHashtable) return "hashtable";
  if (value instanceof FormattedText) return `text:${Math.random()}`;
  if (value instanceof ErrorRecordValue) return `error:${Math.random()}`;
  return "scalar";
}

const GROUP_HEADERS: Record<string, { property: string; header: (key: string) => string[] }> = {
  "System.IO.FileInfo": { property: "Directory", header: (key) => ["", `    Directory: ${key}`] },
  "Microsoft.PowerShell.Commands.MemberDefinition": { property: "TypeName", header: (key) => ["", `   TypeName: ${key}`] },
};

function formatGroup(items: unknown[], width: number): string[] {
  const first = items[0];
  if (first instanceof FormattedText) return items.flatMap((i) => (i as FormattedText).lines);
  if (first instanceof ErrorRecordValue) return items.flatMap((i) => [(i as ErrorRecordValue).message]);
  if (first instanceof PSHashtable) {
    const rows = items.flatMap((h) => (h as PSHashtable).entries());
    return renderTable(rows, [
      { label: "Name", get: (r) => toStr((r as [unknown, unknown])[0]) },
      { label: "Value", get: (r) => (r as [unknown, unknown])[1] },
    ], width);
  }
  if (first instanceof PSObject) {
    const grouping = GROUP_HEADERS[first.typeNames[0]];
    if (grouping) {
      const out: string[] = [];
      let current: string | null = null;
      let batch: PSObject[] = [];
      const flush = () => {
        if (batch.length === 0) return;
        out.push(...grouping.header(current ?? ""));
        out.push(...renderTable(batch, objectColumns(batch[0]).filter((c) => c.label !== grouping.property), width));
        batch = [];
      };
      for (const item of items as PSObject[]) {
        const key = toStr(item.get(grouping.property));
        if (key !== current) {
          flush();
          current = key;
        }
        batch.push(item);
      }
      flush();
      return out;
    }
    const columns = objectColumns(first);
    const view = first.view ?? (columns.length <= 4 ? "table" : "list");
    if (view === "table") return renderTable(items, columns, width);
    return renderList(items, (item) => objectColumns(item as PSObject));
  }
  return items.flatMap((item) => {
    if (isNull(item)) return [];
    return displayScalar(item).split(/\r?\n/);
  });
}

export function displayScalar(value: unknown): string {
  if (value instanceof Date) {
    const day = value.toLocaleDateString("en-GB", { day: "2-digit", month: "long", year: "numeric" });
    const time = value.toLocaleTimeString("en-GB", { hour12: false });
    return `${day} ${time}`;
  }
  return toStr(value);
}

/** Out-Default for a run of output objects. */
export function formatOutput(items: unknown[], width = 120): string[] {
  const out: string[] = [];
  let group: unknown[] = [];
  let key = "";
  const flush = () => {
    if (group.length > 0) out.push(...formatGroup(group, width));
    group = [];
  };
  for (const item of items) {
    const k = shapeKey(item);
    if (k !== key) {
      flush();
      key = k;
    }
    group.push(item);
  }
  flush();
  return out;
}
