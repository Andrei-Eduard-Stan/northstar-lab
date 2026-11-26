// Recursive-descent parser for the lab's Python subset (Python 3 grammar,
// without classes, async, decorators beyond plain names, or the walrus).

import type { Arg, Comprehension, Expr, FPart, Handler, Param, Stmt } from "./ast";
import { PySyntaxError, tokenize, unescape, type Tok } from "./lexer";

const COMPARE_OPS = new Set(["<", ">", "==", ">=", "<=", "!="]);
const AUG_OPS = new Set(["+=", "-=", "*=", "/=", "//=", "%=", "**=", "&=", "|=", "^=", ">>=", "<<="]);
const KEYWORDS = new Set(["False", "None", "True", "and", "as", "assert", "async", "await", "break", "class", "continue", "def", "del", "elif", "else", "except", "finally", "for", "from", "global", "if", "import", "in", "is", "lambda", "nonlocal", "not", "or", "pass", "raise", "return", "try", "while", "with", "yield"]);

export function parsePython(source: string): Stmt[] {
  return new Parser(tokenize(source)).file();
}

/** Parse one expression (f-string replacement fields). */
function parseExpression(text: string, line: number): Expr {
  const toks = tokenize(text.trim()).map((t) => ({ ...t, line: line + t.line - 1 }));
  const p = new Parser(toks);
  const e = p.testlistStarExpr();
  p.skipNewlines();
  if (!p.at("eof")) throw new PySyntaxError("f-string: invalid expression", line);
  return e;
}

/** Split an f-string body into literal text and replacement fields. */
export function parseFString(body: string, raw: boolean, line: number): FPart[] {
  const parts: FPart[] = [];
  let text = "";
  const flush = () => {
    if (text) parts.push(raw ? text : unescape(text, line));
    text = "";
  };
  let i = 0;
  while (i < body.length) {
    const c = body[i];
    if (c === "{" && body[i + 1] === "{") {
      text += "{";
      i += 2;
      continue;
    }
    if (c === "}" && body[i + 1] === "}") {
      text += "}";
      i += 2;
      continue;
    }
    if (c === "}") throw new PySyntaxError("f-string: single '}' is not allowed", line);
    if (c !== "{") {
      text += c;
      i += 1;
      continue;
    }
    flush();
    // Find the end of the expression: !conversion, :spec or } at depth 0.
    let j = i + 1;
    let depth = 0;
    let quote: string | null = null;
    while (j < body.length) {
      const ch = body[j];
      if (quote) {
        if (ch === quote) quote = null;
        j += 1;
        continue;
      }
      if (ch === "'" || ch === '"') quote = ch;
      else if (ch === "(" || ch === "[" || ch === "{") depth += 1;
      else if ((ch === ")" || ch === "]" || ch === "}") && depth > 0) depth -= 1;
      else if (depth === 0 && (ch === "}" || ch === ":" || (ch === "!" && body[j + 1] !== "="))) break;
      j += 1;
    }
    if (j >= body.length) throw new PySyntaxError("f-string: expecting '}'", line);
    let exprText = body.slice(i + 1, j);
    let debug: string | undefined;
    const dm = /^([\s\S]*?[^=!<>])=(\s*)$/.exec(exprText);
    if (dm) {
      debug = exprText;
      exprText = dm[1];
    }
    if (!exprText.trim()) throw new PySyntaxError("f-string: empty expression not allowed", line);
    const expr = parseExpression(exprText, line);
    let conversion: "r" | "s" | "a" | null = null;
    if (body[j] === "!") {
      const conv = body[j + 1];
      if (conv !== "r" && conv !== "s" && conv !== "a") throw new PySyntaxError("f-string: invalid conversion character: expected 's', 'r', or 'a'", line);
      conversion = conv;
      j += 2;
    }
    let spec: FPart[] | null = null;
    if (body[j] === ":") {
      let k = j + 1;
      let nest = 0;
      while (k < body.length && (body[k] !== "}" || nest > 0)) {
        if (body[k] === "{") nest += 1;
        if (body[k] === "}") nest -= 1;
        k += 1;
      }
      if (k >= body.length) throw new PySyntaxError("f-string: expecting '}'", line);
      spec = parseFString(body.slice(j + 1, k), true, line);
      j = k;
    }
    if (body[j] !== "}") throw new PySyntaxError("f-string: expecting '}'", line);
    parts.push({ expr, conversion: conversion ?? (debug && !spec ? "r" : null), spec, debug });
    i = j + 1;
  }
  flush();
  return parts;
}

