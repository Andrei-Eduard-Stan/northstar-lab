// The ActiveDirectory module's -Filter language: a PowerShell-like
// expression of attribute comparisons joined with -and / -or / -not.

import { wildcardMatch } from "../lab/util";
import { compareScalars, isNull, parseDateText, scalarEquals, toBool, toStr } from "./values";

export class AdFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AdFilterError";
  }
}

export type FilterNode =
  | { kind: "all" }
  | { kind: "and" | "or"; left: FilterNode; right: FilterNode }
  | { kind: "not"; operand: FilterNode }
  | { kind: "cmp"; attribute: string; op: string; value: unknown };

type Token =
  | { t: "op"; v: string }
  | { t: "word"; v: string }
  | { t: "value"; v: unknown }
  | { t: "("; v: "(" }
  | { t: ")"; v: ")" };

const OPS = new Set(["eq", "ne", "like", "notlike", "gt", "ge", "lt", "le", "and", "or", "not", "approx", "bor", "band", "recursivematch"]);

function tokenize(text: string, resolve: (name: string) => unknown): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (c === "(" || c === ")") {
      tokens.push({ t: c, v: c } as Token);
      i += 1;
      continue;
    }
    if (c === "-" && /[A-Za-z]/.test(text[i + 1] ?? "")) {
      let j = i + 1;
      while (j < text.length && /[A-Za-z]/.test(text[j])) j += 1;
      const word = text.slice(i + 1, j).toLowerCase();
      if (!OPS.has(word)) throw new AdFilterError(`Error parsing query: '${text}' Error Message: 'Operator Not supported: -${word}' at position: '${i + 1}'.`);
      tokens.push({ t: "op", v: word });
      i = j;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      let value = "";
      while (j < text.length) {
        if (text[j] === c) {
          if (text[j + 1] === c) {
            value += c;
            j += 2;
            continue;
          }
          break;
        }
        value += text[j];
        j += 1;
      }
      if (j >= text.length) throw new AdFilterError(`Error parsing query: '${text}' Error Message: 'syntax error' at position: '${i + 1}'.`);
      if (c === '"') value = value.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, name: string) => toStr(resolve(name) ?? ""));
      tokens.push({ t: "value", v: value });
      i = j + 1;
      continue;
    }
    if (c === "$") {
      let j = i + 1;
      while (j < text.length && /[A-Za-z0-9_:]/.test(text[j])) j += 1;
      const name = text.slice(i + 1, j);
      if (text[j] === "." || text[j] === "[") {
        throw new AdFilterError(`The AD filter only expands simple variables. Copy the value into a variable first, for example: $value = ${text.slice(i, Math.min(text.length, j + 20)).split(/\s/)[0]}; then use $value in the filter.`);
      }
      const lower = name.toLowerCase();
      let value: unknown;
      if (lower === "true") value = true;
      else if (lower === "false") value = false;
      else if (lower === "null") value = null;
      else {
        value = resolve(name);
        if (value === undefined) throw new AdFilterError(`Variable: '${name}' found in expression: $${name} is not defined.`);
      }
      tokens.push({ t: "value", v: value });
      i = j;
      continue;
    }
    let j = i;
    while (j < text.length && !/[\s()]/.test(text[j])) j += 1;
    const word = text.slice(i, j);
    tokens.push({ t: "word", v: word });
    i = j;
  }
  return tokens;
}

