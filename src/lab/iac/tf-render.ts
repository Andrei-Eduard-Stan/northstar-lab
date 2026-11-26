// Terraform's console output: plan diffs (+ create, ~ update, -/+ replace,
// - destroy), diagnostics in their boxes, state and output values, and the
// canonical formatting `terraform fmt` applies.

import type { Attrs, BlockDef } from "./tf-azurerm";
import { deepEqual, isObject, Mark, numStr, strip, TfDiag, top } from "./tf-eval";

export type Sym = "+" | "-" | "~" | " ";
type Schema = { args: Record<string, unknown>; blocks?: Record<string, BlockDef> };

export const RULE = "─".repeat(77);
const pad = (level: number) => " ".repeat(4 * level + 2);
const closer = (level: number) => " ".repeat(4 * level + 4);
const line = (level: number, sym: Sym, text: string) => `${pad(level)}${sym} ${text}`;

export function quote(s: string): string {
  return JSON.stringify(s).replace(/\$\{/g, "$${");
}

export function scalar(v: unknown): string {
  if (v instanceof Mark) return v.unknown ? "(known after apply)" : "(sensitive value)";
  if (typeof v === "string") return quote(v);
  if (typeof v === "number") return numStr(v);
  if (typeof v === "boolean") return String(v);
  if (v === null || v === undefined) return "null";
  return JSON.stringify(strip(v));
}

const isEmpty = (v: unknown) => v === null || v === undefined || (Array.isArray(v) && v.length === 0) || (isObject(v) && Object.keys(v).length === 0);
const isBlockList = (v: unknown) => Array.isArray(v) && v.every((x) => isObject(x));

/** One attribute (value possibly multi-line) at a nesting level. */
export function attrLines(level: number, sym: Sym, key: string, v: unknown, suffix = ""): string[] {
  const t = top(v);
  if (t.flags.sensitive && !t.flags.unknown) return [line(level, sym, `${key} = (sensitive value)${suffix}`)];
  if (t.flags.unknown) return [line(level, sym, `${key} = (known after apply)${suffix}`)];
  const x = t.value;
  if (Array.isArray(x)) {
    if (!x.length) return [line(level, sym, `${key} = []${suffix}`)];
    if (x.every((i) => !isObject(i))) return [line(level, sym, `${key} = [`), ...x.map((i) => line(level + 1, sym, `${scalar(i)},`)), `${closer(level)}]${suffix}`];
    return [line(level, sym, `${key} = [`), ...x.map((i) => line(level + 1, sym, `${scalar(i)},`)), `${closer(level)}]${suffix}`];
  }
  if (isObject(x)) {
    const keys = Object.keys(x).sort();
    if (!keys.length) return [line(level, sym, `${key} = {}${suffix}`)];
    const w = Math.max(...keys.map((k) => quote(k).length));
    return [line(level, sym, `${key} = {`), ...keys.map((k) => line(level + 1, sym, `${quote(k).padEnd(w)} = ${scalar(x[k])}`)), `${closer(level)}}${suffix}`];
  }
  return [line(level, sym, `${key} = ${scalar(x)}${suffix}`)];
}

/** Every attribute and nested block of an object (create, destroy, import, state show). */
export function objectLines(level: number, sym: Sym, attrs: Attrs, schema: Schema | null, opts: { sensitive?: Set<string>; arrowNull?: boolean; skipEmpty?: boolean; width?: number } = {}): string[] {
  const keys = Object.keys(attrs).sort();
  const blockKeys = keys.filter((k) => schema?.blocks?.[k] && isBlockList(top(attrs[k]).value) && !(attrs[k] instanceof Mark));
  const simple = keys.filter((k) => !blockKeys.includes(k) && !(opts.skipEmpty && isEmpty(strip(attrs[k])) && !(attrs[k] instanceof Mark)));
  const w = opts.width ?? Math.max(0, ...simple.map((k) => k.length));
  const out: string[] = [];
  for (const k of simple) {
    const v = opts.sensitive?.has(k) && attrs[k] !== null && !(attrs[k] instanceof Mark && attrs[k].unknown) ? new Mark(attrs[k], false, true) : attrs[k];
    out.push(...attrLines(level, sym, k.padEnd(w), v, opts.arrowNull ? " -> null" : ""));
  }
  for (const k of blockKeys) {
    for (const el of top(attrs[k]).value as Attrs[]) {
      out.push(line(level, sym, `${k} {`));
      out.push(...objectLines(level + 1, sym, el, (schema?.blocks?.[k] as Schema | undefined) ?? null, opts));
      out.push(`${closer(level)}}`);
    }
  }
  return out;
}

/** A changed attribute: map and list diffs element by element, otherwise old -> new. */
export function changeLines(level: number, key: string, before: unknown, after: unknown, note = ""): string[] {
  const b = strip(before);
  const at = top(after);
  const unknownEl = (y: unknown) => y instanceof Mark && y.unknown;
  const eq = (x: unknown, y: unknown) => !unknownEl(y) && deepEqual(x, y);
  if (at.flags.unknown) {
    if (Array.isArray(b) && b.length) return [line(level, "~", `${key} = [`), ...b.map((x) => line(level + 1, "-", `${scalar(x)},`)), `${closer(level)}] -> (known after apply)${note}`];
    if (isObject(b) && Object.keys(b).length) {
      const keys = Object.keys(b).sort();
      const w = Math.max(...keys.map((k) => quote(k).length));
      return [line(level, "~", `${key} = {`), ...keys.map((k) => line(level + 1, "-", `${quote(k).padEnd(w)} = ${scalar(b[k])}`)), `${closer(level)}} -> (known after apply)${note}`];
    }
    return [line(level, "~", `${key} = ${scalar(b)} -> (known after apply)${note}`)];
  }
  const av = at.value;
  if (isObject(b) && isObject(av)) {
    const keys = [...new Set([...Object.keys(b), ...Object.keys(av)])].sort();
    const w = Math.max(...keys.map((k) => quote(k).length));
    const out = [line(level, "~", `${key} = {`)];
    let same = 0;
    for (const k of keys) {
      if (!(k in b)) out.push(line(level + 1, "+", `${quote(k).padEnd(w)} = ${scalar(av[k])}`));
      else if (!(k in av)) out.push(line(level + 1, "-", `${quote(k).padEnd(w)} = ${scalar(b[k])} -> null`));
      else if (!eq(b[k], av[k])) out.push(line(level + 1, "~", `${quote(k).padEnd(w)} = ${scalar(b[k])} -> ${scalar(av[k])}`));
      else same += 1;
    }
    if (same) out.push(`${pad(level + 1)}  # (${same} unchanged element${same === 1 ? "" : "s"} hidden)`);
    out.push(`${closer(level)}}${note}`);
    return out;
  }
  if (Array.isArray(b) && Array.isArray(av) && [...b, ...av].every((x) => !isObject(x))) {
    const out = [line(level, "~", `${key} = [`)];
    for (const x of b) if (!av.some((y) => eq(x, y))) out.push(line(level + 1, "-", `${scalar(x)},`));
    for (const y of av) if (!b.some((x) => eq(x, y))) out.push(line(level + 1, "+", `${scalar(y)},`));
    const same = b.filter((x) => av.some((y) => eq(x, y))).length;
    if (same) out.push(`${pad(level + 1)}  # (${same} unchanged element${same === 1 ? "" : "s"} hidden)`);
    out.push(`${closer(level)}]${note}`);
    return out;
  }
  return [line(level, "~", `${key} = ${scalar(b)} -> ${scalar(after)}${note}`)];
}

/** Changes in a list of nested blocks: removed elements with -, added with +. */
export function blockChangeLines(level: number, key: string, before: Attrs[], after: Attrs[], schema: Schema | null, norm: (el: Attrs) => unknown, note = ""): string[] {
  const out: string[] = [];
  const bn = before.map(norm);
  const an = after.map(norm);
  let same = 0;
  before.forEach((el, i) => {
    if (an.some((x) => deepEqual(x, bn[i]))) {
      same += 1;
      return;
    }
    out.push(line(level, "-", `${key} {`), ...objectLines(level + 1, "-", el, schema, { skipEmpty: true, arrowNull: true }), `${closer(level)}}`);
  });
  after.forEach((el, i) => {
    if (bn.some((x) => deepEqual(x, an[i]))) return;
    out.push(line(level, "+", `${key} {${note}`), ...objectLines(level + 1, "+", el, schema, { skipEmpty: true }), `${closer(level)}}`);
  });
  if (same) out.push(`${pad(level)}  # (${same} unchanged ${key} block${same === 1 ? "" : "s"} hidden)`);
  return out;
}

export const resourceHeader = (sym: string, mode: "managed" | "data", type: string, name: string) => (sym === "-/+" || sym === "<=" ? `${sym === "<=" ? " <=" : "-/+"} ${mode === "data" ? "data" : "resource"} "${type}" "${name}" {` : `  ${sym} ${mode === "data" ? "data" : "resource"} "${type}" "${name}" {`);

export function hiddenLine(level: number, n: number, what = "attribute"): string[] {
  return n > 0 ? [`${pad(level)}  # (${n} unchanged ${what}${n === 1 ? "" : "s"} hidden)`] : [];
}

// ----------------------------------------------------------------- values
/** A value as `terraform output` and the Outputs: section print it. */
export function hclValue(v: unknown, indent = 0): string {
  if (v instanceof Mark) return v.sensitive ? "(sensitive value)" : "(known after apply)";
  const sp = " ".repeat(indent + 2);
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${sp}${hclValue(x, indent + 2)},`).join("\n")}\n${" ".repeat(indent)}]` : "[]";
  if (isObject(v)) {
    const keys = Object.keys(v).sort();
    if (!keys.length) return "{}";
    const w = Math.max(...keys.map((k) => quote(k).length));
    return `{\n${keys.map((k) => `${sp}${quote(k).padEnd(w)} = ${hclValue(v[k], indent + 2)}`).join("\n")}\n${" ".repeat(indent)}}`;
  }
  return scalar(v);
}

// ----------------------------------------------------------- diagnostics
export function diagBox(kind: "Error" | "Warning", d: TfDiag, files: Map<string, string[]>): string[] {
  const body: string[] = [];
  const [first, ...more] = d.summary.split("\n");
  body.push(`${kind}: ${first}`, ...more);
  if (d.subject || (d.file && d.line)) body.push("");
  if (d.subject) body.push(`  with ${d.subject},`);
  if (d.file && d.line) {
    body.push(`  on ${d.file} line ${d.line}${d.within ? `, in ${d.within}` : ""}:`);
    const text = files.get(d.file)?.[d.line - 1];
    if (text !== undefined) body.push(`${String(d.line).padStart(4)}: ${text}`);
  }
  if (d.detail) body.push("", ...d.detail.split("\n"));
  return ["╷", ...body.map((l) => `│ ${l}`), "╵"];
}

// ------------------------------------------------------------- terraform fmt
interface LineInfo {
  text: string;
  indent: number;
  verbatim: boolean;
}

/** Canonical formatting: two-space indentation and aligned equals signs. */
export function formatHcl(src: string): string {
  const lines = src.replace(/\r\n/g, "\n").replace(/\t/g, "  ").split("\n");
  const out: LineInfo[] = [];
  const stack: number[] = [];
  let heredoc: string | null = null;
  let inComment = false;
  for (const raw of lines) {
    if (heredoc !== null) {
      out.push({ text: raw, indent: 0, verbatim: true });
      if (raw.trim() === heredoc) {
        out[out.length - 1] = { text: raw.trim(), indent: stack.length, verbatim: false };
        heredoc = null;
      }
      continue;
    }
    const text = raw.trim();
    if (inComment) {
      out.push({ text: raw.trimEnd(), indent: 0, verbatim: true });
      if (text.includes("*/")) inComment = false;
      continue;
    }
    // Scan brackets outside strings and comments.
    const brackets: string[] = [];
    let i = 0;
    let leading = 0;
    let sawOther = false;
    while (i < text.length) {
      const c = text[i];
      if (c === '"') {
        sawOther = true;
        i += 1;
        let depth = 0;
        while (i < text.length) {
          if (text[i] === "\\") i += 2;
          else if (text.startsWith("${", i)) {
            depth += 1;
            i += 2;
          } else if (text[i] === "}" && depth > 0) {
            depth -= 1;
            i += 1;
          } else if (text[i] === '"' && depth === 0) break;
          else i += 1;
        }
        i += 1;
        continue;
      }
      if (c === "#" || (c === "/" && text[i + 1] === "/")) break;
      if (c === "/" && text[i + 1] === "*") {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) {
          inComment = true;
          break;
        }
        i = end + 2;
        continue;
      }
      if (text.startsWith("<<", i)) {
        const m = /^<<-?([A-Za-z_][A-Za-z0-9_]*)$/.exec(text.slice(i));
        if (m) heredoc = m[1];
        break;
      }
      if ("{[(".includes(c)) {
        brackets.push("open");
        sawOther = true;
      } else if ("}])".includes(c)) {
        brackets.push("close");
        if (!sawOther) leading += 1;
      } else if (c !== " ") sawOther = true;
      i += 1;
    }
    const tmp = [...stack];
    let lc = leading;
    while (lc > 0 && tmp.length) {
      const take = Math.min(lc, tmp[tmp.length - 1]);
      tmp[tmp.length - 1] -= take;
      lc -= take;
      if (tmp[tmp.length - 1] === 0) tmp.pop();
    }
    out.push({ text, indent: tmp.length, verbatim: false });
    let opens = 0;
    for (const b of brackets) {
      if (b === "open") opens += 1;
      else if (opens > 0) opens -= 1;
      else if (stack.length) {
        stack[stack.length - 1] -= 1;
        if (stack[stack.length - 1] === 0) stack.pop();
      }
    }
    if (opens > 0) stack.push(opens);
  }
  // Align "=" across consecutive assignments at the same depth.
  const assign = /^((?:[A-Za-z_][\w-]*)|(?:"[^"]*"))\s*=(?![=>])\s*(.*)$/;
  const result: string[] = [];
  let group: { idx: number; key: string; rest: string }[] = [];
  const flush = () => {
    const w = Math.max(0, ...group.map((g) => g.key.length));
    for (const g of group) result[g.idx] = `${"  ".repeat(out[g.idx].indent)}${g.key.padEnd(w)} = ${g.rest}`;
    group = [];
  };
  out.forEach((l, idx) => {
    if (l.verbatim) {
      flush();
      result[idx] = l.text;
      return;
    }
    const m = assign.exec(l.text);
    const prev = group[group.length - 1];
    if (m && (!prev || out[prev.idx].indent === l.indent) && (!prev || prev.idx === idx - 1)) {
      group.push({ idx, key: m[1], rest: m[2] });
      result[idx] = "";
      return;
    }
    flush();
    if (m) {
      group.push({ idx, key: m[1], rest: m[2] });
      result[idx] = "";
      return;
    }
    result[idx] = l.text ? `${"  ".repeat(l.indent)}${l.text}` : "";
  });
  flush();
  const collapsed: string[] = [];
  for (const l of result) {
    if (l === "" && collapsed[collapsed.length - 1] === "") continue;
    collapsed.push(l.trimEnd());
  }
  while (collapsed.length && collapsed[collapsed.length - 1] === "") collapsed.pop();
  while (collapsed.length && collapsed[0] === "") collapsed.shift();
  return `${collapsed.join("\n")}\n`;
}