class Parser {
  private pos = 0;
  constructor(private readonly toks: Tok[]) {}

  // ---------------------------------------------------------------- tokens
  private peek(offset = 0): Tok {
    return this.toks[Math.min(this.pos + offset, this.toks.length - 1)];
  }
  private next(): Tok {
    const t = this.peek();
    if (this.pos < this.toks.length - 1) this.pos += 1;
    return t;
  }
  at(kind: Tok["kind"], value?: string): boolean {
    const t = this.peek();
    return t.kind === kind && (value === undefined || t.value === value);
  }
  private atOp(value: string): boolean {
    return this.at("op", value);
  }
  private atKw(value: string): boolean {
    return this.at("name", value);
  }
  private eatOp(value: string): boolean {
    if (!this.atOp(value)) return false;
    this.next();
    return true;
  }
  private eatKw(value: string): boolean {
    if (!this.atKw(value)) return false;
    this.next();
    return true;
  }
  private fail(message = "invalid syntax", tok = this.peek()): never {
    throw new PySyntaxError(message, tok.line);
  }
  private expectOp(value: string, message?: string): Tok {
    if (!this.atOp(value)) this.fail(message ?? (this.at("newline") || this.at("eof") ? `expected '${value}'` : "invalid syntax"));
    return this.next();
  }
  private expectKw(value: string): Tok {
    if (!this.atKw(value)) this.fail(`expected '${value}'`);
    return this.next();
  }
  private expectName(): string {
    const t = this.peek();
    if (t.kind !== "name" || KEYWORDS.has(t.value)) this.fail("invalid syntax");
    this.next();
    return t.value;
  }
  skipNewlines() {
    while (this.at("newline")) this.next();
  }

  // ------------------------------------------------------------ statements
  file(): Stmt[] {
    const body: Stmt[] = [];
    this.skipNewlines();
    while (!this.at("eof")) {
      if (this.at("indent")) this.fail("unexpected indent");
      body.push(...this.statement());
      this.skipNewlines();
    }
    return body;
  }

  private statement(): Stmt[] {
    const t = this.peek();
    if (t.kind === "name") {
      switch (t.value) {
        case "if":
          return [this.ifStmt()];
        case "while":
          return [this.whileStmt()];
        case "for":
          return [this.forStmt()];
        case "def":
          return [this.defStmt([])];
        case "try":
          return [this.tryStmt()];
        case "with":
          return [this.withStmt()];
        case "class":
          this.fail("class definitions aren't supported in the lab's Python subset: use functions and dictionaries");
          break;
        case "async":
        case "await":
        case "yield":
          this.fail(`'${t.value}' isn't supported in the lab's Python subset`);
          break;
        case "match":
          if (this.peek(1).kind === "name" || this.peek(1).kind === "number") this.fail("'match' statements aren't supported in the lab's Python subset");
          break;
      }
    }
    if (this.atOp("@")) {
      const decorators: Expr[] = [];
      while (this.eatOp("@")) {
        decorators.push(this.test());
        this.expect("newline");
        this.skipNewlines();
      }
      if (!this.atKw("def")) this.fail("decorators are only supported on functions");
      return [this.defStmt(decorators)];
    }
    return this.simpleStatements();
  }

  private expect(kind: Tok["kind"]) {
    if (!this.at(kind)) this.fail(kind === "newline" ? "invalid syntax" : `expected ${kind}`);
    this.next();
  }

  private simpleStatements(): Stmt[] {
    const out: Stmt[] = [this.smallStatement()];
    while (this.eatOp(";")) {
      if (this.at("newline") || this.at("eof")) break;
      out.push(this.smallStatement());
    }
    if (!this.at("eof")) this.expect("newline");
    return out;
  }

  private block(): Stmt[] {
    this.expectOp(":", "expected ':'");
    if (!this.at("newline")) return this.simpleStatements();
    this.next();
    this.skipNewlines();
    if (!this.at("indent")) this.fail("expected an indented block");
    this.next();
    const body: Stmt[] = [];
    while (!this.at("dedent") && !this.at("eof")) {
      body.push(...this.statement());
      this.skipNewlines();
    }
    if (this.at("dedent")) this.next();
    return body;
  }

