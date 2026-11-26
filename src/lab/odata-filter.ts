// A small OData $filter evaluator for the simulated Microsoft Graph and Azure
// cmdlets: comparisons (eq, ne, gt, ge, lt, le), startswith/endswith/contains,
// and/or/not and parentheses. Property paths use '/' (status/errorCode).

export type ODataGetter = (path: string) => unknown;
export type ODataPredicate = (get: ODataGetter) => boolean;

export class ODataError extends Error {}

type Token = { kind: "word" | "string" | "number" | "punct"; text: string };

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (c === "'") {
      let value = "";
      i += 1;
      for (;;) {
        if (i >= text.length) throw new ODataError("Invalid filter clause: an unterminated string literal.");
        if (text[i] === "'") {
          if (text[i + 1] === "'") {
            value += "'";
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        value += text[i];
        i += 1;
      }
      tokens.push({ kind: "string", text: value });
      continue;
    }
    if ("(),".includes(c)) {
      tokens.push({ kind: "punct", text: c });
      i += 1;
      continue;
    }
    const m = /^[A-Za-z0-9_./:+@-]+/.exec(text.slice(i));
    if (!m) throw new ODataError(`Invalid filter clause: unexpected '${c}'.`);
    const word = m[0];
    tokens.push({ kind: /^-?\d+(\.\d+)?$/.test(word) ? "number" : "word", text: word });
    i += word.length;
  }
  return tokens;
}

type Literal = string | number | boolean | null | Date;

function literalOf(t: Token): Literal {
  if (t.kind === "string") return t.text;
  if (t.kind === "number") return Number(t.text);
  const w = t.text.toLowerCase();
  if (w === "true") return true;
  if (w === "false") return false;
  if (w === "null") return null;
  if (/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/i.test(t.text)) return new Date(t.text.length === 10 ? `${t.text}T00:00:00Z` : t.text);
  throw new ODataError(`Invalid filter clause: '${t.text}' isn't a value. Quote strings with single quotes.`);
}

function norm(v: unknown): unknown {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) {
      const t = Date.parse(v);
      if (!Number.isNaN(t)) return t;
    }
    return v.toLowerCase();
  }
  return v;
}

function compare(op: string, left: unknown, right: Literal): boolean {
  if (Array.isArray(left)) return op === "ne" ? !left.some((x) => compare("eq", x, right)) : left.some((x) => compare(op, x, right));
  const a = norm(left === undefined ? null : left);
  const b = norm(right instanceof Date ? right : typeof right === "string" && typeof left !== "string" && /^\d{4}-\d{2}-\d{2}/.test(right) ? new Date(right) : right);
  switch (op) {
    case "eq":
      return a === b;
    case "ne":
      return a !== b;
    default: {
      if (a === null || b === null) return false;
      const x = a as number | string;
      const y = b as number | string;
      if (op === "gt") return x > y;
      if (op === "ge") return x >= y;
      if (op === "lt") return x < y;
      return x <= y;
    }
  }
}

export function parseODataFilter(text: string): ODataPredicate {
  const tokens = tokenize(text);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => {
    const t = tokens[pos];
    if (!t) throw new ODataError("Invalid filter clause: the expression ended too early.");
    pos += 1;
    return t;
  };
  const expect = (text: string) => {
    const t = next();
    if (t.text !== text) throw new ODataError(`Invalid filter clause: expected '${text}' but found '${t.text}'.`);
  };
  const isWord = (t: Token | undefined, w: string) => t?.kind === "word" && t.text.toLowerCase() === w;

  const primary = (): ODataPredicate => {
    const t = peek();
    if (t?.text === "(") {
      next();
      const inner = orExpr();
      expect(")");
      return inner;
    }
    if (isWord(t, "not")) {
      next();
      const inner = primary();
      return (get) => !inner(get);
    }
    const first = next();
    if (first.kind !== "word") throw new ODataError(`Invalid filter clause: expected a property name but found '${first.text}'.`);
    const fn = first.text.toLowerCase();
    if (["startswith", "endswith", "contains"].includes(fn) && peek()?.text === "(") {
      next();
      const prop = next().text;
      expect(",");
      const value = literalOf(next());
      expect(")");
      const needle = String(value ?? "").toLowerCase();
      return (get) => {
        const v = get(prop);
        const values = Array.isArray(v) ? v : [v];
        return values.some((x) => {
          const s = typeof x === "string" ? x.toLowerCase() : x === null || x === undefined ? "" : String(x).toLowerCase();
          return fn === "startswith" ? s.startsWith(needle) : fn === "endswith" ? s.endsWith(needle) : s.includes(needle);
        });
      };
    }
    const op = next();
    const o = op.text.toLowerCase();
    if (!["eq", "ne", "gt", "ge", "lt", "le"].includes(o)) throw new ODataError(`Invalid filter clause: '${op.text}' isn't a supported operator. Use eq, ne, gt, ge, lt or le.`);
    const value = literalOf(next());
    return (get) => compare(o, get(first.text), value);
  };
  const andExpr = (): ODataPredicate => {
    let left = primary();
    while (isWord(peek(), "and")) {
      next();
      const l = left;
      const r = primary();
      left = (get) => l(get) && r(get);
    }
    return left;
  };
  const orExpr = (): ODataPredicate => {
    let left = andExpr();
    while (isWord(peek(), "or")) {
      next();
      const l = left;
      const r = andExpr();
      left = (get) => l(get) || r(get);
    }
    return left;
  };
  const result = orExpr();
  if (pos < tokens.length) throw new ODataError(`Invalid filter clause: unexpected '${tokens[pos].text}'.`);
  return result;
}

/** Read a '/'-separated path from a plain record, case-insensitively. */
export function pathGetter(record: Record<string, unknown>): ODataGetter {
  return (path) => {
    let cur: unknown = record;
    for (const part of path.split("/")) {
      if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
      const obj = cur as Record<string, unknown>;
      const key = Object.keys(obj).find((k) => k.toLowerCase() === part.toLowerCase());
      cur = key === undefined ? undefined : obj[key];
    }
    return cur;
  };
}