export function parseAdFilter(text: string, resolve: (name: string) => unknown): FilterNode {
  const trimmed = text.trim();
  if (trimmed === "*") return { kind: "all" };
  if (!trimmed) throw new AdFilterError("Cannot validate argument on parameter 'Filter'. The argument is null or empty.");
  const tokens = tokenize(trimmed, resolve);
  let pos = 0;
  const peek = () => tokens[pos];
  const fail = (detail: string): never => {
    throw new AdFilterError(`Error parsing query: '${trimmed}' Error Message: '${detail}' at position: '${pos + 1}'.`);
  };
  const parseOr = (): FilterNode => {
    let left = parseAnd();
    while (peek()?.t === "op" && peek()?.v === "or") {
      pos += 1;
      left = { kind: "or", left, right: parseAnd() };
    }
    return left;
  };
  const parseAnd = (): FilterNode => {
    let left = parseNot();
    while (peek()?.t === "op" && peek()?.v === "and") {
      pos += 1;
      left = { kind: "and", left, right: parseNot() };
    }
    return left;
  };
  const parseNot = (): FilterNode => {
    const t = peek();
    if (t?.t === "op" && t.v === "not") {
      pos += 1;
      return { kind: "not", operand: parseNot() };
    }
    if (t?.t === "(") {
      pos += 1;
      const inner = parseOr();
      if (peek()?.t !== ")") fail("syntax error");
      pos += 1;
      return inner;
    }
    return parseComparison();
  };
  const parseComparison = (): FilterNode => {
    const attr = peek();
    if (!attr || attr.t !== "word") return fail("syntax error");
    pos += 1;
    const op = peek();
    if (!op || op.t !== "op" || ["and", "or", "not"].includes(String(op.v))) return fail("syntax error");
    pos += 1;
    const value = peek();
    if (!value || (value.t !== "value" && value.t !== "word")) return fail("syntax error");
    pos += 1;
    let v: unknown = value.v;
    if (value.t === "word") {
      const w = String(value.v);
      if (/^-?\d+(\.\d+)?$/.test(w)) v = Number(w);
      else if (/^true$/i.test(w)) v = true;
      else if (/^false$/i.test(w)) v = false;
      else if (w === "*") v = "*";
      else fail(`syntax error: put text values in quotes, for example 'Finance'`);
    }
    return { kind: "cmp", attribute: String(attr.v), op: String(op.v), value: v };
  };
  const node = parseOr();
  if (pos < tokens.length) fail("syntax error");
  return node;
}

export type AttributeBag = Map<string, unknown>;

function compareOne(actual: unknown, op: string, expected: unknown): boolean {
  if (isNull(actual)) {
    if (op === "notlike" && expected === "*") return true;
    if (op === "ne") return !isNull(expected);
    return false;
  }
  let left = actual;
  let right = expected;
  if (actual instanceof Date && !(expected instanceof Date)) {
    const parsed = typeof expected === "string" ? parseDateText(expected) : typeof expected === "number" ? new Date((expected - 116_444_736_000_000_000) / 10_000) : null;
    if (parsed) right = parsed;
  }
  if (typeof actual === "boolean") {
    right = typeof expected === "string" ? expected.toLowerCase() === "true" : toBool(expected);
    left = actual;
  }
  switch (op) {
    case "eq":
      return scalarEquals(left, right);
    case "ne":
      return !scalarEquals(left, right);
    case "like":
      return wildcardMatch(toStr(left instanceof Date ? left.toISOString() : left), toStr(right));
    case "notlike":
      return !wildcardMatch(toStr(left), toStr(right));
    case "gt":
      return compareScalars(left, right) > 0;
    case "ge":
      return compareScalars(left, right) >= 0;
    case "lt":
      return compareScalars(left, right) < 0;
    case "le":
      return compareScalars(left, right) <= 0;
    case "approx":
      return scalarEquals(left, right);
    case "band":
      return (Number(left) & Number(right)) !== 0;
    case "bor":
      return (Number(left) | Number(right)) !== 0;
    default:
      return false;
  }
}

export function evaluateFilter(node: FilterNode, bag: AttributeBag, knownAttribute: (name: string) => boolean): boolean {
  switch (node.kind) {
    case "all":
      return true;
    case "and":
      return evaluateFilter(node.left, bag, knownAttribute) && evaluateFilter(node.right, bag, knownAttribute);
    case "or":
      return evaluateFilter(node.left, bag, knownAttribute) || evaluateFilter(node.right, bag, knownAttribute);
    case "not":
      return !evaluateFilter(node.operand, bag, knownAttribute);
    default: {
      const key = node.attribute.toLowerCase();
      if (!knownAttribute(key)) {
        throw new AdFilterError(`Property: '${node.attribute}' not found in object of type: 'Microsoft.ActiveDirectory.Management.ADObject'.`);
      }
      const actual = bag.get(key);
      if (Array.isArray(actual)) {
        if (node.op === "ne" || node.op === "notlike") return actual.every((a) => compareOne(a, node.op, node.value));
        return actual.some((a) => compareOne(a, node.op, node.value));
      }
      return compareOne(actual, node.op, node.value);
    }
  }
}