  private ifStmt(): Stmt {
    const line = this.next().line;
    const test = this.namedTest();
    const body = this.block();
    let orelse: Stmt[] = [];
    if (this.atKw("elif")) {
      orelse = [this.ifStmt()];
    } else if (this.eatKw("else")) {
      orelse = this.block();
    }
    return { k: "if", test, body, orelse, line };
  }

  private whileStmt(): Stmt {
    const line = this.next().line;
    const test = this.namedTest();
    const body = this.block();
    const orelse = this.eatKw("else") ? this.block() : [];
    return { k: "while", test, body, orelse, line };
  }

  private forStmt(): Stmt {
    const line = this.next().line;
    const target = this.targetList();
    this.expectKw("in");
    const iter = this.testlist();
    const body = this.block();
    const orelse = this.eatKw("else") ? this.block() : [];
    return { k: "for", target, iter, body, orelse, line };
  }

  private defStmt(decorators: Expr[]): Stmt {
    const line = this.expectKw("def").line;
    const name = this.expectName();
    this.expectOp("(");
    const params = this.params(")", true);
    this.expectOp(")");
    if (this.eatOp("->")) this.test();
    const body = this.block();
    const first = body[0];
    const doc = first && first.k === "expr" && first.value.k === "const" && typeof first.value.value === "string" ? first.value.value : null;
    return { k: "def", name, params, body, decorators, doc, line };
  }

  private params(close: string, annotations: boolean): Param[] {
    const params: Param[] = [];
    let kwOnly = false;
    while (!this.atOp(close)) {
      if (this.eatOp("/")) {
        if (!this.eatOp(",")) break;
        continue;
      }
      if (this.eatOp("**")) {
        params.push({ name: this.expectName(), kind: "varkw", default: null });
        if (annotations && this.eatOp(":")) this.test();
      } else if (this.eatOp("*")) {
        kwOnly = true;
        if (this.at("name")) {
          params.push({ name: this.expectName(), kind: "varargs", default: null });
          if (annotations && this.eatOp(":")) this.test();
        }
      } else {
        const name = this.expectName();
        if (annotations && this.eatOp(":")) this.test();
        const dflt = this.eatOp("=") ? this.test() : null;
        if (!dflt && !kwOnly && params.some((p) => p.kind === "pos" && p.default)) this.fail("non-default argument follows default argument");
        params.push({ name, kind: kwOnly ? "kwonly" : "pos", default: dflt });
      }
      if (!this.eatOp(",")) break;
    }
    const names = params.map((p) => p.name);
    const dup = names.find((n, i) => names.indexOf(n) !== i);
    if (dup) this.fail(`duplicate argument '${dup}' in function definition`);
    return params;
  }

  private tryStmt(): Stmt {
    const line = this.next().line;
    const body = this.block();
    const handlers: Handler[] = [];
    while (this.atKw("except")) {
      const hline = this.next().line;
      let type: Expr | null = null;
      let name: string | null = null;
      if (!this.atOp(":")) {
        type = this.test();
        if (this.atOp(",")) {
          const items = [type];
          while (this.eatOp(",")) items.push(this.test());
          type = { k: "tuple", items, line: hline };
        }
        if (this.eatKw("as")) name = this.expectName();
      }
      handlers.push({ type, name, body: this.block(), line: hline });
    }
    const orelse = handlers.length && this.eatKw("else") ? this.block() : [];
    const finalbody = this.eatKw("finally") ? this.block() : [];
    if (!handlers.length && !finalbody.length) this.fail("expected 'except' or 'finally' block");
    return { k: "try", body, handlers, orelse, finalbody, line };
  }

  private withStmt(): Stmt {
    const line = this.next().line;
    const items: { expr: Expr; target: Expr | null }[] = [];
    do {
      const expr = this.test();
      const target = this.eatKw("as") ? this.target() : null;
      items.push({ expr, target });
    } while (this.eatOp(","));
    return { k: "with", items, body: this.block(), line };
  }

  private smallStatement(): Stmt {
    const t = this.peek();
    const line = t.line;
    if (t.kind === "name") {
      switch (t.value) {
        case "pass":
          this.next();
          return { k: "pass", line };
        case "break":
          this.next();
          return { k: "break", line };
        case "continue":
          this.next();
          return { k: "continue", line };
        case "return": {
          this.next();
          const value = this.at("newline") || this.atOp(";") || this.at("eof") ? null : this.testlistStarExpr();
          return { k: "return", value, line };
        }
        case "raise": {
          this.next();
          if (this.at("newline") || this.atOp(";") || this.at("eof")) return { k: "raise", exc: null, cause: null, line };
          const exc = this.test();
          const cause = this.eatKw("from") ? this.test() : null;
          return { k: "raise", exc, cause, line };
        }
        case "global":
        case "nonlocal": {
          this.next();
          const names = [this.expectName()];
          while (this.eatOp(",")) names.push(this.expectName());
          return t.value === "global" ? { k: "global", names, line } : { k: "nonlocal", names, line };
        }
        case "del": {
          this.next();
          const targets = [this.target()];
          while (this.eatOp(",")) {
            if (this.at("newline")) break;
            targets.push(this.target());
          }
          return { k: "del", targets, line };
        }
        case "assert": {
          this.next();
          const test = this.test();
          const msg = this.eatOp(",") ? this.test() : null;
          return { k: "assert", test, msg, line };
        }
        case "import": {
          this.next();
          const names: { name: string; asname: string | null }[] = [];
          do {
            const name = this.dottedName();
            names.push({ name, asname: this.eatKw("as") ? this.expectName() : null });
          } while (this.eatOp(","));
          return { k: "import", names, line };
        }
        case "from": {
          this.next();
          let module = "";
          while (this.atOp(".")) module += this.next().value;
          if (!this.atKw("import")) module += this.dottedName();
          this.expectKw("import");
          const names: { name: string; asname: string | null }[] = [];
          if (this.eatOp("*")) {
            names.push({ name: "*", asname: null });
          } else {
            const paren = this.eatOp("(");
            do {
              if (paren && this.atOp(")")) break;
              const name = this.expectName();
              names.push({ name, asname: this.eatKw("as") ? this.expectName() : null });
            } while (this.eatOp(","));
            if (paren) this.expectOp(")");
          }
          return { k: "from", module, names, line };
        }
      }
    }
    const first = this.testlistStarExpr();
    if (this.atOp("=")) {
      const targets = [first];
      let value = first;
      while (this.eatOp("=")) {
        value = this.atKw("yield") ? this.fail("'yield' isn't supported in the lab's Python subset") : this.testlistStarExpr();
        targets.push(value);
      }
      targets.pop();
      for (const target of targets) this.checkTarget(target);
      return { k: "assign", targets, value, line };
    }
    const tok = this.peek();
    if (tok.kind === "op" && AUG_OPS.has(tok.value)) {
      this.next();
      if (first.k !== "name" && first.k !== "attr" && first.k !== "index") this.fail("'tuple' is an illegal expression for augmented assignment");
      const value = this.testlistStarExpr();
      return { k: "augassign", target: first, op: tok.value.slice(0, -1), value, line };
    }
    if (this.atOp(":")) {
      this.next();
      this.test();
      this.checkTarget(first);
      const value = this.eatOp("=") ? this.testlistStarExpr() : null;
      return { k: "annassign", target: first, value, line };
    }
    return { k: "expr", value: first, line };
  }

  private checkTarget(e: Expr) {
    if (e.k === "name" || e.k === "attr" || e.k === "index") return;
    if (e.k === "tuple" || e.k === "list") {
      for (const item of e.items) this.checkTarget(item.k === "starred" ? item.value : item);
      return;
    }
    if (e.k === "call") this.fail("cannot assign to function call here. Maybe you meant '==' instead of '='?");
    if (e.k === "const") this.fail("cannot assign to literal here. Maybe you meant '==' instead of '='?");
    this.fail("cannot assign to expression here. Maybe you meant '==' instead of '='?");
  }

  private dottedName(): string {
    let name = this.expectName();
    while (this.eatOp(".")) name += `.${this.expectName()}`;
    return name;
  }

  /** A single assignment target (for `as`, `del`). */
  private target(): Expr {
    const e = this.expr();
    this.checkTarget(e);
    return e;
  }

  /** for-loop / comprehension targets: a, b or (a, b). */
  private targetList(): Expr {
    const line = this.peek().line;
    const items = [this.starOr(() => this.expr())];
    if (!this.atOp(",")) {
      this.checkTarget(items[0]);
      return items[0];
    }
    while (this.eatOp(",")) {
      if (this.atKw("in") || this.atOp("=")) break;
      items.push(this.starOr(() => this.expr()));
    }
    const t: Expr = { k: "tuple", items, line };
    this.checkTarget(t);
    return t;
  }

  // ----------------------------------------------------------- expressions
  private starOr(parse: () => Expr): Expr {
    if (this.atOp("*")) {
      const line = this.next().line;
      return { k: "starred", value: this.expr(), line };
    }
    return parse();
  }

  testlistStarExpr(): Expr {
    const line = this.peek().line;
    const first = this.starOr(() => this.test());
    if (!this.atOp(",")) return first;
    const items = [first];
    while (this.eatOp(",")) {
      if (this.endOfList()) break;
      items.push(this.starOr(() => this.test()));
    }
    return { k: "tuple", items, line };
  }

  private endOfList(): boolean {
    const t = this.peek();
    return t.kind === "newline" || t.kind === "eof" || (t.kind === "op" && ["=", ")", "]", "}", ":", ";"].includes(t.value)) || (t.kind === "op" && AUG_OPS.has(t.value));
  }

  private testlist(): Expr {
    const line = this.peek().line;
    const first = this.test();
    if (!this.atOp(",")) return first;
    const items = [first];
    while (this.eatOp(",")) {
      if (this.endOfList()) break;
      items.push(this.test());
    }
    return { k: "tuple", items, line };
  }

  private namedTest(): Expr {
    const e = this.test();
    if (this.atOp(":=")) this.fail("the walrus operator ':=' isn't supported in the lab's Python subset");
    return e;
  }

  test(): Expr {
    if (this.atKw("lambda")) return this.lambda();
    const line = this.peek().line;
    const body = this.orTest();
    if (this.atKw("if") ) {
      // Conditional expression (not a comprehension's if: those are parsed by comprehension()).
      this.next();
      const test = this.orTest();
      this.expectKw("else");
      const orelse = this.test();
      return { k: "ifexp", test, body, orelse, line };
    }
    return body;
  }

  /** test without a conditional expression (comprehension conditions). */
  private testNoCond(): Expr {
    if (this.atKw("lambda")) return this.lambda();
    return this.orTest();
  }

  private lambda(): Expr {
    const line = this.next().line;
    const params = this.params(":", false);
    this.expectOp(":");
    return { k: "lambda", params, body: this.test(), line };
  }

  private orTest(): Expr {
    const line = this.peek().line;
    const first = this.andTest();
    if (!this.atKw("or")) return first;
    const values = [first];
    while (this.eatKw("or")) values.push(this.andTest());
    return { k: "bool", op: "or", values, line };
  }

  private andTest(): Expr {
    const line = this.peek().line;
    const first = this.notTest();
    if (!this.atKw("and")) return first;
    const values = [first];
    while (this.eatKw("and")) values.push(this.notTest());
    return { k: "bool", op: "and", values, line };
  }

  private notTest(): Expr {
    if (this.atKw("not")) {
      const line = this.next().line;
      return { k: "unary", op: "not", operand: this.notTest(), line };
    }
    return this.comparison();
  }

  private comparison(): Expr {
    const line = this.peek().line;
    const left = this.expr();
    const ops: string[] = [];
    const rights: Expr[] = [];
    for (;;) {
      const t = this.peek();
      let op: string | null = null;
      if (t.kind === "op" && COMPARE_OPS.has(t.value)) {
        op = t.value;
        this.next();
      } else if (t.kind === "name" && t.value === "in") {
        op = "in";
        this.next();
      } else if (t.kind === "name" && t.value === "not" && this.peek(1).kind === "name" && this.peek(1).value === "in") {
        op = "not in";
        this.next();
        this.next();
      } else if (t.kind === "name" && t.value === "is") {
        this.next();
        op = this.eatKw("not") ? "is not" : "is";
      }
      if (!op) break;
      ops.push(op);
      rights.push(this.expr());
    }
    return ops.length ? { k: "compare", left, ops, rights, line } : left;
  }

  private binary(next: () => Expr, ops: string[]): Expr {
    let left = next();
    for (;;) {
      const t = this.peek();
      if (t.kind !== "op" || !ops.includes(t.value)) return left;
      this.next();
      left = { k: "bin", op: t.value, left, right: next(), line: t.line };
    }
  }

  private expr(): Expr {
    return this.binary(() => this.xorExpr(), ["|"]);
  }
  private xorExpr(): Expr {
    return this.binary(() => this.andExpr(), ["^"]);
  }
  private andExpr(): Expr {
    return this.binary(() => this.shiftExpr(), ["&"]);
  }
  private shiftExpr(): Expr {
    return this.binary(() => this.arith(), ["<<", ">>"]);
  }
  private arith(): Expr {
    return this.binary(() => this.term(), ["+", "-"]);
  }
  private term(): Expr {
    return this.binary(() => this.factor(), ["*", "/", "//", "%", "@"]);
  }

  private factor(): Expr {
    const t = this.peek();
    if (t.kind === "op" && (t.value === "-" || t.value === "+" || t.value === "~")) {
      this.next();
      return { k: "unary", op: t.value as "-" | "+" | "~", operand: this.factor(), line: t.line };
    }
    return this.power();
  }

  private power(): Expr {
    const base = this.atomExpr();
    if (this.atOp("**")) {
      const line = this.next().line;
      return { k: "bin", op: "**", left: base, right: this.factor(), line };
    }
    return base;
  }

  private atomExpr(): Expr {
    let e = this.atom();
    for (;;) {
      const t = this.peek();
      if (t.kind !== "op") return e;
      if (t.value === "(") {
        this.next();
        e = { k: "call", func: e, args: this.callArgs(), line: t.line };
        this.expectOp(")", "'(' was never closed");
      } else if (t.value === "[") {
        this.next();
        e = { k: "index", value: e, index: this.subscripts(), line: t.line };
        this.expectOp("]", "'[' was never closed");
      } else if (t.value === ".") {
        this.next();
        const name = this.peek();
        if (name.kind !== "name") this.fail("invalid syntax");
        this.next();
        e = { k: "attr", value: e, attr: name.value, line: t.line };
      } else {
        return e;
      }
    }
  }

  private callArgs(): Arg[] {
    const args: Arg[] = [];
    while (!this.atOp(")")) {
      if (this.eatOp("**")) {
        args.push({ kind: "dstar", value: this.test() });
      } else if (this.eatOp("*")) {
        args.push({ kind: "star", value: this.test() });
      } else if (this.peek().kind === "name" && this.peek(1).kind === "op" && this.peek(1).value === "=") {
        const name = this.next().value;
        this.next();
        args.push({ kind: "kw", name, value: this.test() });
      } else {
        const line = this.peek().line;
        const value = this.test();
        if (this.atKw("for")) {
          args.push({ kind: "pos", value: { k: "comp", kind: "gen", elt: value, gens: this.comprehension(), line } });
        } else {
          if (args.some((a) => a.kind === "kw" || a.kind === "dstar")) this.fail("positional argument follows keyword argument");
          args.push({ kind: "pos", value });
        }
      }
      if (!this.eatOp(",")) break;
    }
    return args;
  }

  private subscripts(): Expr {
    const line = this.peek().line;
    const first = this.subscript();
    if (!this.atOp(",")) return first;
    const items = [first];
    while (this.eatOp(",")) {
      if (this.atOp("]")) break;
      items.push(this.subscript());
    }
    return { k: "tuple", items, line };
  }

  private subscript(): Expr {
    const line = this.peek().line;
    let lower: Expr | null = null;
    if (!this.atOp(":")) {
      lower = this.test();
      if (!this.atOp(":")) return lower;
    }
    this.expectOp(":");
    const upper = this.atOp(":") || this.atOp("]") || this.atOp(",") ? null : this.test();
    let step: Expr | null = null;
    if (this.eatOp(":")) step = this.atOp("]") || this.atOp(",") ? null : this.test();
    return { k: "slice", lower, upper, step, line };
  }

  private comprehension(): Comprehension[] {
    const gens: Comprehension[] = [];
    while (this.eatKw("for")) {
      const target = this.targetList();
      this.expectKw("in");
      const iter = this.orTest();
      const ifs: Expr[] = [];
      while (this.atKw("if")) {
        this.next();
        ifs.push(this.testNoCond());
      }
      gens.push({ target, iter, ifs });
    }
    return gens;
  }

  private atom(): Expr {
    const t = this.peek();
    const line = t.line;
    if (t.kind === "number") {
      this.next();
      const text = t.value;
      const value = /^0[xX]/.test(text) ? parseInt(text.slice(2), 16) : /^0[oO]/.test(text) ? parseInt(text.slice(2), 8) : /^0[bB]/.test(text) ? parseInt(text.slice(2), 2) : Number(text);
      return { k: "const", value, float: t.float, line };
    }
    if (t.kind === "string") {
      const parts: FPart[] = [];
      let fstring = false;
      while (this.at("string")) {
        const s = this.next();
        if (s.fstring) {
          fstring = true;
          parts.push(...parseFString(s.value, Boolean(s.raw), s.line));
        } else {
          parts.push(s.value);
        }
      }
      if (!fstring) return { k: "const", value: parts.join(""), line };
      return { k: "fstr", parts, line };
    }
    if (t.kind === "name") {
      if (t.value === "True" || t.value === "False") {
        this.next();
        return { k: "const", value: t.value === "True", line };
      }
      if (t.value === "None") {
        this.next();
        return { k: "const", value: null, line };
      }
      if (KEYWORDS.has(t.value)) this.fail("invalid syntax");
      this.next();
      return { k: "name", id: t.value, line };
    }
    if (t.kind === "op") {
      if (t.value === "(") {
        this.next();
        if (this.eatOp(")")) return { k: "tuple", items: [], line };
        const first = this.starOr(() => this.test());
        if (this.atKw("for")) {
          const gens = this.comprehension();
          this.expectOp(")", "'(' was never closed");
          return { k: "comp", kind: "gen", elt: first, gens, line };
        }
        if (this.eatOp(")")) return first.k === "starred" ? this.fail("cannot use starred expression here") : first;
        const items = [first];
        while (this.eatOp(",")) {
          if (this.atOp(")")) break;
          items.push(this.starOr(() => this.test()));
        }
        this.expectOp(")", "'(' was never closed");
        return { k: "tuple", items, line };
      }
      if (t.value === "[") {
        this.next();
        if (this.eatOp("]")) return { k: "list", items: [], line };
        const first = this.starOr(() => this.test());
        if (this.atKw("for")) {
          const gens = this.comprehension();
          this.expectOp("]", "'[' was never closed");
          return { k: "comp", kind: "list", elt: first, gens, line };
        }
        const items = [first];
        while (this.eatOp(",")) {
          if (this.atOp("]")) break;
          items.push(this.starOr(() => this.test()));
        }
        this.expectOp("]", "'[' was never closed");
        return { k: "list", items, line };
      }
      if (t.value === "{") {
        this.next();
        if (this.eatOp("}")) return { k: "dict", entries: [], line };
        if (this.eatOp("**")) {
          const entries: { key: Expr | null; value: Expr }[] = [{ key: null, value: this.expr() }];
          this.dictRest(entries);
          return { k: "dict", entries, line };
        }
        const first = this.starOr(() => this.test());
        if (this.eatOp(":")) {
          const value = this.test();
          if (this.atKw("for")) {
            const gens = this.comprehension();
            this.expectOp("}", "'{' was never closed");
            return { k: "comp", kind: "dict", elt: first, value, gens, line };
          }
          const entries: { key: Expr | null; value: Expr }[] = [{ key: first, value }];
          this.dictRest(entries);
          return { k: "dict", entries, line };
        }
        if (this.atKw("for")) {
          const gens = this.comprehension();
          this.expectOp("}", "'{' was never closed");
          return { k: "comp", kind: "set", elt: first, gens, line };
        }
        const items = [first];
        while (this.eatOp(",")) {
          if (this.atOp("}")) break;
          items.push(this.starOr(() => this.test()));
        }
        this.expectOp("}", "'{' was never closed");
        return { k: "set", items, line };
      }
      if (t.value === "." && this.peek(1).value === "." && this.peek(2).value === ".") {
        this.next();
        this.next();
        this.next();
        return { k: "const", value: null, line };
      }
    }
    if (t.kind === "indent") this.fail("unexpected indent");
    if (t.kind === "newline" || t.kind === "eof") this.fail("invalid syntax");
    this.fail("invalid syntax");
  }

  private dictRest(entries: { key: Expr | null; value: Expr }[]) {
    while (this.eatOp(",")) {
      if (this.atOp("}")) break;
      if (this.eatOp("**")) {
        entries.push({ key: null, value: this.expr() });
        continue;
      }
      const key = this.test();
      this.expectOp(":", "':' expected after dictionary key");
      entries.push({ key, value: this.test() });
    }
    this.expectOp("}", "'{' was never closed");
  }
}
