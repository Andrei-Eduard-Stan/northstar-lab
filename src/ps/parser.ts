// Recursive-descent parser for the supported PowerShell subset. Like
// PowerShell itself it is mode-aware: command arguments are parsed in
// argument mode (barewords are strings, `-Name` is a parameter) and
// everything else in expression mode.

import type {
  AttributeAst,
  CommandAst,
  CommandElement,
  Expr,
  ParamAst,
  ParamBlockAst,
  PipelineElement,
  PipelineStmt,
  Redirection,
  ScriptBlockAst,
  SourceText,
  Stmt,
  SwitchClause,
  TypeName,
  UnaryOp,
} from "./ast";

export class ParseError extends Error {
  readonly offset: number;
  readonly length: number;
  readonly incomplete: boolean;
  readonly source: SourceText;
  constructor(message: string, source: SourceText, offset: number, incomplete = false, length = 1) {
    super(message);
    this.name = "ParseError";
    this.offset = offset;
    this.incomplete = incomplete;
    this.source = source;
    this.length = length;
  }
}

const isDash = (c: string) => c === "-" || c === "\u2013" || c === "\u2014" || c === "\u2015";
const isSQuote = (c: string) => c === "'" || c === "\u2018" || c === "\u2019" || c === "\u201a" || c === "\u201b";
const isDQuote = (c: string) => c === '"' || c === "\u201c" || c === "\u201d" || c === "\u201e";
const isDigit = (c: string) => c >= "0" && c <= "9";
const isIdentStart = (c: string) => c !== "" && /[\p{L}_]/u.test(c);
const isIdentChar = (c: string) => c !== "" && /[\p{L}\p{N}_]/u.test(c);
const isSpace = (c: string) => c === " " || c === "\t" || c === "\f" || c === "\v" || c === "\u00a0" || c === "\ufeff";
const isNewline = (c: string) => c === "\n" || c === "\r";

const COMPARISON = [
  "eq", "ne", "gt", "ge", "lt", "le", "like", "notlike", "match", "notmatch",
  "contains", "notcontains", "in", "notin", "replace", "split",
];
const DASH_OPS = new Map<string, number>();
for (const op of ["and", "or", "xor"]) DASH_OPS.set(op, 1);
for (const op of ["band", "bor", "bxor", "shl", "shr"]) DASH_OPS.set(op, 2);
for (const op of [...COMPARISON, "join", "is", "isnot", "as"]) DASH_OPS.set(op, 3);
for (const op of COMPARISON) {
  DASH_OPS.set(`c${op}`, 3);
  DASH_OPS.set(`i${op}`, 3);
}
DASH_OPS.set("f", 6);

const SCOPES = new Set(["global", "script", "local", "private", "env", "using", "variable", "function", "alias"]);

const STATEMENT_KEYWORDS = new Set([
  "if", "foreach", "for", "while", "do", "switch", "function", "filter", "return", "break", "continue",
  "throw", "exit", "try", "trap", "class", "enum", "workflow", "configuration", "data",
]);

export function parseScript(text: string, name: string | null = null): ScriptBlockAst {
  const parser = new Parser({ name, text });
  return parser.parseTopLevel();
}

class Parser {
  private pos = 0;
  private readonly src: string;
  private readonly source: SourceText;

  constructor(source: SourceText) {
    this.source = source;
    this.src = source.text;
  }

  // ------------------------------------------------------------ helpers
  private peek(offset = 0): string {
    return this.src[this.pos + offset] ?? "";
  }

  private atEnd(): boolean {
    return this.pos >= this.src.length;
  }

  private error(message: string, offset = this.pos, length = 1): never {
    throw new ParseError(message, this.source, offset, false, length);
  }

  private incomplete(message: string, offset = this.pos): never {
    throw new ParseError(message, this.source, offset, true);
  }

  private tokenAt(offset = this.pos): string {
    let end = offset;
    while (end < this.src.length && !isSpace(this.src[end]) && !isNewline(this.src[end]) && end - offset < 30) end += 1;
    return this.src.slice(offset, Math.max(end, offset + 1));
  }

  /** Skip spaces, comments and line continuations; optionally newlines too. */
  private skip(newlines: boolean): void {
    for (;;) {
      const c = this.peek();
      if (isSpace(c)) this.pos += 1;
      else if (c === "`" && isNewline(this.peek(1))) {
        this.pos += this.peek(1) === "\r" && this.peek(2) === "\n" ? 3 : 2;
      } else if (newlines && isNewline(c)) this.pos += 1;
      else if (c === "<" && this.peek(1) === "#") {
        const close = this.src.indexOf("#>", this.pos + 2);
        if (close < 0) this.incomplete("The string is missing the terminator: #>.");
        this.pos = close + 2;
      } else if (c === "#") {
        while (!this.atEnd() && !isNewline(this.peek())) this.pos += 1;
      } else return;
    }
  }

  private skipNewlinesAndSemis(): void {
    for (;;) {
      this.skip(true);
      if (this.peek() === ";") this.pos += 1;
      else return;
    }
  }

  private expect(char: string, message: string): void {
    if (this.peek() === char) {
      this.pos += 1;
      return;
    }
    if (this.atEnd()) this.incomplete(message);
    this.error(message);
  }

  /** Read a keyword at the current position without consuming it. */
  private peekWord(): string {
    let end = this.pos;
    while (end < this.src.length && (isIdentChar(this.src[end]) || this.src[end] === "-")) end += 1;
    return this.src.slice(this.pos, end);
  }

  private peekKeyword(): string | null {
    let end = this.pos;
    while (end < this.src.length && isIdentChar(this.src[end])) end += 1;
    if (end === this.pos) return null;
    const next = this.src[end] ?? "";
    if (next === "-" || next === "." || next === "\\" || next === ":" || isIdentChar(next)) return null;
    return this.src.slice(this.pos, end).toLowerCase();
  }

  private consumeWord(word: string): void {
    this.pos += word.length;
  }

  // ---------------------------------------------------------- top level
  parseTopLevel(): ScriptBlockAst {
    const block = this.parseScriptBlockBody(null, 0);
    this.skipNewlinesAndSemis();
    if (!this.atEnd()) this.error(`Unexpected token '${this.tokenAt()}' in expression or statement.`);
    return block;
  }

  private extractSynopsis(from: number, to: number): string | null {
    const slice = this.src.slice(from, to);
    const m = /\.SYNOPSIS\s*\r?\n([\s\S]*?)(?:\r?\n\s*\.[A-Z]+|#>)/i.exec(slice);
    return m ? m[1].trim().replace(/\s+/g, " ") : null;
  }

  private parseScriptBlockBody(close: "}" | null, start: number): ScriptBlockAst {
    const bodyStart = this.pos;
    this.skipNewlinesAndSemis();
    let paramBlock: ParamBlockAst | null = null;
    const attrStart = this.pos;
    const attributes: AttributeAst[] = [];
    while (this.peek() === "[") {
      const save = this.pos;
      try {
        attributes.push(this.parseAttribute());
        this.skip(true);
      } catch {
        this.pos = save;
        break;
      }
    }
    if (this.peekKeyword() === "param") {
      paramBlock = this.parseParamBlock(attributes);
    } else {
      this.pos = attrStart;
    }
    this.skipNewlinesAndSemis();
    let begin: Stmt[] | null = null;
    let process: Stmt[] | null = null;
    let end: Stmt[] | null = null;
    const named = this.peekKeyword();
    const afterWord = () => {
      const save = this.pos;
      this.consumeWord(named as string);
      this.skip(true);
      const ok = this.peek() === "{";
      this.pos = save;
      return ok;
    };
    if ((named === "begin" || named === "process" || named === "end") && afterWord()) {
      for (;;) {
        this.skipNewlinesAndSemis();
        const word = this.peekKeyword();
        if (word !== "begin" && word !== "process" && word !== "end") break;
        this.consumeWord(word);
        this.skip(true);
        const body = this.parseBlock(`Missing open brace for the ${word} block.`);
        if (word === "begin") begin = body;
        else if (word === "process") process = body;
        else end = body;
      }
      this.skipNewlinesAndSemis();
      if (close && this.peek() !== close && !this.atEnd()) {
        this.error(`Unexpected token '${this.tokenAt()}' in a script block with named blocks.`);
      }
    } else {
      end = this.parseStatementList(close);
    }
    const synopsis = this.extractSynopsis(bodyStart, this.pos);
    return {
      kind: "ScriptBlock",
      source: this.source,
      paramBlock,
      beginBlock: begin,
      processBlock: process,
      endBlock: end,
      synopsis,
      start,
      end: this.pos,
    };
  }

  private parseBlock(message: string): Stmt[] {
    this.skip(true);
    if (this.peek() !== "{") {
      if (this.atEnd()) this.incomplete(message);
      this.error(message);
    }
    this.pos += 1;
    const body = this.parseStatementList("}");
    this.skipNewlinesAndSemis();
    this.expect("}", "Missing closing '}' in statement block or type definition.");
    return body;
  }

  private parseStatementList(close: "}" | ")" | null): Stmt[] {
    const statements: Stmt[] = [];
    for (;;) {
      this.skipNewlinesAndSemis();
      if (this.atEnd()) {
        if (close) this.incomplete(close === "}" ? "Missing closing '}' in statement block or type definition." : "Missing closing ')' in expression.");
        break;
      }
      const c = this.peek();
      if (close && c === close) break;
      if (c === "}" || c === ")") this.error(`Unexpected token '${c}' in expression or statement.`);
      statements.push(this.parseStatement());
      this.skip(false);
      const next = this.peek();
      if (next === ";" || isNewline(next) || this.atEnd()) continue;
      if (close && next === close) continue;
      if (next === "}" || next === ")") continue;
      this.error(`Unexpected token '${this.tokenAt()}' in expression or statement.`);
    }
    return statements;
  }

  // ---------------------------------------------------------- statements
  private parseStatement(): Stmt {
    this.skip(false);
    const start = this.pos;
    let label: string | null = null;
    if (this.peek() === ":" && isIdentStart(this.peek(1))) {
      this.pos += 1;
      let end = this.pos;
      while (isIdentChar(this.src[end] ?? "")) end += 1;
      label = this.src.slice(this.pos, end);
      this.pos = end;
      this.skip(true);
    }
    const kw = this.peekKeyword();
    if (kw && STATEMENT_KEYWORDS.has(kw)) {
      switch (kw) {
        case "if":
          return this.parseIf(start);
        case "foreach":
          if (this.lookaheadParen(kw)) return this.parseForeach(start, label);
          break;
        case "for":
          return this.parseFor(start, label);
        case "while":
          return this.parseWhile(start, label);
        case "do":
          return this.parseDo(start, label);
        case "switch":
          return this.parseSwitch(start, label);
        case "function":
        case "filter":
          return this.parseFunction(start, kw === "filter");
        case "return":
        case "throw":
        case "exit": {
          this.consumeWord(kw);
          this.skip(false);
          let value: Stmt | null = null;
          const n = this.peek();
          if (!this.atEnd() && !isNewline(n) && n !== ";" && n !== "}" && n !== ")") value = this.parsePipelineOrAssign();
          const kind = kw === "return" ? "Return" : kw === "throw" ? "Throw" : "Exit";
          return { kind, value, start, end: this.pos } as Stmt;
        }
        case "break":
        case "continue": {
          this.consumeWord(kw);
          this.skip(false);
          let flowLabel: string | null = null;
          if (isIdentStart(this.peek())) {
            let end = this.pos;
            while (isIdentChar(this.src[end] ?? "")) end += 1;
            flowLabel = this.src.slice(this.pos, end);
            this.pos = end;
          }
          return { kind: kw === "break" ? "Break" : "Continue", label: flowLabel, start, end: this.pos };
        }
        case "try":
          return this.parseTry(start);
        case "trap":
          this.error("The 'trap' statement isn't supported here. Use try/catch.");
          break;
        case "class":
        case "enum":
          this.error(`'${kw}' definitions aren't supported in this console yet.`);
          break;
        default:
          this.error(`The '${kw}' keyword isn't supported in this console.`);
      }
    }
    if (label) this.error("A loop label must be followed by foreach, for, while, do or switch.");
    return this.parsePipelineOrAssign();
  }

  private lookaheadParen(word: string): boolean {
    const save = this.pos;
    this.consumeWord(word);
    this.skip(true);
    const ok = this.peek() === "(";
    this.pos = save;
    return ok;
  }

  private parseCondition(keyword: string): Stmt {
    this.skip(true);
    this.expect("(", `Missing '(' after '${keyword}' in ${keyword} statement.`);
    this.skip(true);
    if (this.peek() === ")") this.error(`Missing condition in ${keyword} statement after '${keyword} ('.`);
    const condition = this.parsePipelineOrAssign();
    this.skip(true);
    this.expect(")", `Missing closing ')' after expression in '${keyword}' statement.`);
    return condition;
  }

  private parseIf(start: number): Stmt {
    this.consumeWord("if");
    const clauses: { condition: Stmt; body: Stmt[] }[] = [];
    const condition = this.parseCondition("if");
    clauses.push({ condition, body: this.parseBlock("Missing statement block after if ( condition ).") });
    let elseBody: Stmt[] | null = null;
    for (;;) {
      const save = this.pos;
      this.skip(true);
      const word = this.peekKeyword();
      if (word === "elseif") {
        this.consumeWord("elseif");
        const c = this.parseCondition("elseif");
        clauses.push({ condition: c, body: this.parseBlock("Missing statement block after elseif ( condition ).") });
      } else if (word === "else") {
        this.consumeWord("else");
        elseBody = this.parseBlock("Missing statement block after 'else' keyword.");
        break;
      } else {
        this.pos = save;
        break;
      }
    }
    return { kind: "If", clauses, elseBody, start, end: this.pos };
  }

  private parseForeach(start: number, label: string | null): Stmt {
    this.consumeWord("foreach");
    this.skip(true);
    this.expect("(", "Missing opening '(' after keyword 'foreach'.");
    this.skip(true);
    if (this.peek() !== "$") this.error("Missing variable name after foreach.");
    const variable = this.parseVariable();
    this.skip(true);
    if (this.peekKeyword() !== "in") this.error("Missing 'in' after variable in foreach loop.");
    this.consumeWord("in");
    this.skip(true);
    const iterable = this.parsePipelineOrAssign();
    this.skip(true);
    this.expect(")", "Missing closing ')' after expression in 'foreach' statement.");
    const body = this.parseBlock("Missing statement body in foreach loop.");
    return { kind: "Foreach", variable: variable.name, iterable, body, label, start, end: this.pos };
  }

  private parseFor(start: number, label: string | null): Stmt {
    this.consumeWord("for");
    this.skip(true);
    this.expect("(", "Missing opening '(' after keyword 'for'.");
    const part = (terminator: string): Stmt | null => {
      this.skip(true);
      if (this.peek() === terminator) return null;
      return this.parsePipelineOrAssign();
    };
    const init = part(";");
    this.skip(true);
    if (this.peek() === ";") this.pos += 1;
    const condition = part(";");
    this.skip(true);
    if (this.peek() === ";") this.pos += 1;
    const iterator = part(")");
    this.skip(true);
    this.expect(")", "Missing closing ')' after expression in 'for' statement.");
    const body = this.parseBlock("Missing statement body in for loop.");
    return { kind: "For", init, condition, iterator, body, label, start, end: this.pos };
  }

  private parseWhile(start: number, label: string | null): Stmt {
    this.consumeWord("while");
    const condition = this.parseCondition("while");
    const body = this.parseBlock("Missing statement body in while loop.");
    return { kind: "While", condition, body, label, start, end: this.pos };
  }

  private parseDo(start: number, label: string | null): Stmt {
    this.consumeWord("do");
    const body = this.parseBlock("Missing statement body in do loop.");
    this.skip(true);
    const word = this.peekKeyword();
    if (word !== "while" && word !== "until") {
      if (this.atEnd()) this.incomplete("Missing while or until keyword in do loop.");
      this.error("Missing while or until keyword in do loop.");
    }
    this.consumeWord(word);
    const condition = this.parseCondition(word);
    return { kind: "Do", body, condition, until: word === "until", label, start, end: this.pos };
  }

  private parseSwitch(start: number, label: string | null): Stmt {
    this.consumeWord("switch");
    let mode: "exact" | "wildcard" | "regex" = "exact";
    let caseSensitive = false;
    for (;;) {
      this.skip(true);
      if (!isDash(this.peek())) break;
      this.pos += 1;
      const word = this.peekWord().toLowerCase();
      this.consumeWord(word);
      if (word === "regex") mode = "regex";
      else if (word === "wildcard") mode = "wildcard";
      else if (word === "exact") mode = "exact";
      else if (word === "casesensitive") caseSensitive = true;
      else this.error(`Switch option '-${word}' isn't supported.`);
    }
    const subject = this.parseCondition("switch");
    this.skip(true);
    this.expect("{", "Missing '{' in switch statement.");
    const clauses: SwitchClause[] = [];
    for (;;) {
      this.skipNewlinesAndSemis();
      if (this.peek() === "}") {
        this.pos += 1;
        break;
      }
      if (this.atEnd()) this.incomplete("Missing closing '}' in switch statement.");
      let pattern: Expr | "default";
      if (this.peekKeyword() === "default") {
        this.consumeWord("default");
        pattern = "default";
      } else if (this.peek() === "{") {
        const s = this.pos;
        this.pos += 1;
        const block = this.parseScriptBlockBody("}", s);
        this.expect("}", "Missing closing '}' in statement block.");
        pattern = { kind: "ScriptBlockExpr", block: { ...block, start: s, end: this.pos }, start: s, end: this.pos };
      } else {
        pattern = this.parseArgElement();
      }
      const body = this.parseBlock("Missing statement block in switch clause.");
      clauses.push({ pattern, body });
    }
    return { kind: "Switch", subject, mode, caseSensitive, clauses, label, start, end: this.pos };
  }

  private parseTry(start: number): Stmt {
    this.consumeWord("try");
    const body = this.parseBlock("Missing statement block after 'try'.");
    const catches: { types: string[]; body: Stmt[] }[] = [];
    let finallyBody: Stmt[] | null = null;
    for (;;) {
      const save = this.pos;
      this.skip(true);
      const word = this.peekKeyword();
      if (word === "catch") {
        this.consumeWord("catch");
        const types: string[] = [];
        for (;;) {
          this.skip(true);
          if (this.peek() !== "[") break;
          types.push(this.parseTypeName().name);
          this.skip(true);
          if (this.peek() === ",") this.pos += 1;
        }
        catches.push({ types, body: this.parseBlock("Missing statement block in catch block.") });
      } else if (word === "finally") {
        this.consumeWord("finally");
        finallyBody = this.parseBlock("Missing statement block in finally block.");
        break;
      } else {
        this.pos = save;
        break;
      }
    }
    if (catches.length === 0 && !finallyBody) {
      if (this.atEnd()) this.incomplete("The Try statement is missing its Catch or Finally block.");
      this.error("The Try statement is missing its Catch or Finally block.");
    }
    return { kind: "Try", body, catches, finallyBody, start, end: this.pos };
  }

  private parseFunction(start: number, isFilter: boolean): Stmt {
    this.consumeWord(isFilter ? "filter" : "function");
    this.skip(false);
    let end = this.pos;
    while (end < this.src.length && !isSpace(this.src[end]) && !isNewline(this.src[end]) && this.src[end] !== "{" && this.src[end] !== "(") end += 1;
    let name = this.src.slice(this.pos, end);
    if (!name) this.error("Missing name after the function keyword.");
    this.pos = end;
    const scoped = /^(global|script|local|private):(.+)$/i.exec(name);
    if (scoped) name = scoped[2];
    this.skip(true);
    let simpleParams: ParamAst[] | null = null;
    if (this.peek() === "(") {
      const ps = this.pos;
      this.pos += 1;
      simpleParams = this.parseParamList();
      void ps;
      this.skip(true);
    }
    if (this.peek() !== "{") {
      if (this.atEnd()) this.incomplete("Missing function body in function declaration.");
      this.error("Missing function body in function declaration.");
    }
    const bodyStart = this.pos;
    this.pos += 1;
    const body = this.parseScriptBlockBody("}", bodyStart);
    this.skipNewlinesAndSemis();
    this.expect("}", "Missing closing '}' in statement block or type definition.");
    body.end = this.pos;
    if (simpleParams) {
      if (body.paramBlock) this.error("A function can't have both a parameter list and a param block.", bodyStart);
      body.paramBlock = { params: simpleParams, attributes: [], start: bodyStart, end: bodyStart };
    }
    let synopsis = body.synopsis;
    if (!synopsis) {
      const before = this.src.slice(Math.max(0, start - 4000), start);
      const m = /<#([\s\S]*?)#>\s*$/.exec(before);
      if (m) {
        const help = /\.SYNOPSIS\s*\r?\n([\s\S]*?)(?:\r?\n\s*\.[A-Z]+|$)/i.exec(m[1]);
        synopsis = help ? help[1].trim().replace(/\s+/g, " ") : null;
      }
    }
    return { kind: "Function", name, body: { ...body, synopsis, start: bodyStart }, isFilter, start, end: this.pos };
  }

  private parseParamBlock(attributes: AttributeAst[]): ParamBlockAst {
    const start = this.pos;
    this.consumeWord("param");
    this.skip(true);
    this.expect("(", "Missing '(' in param block.");
    const params = this.parseParamList();
    return { params, attributes, start, end: this.pos };
  }

  /** Parses parameters up to and including the closing ')'. */
  private parseParamList(): ParamAst[] {
    const params: ParamAst[] = [];
    for (;;) {
      this.skip(true);
      if (this.peek() === ")") {
        this.pos += 1;
        return params;
      }
      if (this.atEnd()) this.incomplete("Missing ')' in function parameter list.");
      const start = this.pos;
      const attributes: AttributeAst[] = [];
      let type: TypeName | null = null;
      while (this.peek() === "[") {
        const content = this.bracketContent().trim();
        const flagAttribute = ["parameter", "cmdletbinding", "alias", "allownull", "allowemptystring", "allowemptycollection", "validatenotnull", "validatenotnullorempty"].includes(content.toLowerCase());
        if (content.includes("(") || flagAttribute) attributes.push(this.parseAttribute());
        else type = this.parseTypeName();
        this.skip(true);
      }
      if (this.peek() !== "$") this.error("Missing variable name in parameter list.");
      const variable = this.parseVariable();
      this.skip(true);
      let defaultValue: Expr | null = null;
      if (this.peek() === "=") {
        this.pos += 1;
        this.skip(true);
        defaultValue = this.parseExpression(false);
      }
      params.push({ name: variable.name, type, defaultValue, attributes, start, end: this.pos });
      this.skip(true);
      if (this.peek() === ",") {
        this.pos += 1;
        continue;
      }
      if (this.peek() === ")") continue;
      if (this.atEnd()) this.incomplete("Missing ')' in function parameter list.");
      this.error("Missing ')' in function parameter list.");
    }
  }

  private parseAttribute(): AttributeAst {
    const start = this.pos;
    this.expect("[", "Missing '['.");
    this.skip(false);
    let end = this.pos;
    while (end < this.src.length && (isIdentChar(this.src[end]) || this.src[end] === ".")) end += 1;
    const name = this.src.slice(this.pos, end);
    if (!name) this.error("Missing attribute name.");
    this.pos = end;
    const positional: Expr[] = [];
    const named: { name: string; value: Expr | null }[] = [];
    this.skip(false);
    if (this.peek() === "(") {
      this.pos += 1;
      for (;;) {
        this.skip(true);
        if (this.peek() === ")") {
          this.pos += 1;
          break;
        }
        if (this.atEnd()) this.incomplete("Missing ')' in attribute.");
        if (isIdentStart(this.peek())) {
          let e = this.pos;
          while (isIdentChar(this.src[e] ?? "")) e += 1;
          const word = this.src.slice(this.pos, e);
          const save = this.pos;
          this.pos = e;
          this.skip(true);
          if (this.peek() === "=") {
            this.pos += 1;
            this.skip(true);
            named.push({ name: word, value: this.parseExpression(false) });
          } else if (this.peek() === "," || this.peek() === ")") {
            named.push({ name: word, value: null });
          } else {
            this.pos = save;
            positional.push(this.parseExpression(false));
          }
        } else {
          positional.push(this.parseExpression(false));
        }
        this.skip(true);
        if (this.peek() === ",") this.pos += 1;
        else if (this.peek() !== ")") this.error("Missing ')' in attribute argument list.");
      }
    }
    this.skip(false);
    this.expect("]", "Missing ']' after attribute.");
    return { name, positional, named, start, end: this.pos };
  }

  /** Raw text between '[' and its matching ']' (not consumed). */
  private bracketContent(): string {
    let depth = 0;
    for (let i = this.pos; i < this.src.length; i += 1) {
      const c = this.src[i];
      if (c === "[") depth += 1;
      else if (c === "]") {
        depth -= 1;
        if (depth === 0) return this.src.slice(this.pos + 1, i);
      }
    }
    return this.src.slice(this.pos + 1);
  }

  private parseTypeName(): TypeName {
    this.expect("[", "Missing '['.");
    let depth = 1;
    const begin = this.pos;
    while (!this.atEnd() && depth > 0) {
      const c = this.peek();
      if (c === "[") depth += 1;
      else if (c === "]") depth -= 1;
      if (depth > 0) this.pos += 1;
    }
    if (this.atEnd()) this.incomplete("Missing ']' after type name.");
    let raw = this.src.slice(begin, this.pos).trim();
    this.pos += 1;
    let isArray = false;
    if (raw.endsWith("[]")) {
      isArray = true;
      raw = raw.slice(0, -2).trim();
    }
    if (!raw || /[\s;'"$]/.test(raw)) this.error(`'${raw}' is not a valid type name.`, begin);
    return { name: raw, isArray };
  }

  // ------------------------------------------------------- pipelines
  private parsePipelineOrAssign(): Stmt {
    this.skip(false);
    const start = this.pos;
    const first = this.parsePipelineElement(true);
    this.skip(false);
    if (first.kind === "ExprElement") {
      const op = this.peekAssignOp();
      if (op) {
        this.assertAssignable(first.expr);
        this.pos += op.length;
        this.skip(true);
        if (this.atEnd()) this.incomplete("You must provide a value expression following the '=' operator.");
        const value = this.parseStatement();
        return { kind: "Assign", target: first.expr, op, value, start, end: this.pos };
      }
    }
    const elements: PipelineElement[] = [first];
    for (;;) {
      this.skip(false);
      if (this.peek() === "|" && this.peek(1) !== "|") {
        this.pos += 1;
        this.skip(true);
        if (this.atEnd()) this.incomplete("An empty pipe element is not allowed.");
        const c = this.peek();
        if (c === "|" || c === ";" || c === ")" || c === "}") this.error("An empty pipe element is not allowed.");
        elements.push(this.parsePipelineElement(false));
      } else break;
    }
    const stmt: PipelineStmt = { kind: "Pipeline", elements, start, end: this.pos };
    return stmt;
  }

  private peekAssignOp(): "=" | "+=" | "-=" | "*=" | "/=" | "%=" | "??=" | null {
    const c = this.peek();
    const n = this.peek(1);
    if (c === "=" && n !== "=") return "=";
    if ((c === "+" || c === "*" || c === "/" || c === "%") && n === "=") return `${c}=` as "+=";
    if (isDash(c) && n === "=") return "-=";
    if (c === "?" && n === "?" && this.peek(2) === "=") return "??=";
    return null;
  }

  private assertAssignable(expr: Expr): void {
    switch (expr.kind) {
      case "Variable":
      case "Member":
      case "Index":
        return;
      case "Cast":
        if (expr.operand.kind === "Variable") return;
        break;
      case "ArrayLiteral":
        if (expr.items.every((i) => i.kind === "Variable" || i.kind === "Member" || i.kind === "Index")) return;
        break;
      default:
        break;
    }
    this.error("The assignment expression is not valid. The input to an assignment operator must be an object that is able to accept assignments, such as a variable or a property.", expr.start);
  }

  private startsExpression(): boolean {
    const c = this.peek();
    const n = this.peek(1);
    if (c === "$" || isDQuote(c) || isSQuote(c) || c === "(" || c === "[" || c === "!" || c === "{") return true;
    if (c === "@" && (n === "(" || n === "{" || isDQuote(n) || isSQuote(n))) return true;
    if (isDigit(c)) {
      const save = this.pos;
      const num = this.tryNumber(false);
      this.pos = save;
      return num !== null;
    }
    if (c === "." && isDigit(n)) return true;
    if (isDash(c) || c === "+") return true;
    return false;
  }

  private parsePipelineElement(first: boolean): PipelineElement {
    this.skip(false);
    const start = this.pos;
    const c = this.peek();
    if (c === "&" && this.peek(1) !== "&") return this.parseCommand();
    if (c === "." && (isSpace(this.peek(1)) || this.peek(1) === "$" || isDQuote(this.peek(1)) || isSQuote(this.peek(1)))) return this.parseCommand();
    if (this.startsExpression()) {
      if (!first) this.error("Expressions are only allowed as the first element of a pipeline.");
      const expr = this.parseExpression(true);
      return { kind: "ExprElement", expr, start, end: this.pos };
    }
    if (this.atEnd() || isNewline(c) || c === ";" || c === ")" || c === "}") {
      if (this.atEnd()) this.incomplete("Missing statement.");
      this.error("Missing statement.");
    }
    return this.parseCommand();
  }

  private isArgTerminator(c: string): boolean {
    return this.atEndAt(c) || isSpace(c) || isNewline(c) || c === ";" || c === "|" || c === ")" || c === "}" || c === ",";
  }

  private atEndAt(c: string): boolean {
    return c === "";
  }

  private parseCommand(): CommandAst {
    const start = this.pos;
    let invocation: CommandAst["invocation"] = "normal";
    let name: string | null = null;
    let nameExpr: Expr | null = null;
    if (this.peek() === "&") {
      invocation = "call";
      this.pos += 1;
      this.skip(false);
      nameExpr = this.parseArgElement();
    } else if (this.peek() === "." && !isIdentChar(this.peek(1)) && this.peek(1) !== "\\" && this.peek(1) !== "/" && this.peek(1) !== ".") {
      invocation = "dot";
      this.pos += 1;
      this.skip(false);
      nameExpr = this.parseArgElement();
    } else {
      let end = this.pos;
      while (end < this.src.length) {
        const ch = this.src[end];
        if (isSpace(ch) || isNewline(ch) || ch === ";" || ch === "|" || ch === ")" || ch === "}" || ch === "(" || ch === "{" || ch === "," || ch === "\"" || ch === "'") break;
        if (ch === "&" && this.src[end + 1] === "&") break;
        end += 1;
      }
      name = this.src.slice(this.pos, end);
      if (!name) this.error(`Unexpected token '${this.tokenAt()}' in expression or statement.`);
      this.pos = end;
    }
    const elements: CommandElement[] = [];
    const redirections: Redirection[] = [];
    let endOfParams = false;
    for (;;) {
      this.skip(false);
      const c = this.peek();
      if (this.atEnd() || isNewline(c) || c === ";" || c === ")" || c === "}") break;
      if (c === "|") {
        if (this.peek(1) === "|") this.error("The '||' operator isn't supported here. Use if/else.");
        break;
      }
      if (c === "&" && this.peek(1) === "&") this.error("The '&&' operator isn't supported here. Use if/else.");
      const elStart = this.pos;
      if (c === ">" || ((c === "2" || c === "*" || c === "1") && this.peek(1) === ">")) {
        let stream: Redirection["stream"] = "output";
        if (c === "2") stream = "error";
        if (c === "*") stream = "all";
        if (c !== ">") this.pos += 1;
        this.pos += 1;
        let append = false;
        if (this.peek() === ">") {
          append = true;
          this.pos += 1;
        }
        if (this.peek() === "&" && this.peek(1) === "1") {
          this.pos += 2;
          redirections.push({ stream, append, target: null });
          continue;
        }
        this.skip(false);
        redirections.push({ stream, append, target: this.parseArgElement() });
        continue;
      }
      if (!endOfParams && isDash(c) && isDash(this.peek(1)) && (isSpace(this.peek(2)) || this.peek(2) === "")) {
        this.pos += 2;
        endOfParams = true;
        continue;
      }
      if (!endOfParams && isDash(c) && (isIdentStart(this.peek(1)) || this.peek(1) === "?")) {
        this.pos += 1;
        let end = this.pos;
        while (end < this.src.length && (isIdentChar(this.src[end]) || this.src[end] === "?" || isDash(this.src[end]))) end += 1;
        // As in PowerShell, "=" doesn't end a parameter token (-var-file=dev is one token), but "." does:
        // -target=azurerm_x.y reaches a native program as -target=azurerm_x and .y.
        if (this.src[end] === "=") while (end < this.src.length && !/[\s.:(){};,|&[\]'"`$<>]/.test(this.src[end])) end += 1;
        const pname = this.src.slice(this.pos, end);
        this.pos = end;
        let value: Expr | null = null;
        if (this.peek() === ":") {
          this.pos += 1;
          this.skip(false);
          value = this.parseCommandArgument();
        } else if (pname.endsWith("=") && (this.peek() === "'" || this.peek() === '"' || this.peek() === "$")) {
          // -var-file="dev.tfvars": the quoted part joins the token, one argument.
          value = this.parseCommandArgument();
        }
        elements.push({ kind: "param", name: pname, value, start: elStart, end: this.pos });
        continue;
      }
      if (c === "@" && isIdentStart(this.peek(1))) {
        this.pos += 1;
        let end = this.pos;
        while (isIdentChar(this.src[end] ?? "")) end += 1;
        const splat = this.src.slice(this.pos, end);
        this.pos = end;
        elements.push({ kind: "splat", name: splat, start: elStart, end: this.pos });
        continue;
      }
      const value = this.parseCommandArgument();
      elements.push({ kind: "arg", value, start: elStart, end: this.pos });
    }
    return { kind: "Command", invocation, name, nameExpr, elements, redirections, start, end: this.pos };
  }

  private parseCommandArgument(): Expr {
    const start = this.pos;
    const first = this.parseArgElement();
    const items = [first];
    for (;;) {
      const save = this.pos;
      this.skip(false);
      if (this.peek() === ",") {
        this.pos += 1;
        this.skip(true);
        items.push(this.parseArgElement());
      } else {
        this.pos = save;
        break;
      }
    }
    if (items.length === 1) return first;
    return { kind: "ArrayLiteral", items, start, end: this.pos };
  }

  /** A single argument-mode value. */
  private parseArgElement(): Expr {
    const start = this.pos;
    const c = this.peek();
    const n = this.peek(1);
    let expr: Expr | null = null;
    if (c === "$" || c === "(" || (c === "@" && (n === "(" || n === "{" || isDQuote(n) || isSQuote(n))) || c === "{") {
      expr = this.parsePostfix(this.parsePrimary());
    } else if (isDQuote(c) || isSQuote(c)) {
      expr = this.parsePrimary();
    }
    if (expr) {
      if (this.isArgTerminator(this.peek())) return expr;
      const rest = this.parseBareword(this.pos);
      const parts: (string | Expr)[] = [expr];
      if (rest.kind === "Expand") parts.push(...rest.parts);
      else if (rest.kind === "Const") parts.push(String(rest.value));
      return { kind: "Expand", parts, start, end: this.pos };
    }
    if (isDigit(c) || ((isDash(c) || c === "+" || c === ".") && (isDigit(n) || (n === "." && isDigit(this.peek(2)))))) {
      let end = this.pos;
      while (end < this.src.length && !this.isArgTerminator(this.src[end])) end += 1;
      const text = this.src.slice(this.pos, end).replace(/^[\u2013\u2014\u2015]/, "-");
      const num = parseNumberLiteral(text);
      if (num !== null) {
        this.pos = end;
        return { kind: "Const", value: num, start, end };
      }
    }
    return this.parseBareword(start);
  }

  private parseBareword(start: number): Expr {
    const parts: (string | Expr)[] = [];
    let text = "";
    while (!this.atEnd()) {
      const c = this.peek();
      if (this.isArgTerminator(c)) break;
      if (c === "`") {
        const next = this.peek(1);
        if (isNewline(next) || next === "") break;
        text += escapeChar(next);
        this.pos += 2;
        continue;
      }
      if (c === "$" && (isIdentStart(this.peek(1)) || this.peek(1) === "{" || this.peek(1) === "(" || this.peek(1) === "_")) {
        if (text) parts.push(text);
        text = "";
        parts.push(this.peek(1) === "(" ? this.parseSubExpression() : this.parseVariable());
        continue;
      }
      if (isDQuote(c) || isSQuote(c)) {
        if (text) parts.push(text);
        text = "";
        const str = this.parsePrimary();
        if (str.kind === "Const") parts.push(String(str.value));
        else if (str.kind === "Expand") parts.push(...str.parts);
        continue;
      }
      text += c;
      this.pos += 1;
    }
    if (text) parts.push(text);
    if (parts.length === 0) this.error(`Unexpected token '${this.tokenAt()}' in expression or statement.`);
    if (parts.every((p) => typeof p === "string")) {
      return { kind: "Const", value: (parts as string[]).join(""), bareword: true, start, end: this.pos };
    }
    return { kind: "Expand", parts, start, end: this.pos };
  }

  // ------------------------------------------------------- expressions
  parseExpression(allowComma: boolean): Expr {
    return this.parseBinary(0, allowComma);
  }

  private peekBinaryOp(): { op: string; prec: number; length: number } | null {
    const c = this.peek();
    const n = this.peek(1);
    if (isDash(c) && isIdentStart(n)) {
      let end = this.pos + 1;
      while (end < this.src.length && isIdentChar(this.src[end])) end += 1;
      const word = this.src.slice(this.pos + 1, end).toLowerCase();
      const prec = DASH_OPS.get(word);
      if (prec !== undefined) return { op: `-${word}`, prec, length: end - this.pos };
      return null;
    }
    if (c === "." && n === "." && this.peek(2) !== ".") return { op: "..", prec: 7, length: 2 };
    if (c === "?" && n === "?" && this.peek(2) !== "=") return { op: "??", prec: 0, length: 2 };
    if (c === "*" && n !== "=") return { op: "*", prec: 5, length: 1 };
    if (c === "/" && n !== "=") return { op: "/", prec: 5, length: 1 };
    if (c === "%" && n !== "=") return { op: "%", prec: 5, length: 1 };
    if (c === "+" && n !== "=" && n !== "+") return { op: "+", prec: 4, length: 1 };
    if (isDash(c) && n !== "=" && !isDash(n)) return { op: "-", prec: 4, length: 1 };
    return null;
  }

  private parseBinary(minPrec: number, allowComma: boolean): Expr {
    let left = this.parseArrayLevel(allowComma);
    for (;;) {
      const save = this.pos;
      this.skip(false);
      const op = this.peekBinaryOp();
      if (!op || op.prec < minPrec) {
        this.pos = save;
        return left;
      }
      this.pos += op.length;
      this.skip(true);
      if (this.atEnd()) this.incomplete(`You must provide a value expression following the '${op.op}' operator.`);
      const startRight = this.pos;
      let right: Expr;
      try {
        right = this.parseBinary(op.prec + 1, allowComma);
      } catch (e) {
        if (e instanceof ParseError && !e.incomplete && e.offset === startRight) {
          this.error(`You must provide a value expression following the '${op.op}' operator. Unexpected token '${this.tokenAt(startRight)}' in expression or statement.`, startRight);
        }
        throw e;
      }
      left = { kind: "Binary", op: op.op, left, right, start: left.start, end: this.pos };
    }
  }

  private parseArrayLevel(allowComma: boolean): Expr {
    const start = this.pos;
    const first = this.parseUnary();
    if (!allowComma) return first;
    const items = [first];
    for (;;) {
      const save = this.pos;
      this.skip(false);
      if (this.peek() === ",") {
        this.pos += 1;
        this.skip(true);
        items.push(this.parseUnary());
      } else {
        this.pos = save;
        break;
      }
    }
    return items.length === 1 ? first : { kind: "ArrayLiteral", items, start, end: this.pos };
  }

  private parseUnary(): Expr {
    this.skip(false);
    const start = this.pos;
    const c = this.peek();
    const n = this.peek(1);
    if (c === "!") {
      this.pos += 1;
      return { kind: "Unary", op: "-not", operand: this.parseUnary(), start, end: this.pos };
    }
    if (isDash(c)) {
      if (isIdentStart(n)) {
        let end = this.pos + 1;
        while (end < this.src.length && isIdentChar(this.src[end])) end += 1;
        const word = this.src.slice(this.pos + 1, end).toLowerCase();
        const map: Record<string, UnaryOp> = { not: "-not", bnot: "-bnot", split: "-split", join: "-join" };
        if (map[word]) {
          this.pos = end;
          this.skip(true);
          return { kind: "Unary", op: map[word], operand: this.parseUnary(), start, end: this.pos };
        }
        this.error(`Unexpected token '-${word}' in expression or statement.`);
      }
      if (isDash(n)) {
        this.pos += 2;
        return { kind: "Unary", op: "--pre", operand: this.parseUnary(), start, end: this.pos };
      }
      if (isDigit(n) || (n === "." && isDigit(this.peek(2)))) {
        const num = this.tryNumber(true);
        if (num) return this.parsePostfix(num);
      }
      this.pos += 1;
      return { kind: "Unary", op: "-", operand: this.parseUnary(), start, end: this.pos };
    }
    if (c === "+") {
      if (n === "+") {
        this.pos += 2;
        return { kind: "Unary", op: "++pre", operand: this.parseUnary(), start, end: this.pos };
      }
      this.pos += 1;
      return { kind: "Unary", op: "+", operand: this.parseUnary(), start, end: this.pos };
    }
    if (c === "[") {
      const save = this.pos;
      const type = this.parseTypeName();
      const afterType = this.pos;
      if (this.peek() === ":" && this.peek(1) === ":") {
        this.pos = afterType;
        return this.parsePostfix({ kind: "Type", type, start: save, end: afterType });
      }
      this.skip(false);
      const d = this.peek();
      const castable =
        d === "$" ||
        isDQuote(d) ||
        isSQuote(d) ||
        d === "(" ||
        d === "@" ||
        d === "[" ||
        isDigit(d) ||
        d === "{" ||
        (d === "." && isDigit(this.peek(1))) ||
        (isDash(d) && (isDigit(this.peek(1)) || this.peek(1) === "$" || this.peek(1) === "("));
      if (castable) {
        const operand = this.parseUnary();
        if (type.name.toLowerCase() === "ordered" && operand.kind === "Hash") {
          return { ...operand, ordered: true, start: save };
        }
        return { kind: "Cast", type, operand, start: save, end: this.pos };
      }
      this.pos = afterType;
      return this.parsePostfix({ kind: "Type", type, start: save, end: afterType });
    }
    return this.parsePostfix(this.parsePrimary());
  }

  private tryNumber(allowSign: boolean): Expr | null {
    const start = this.pos;
    let end = this.pos;
    if (allowSign && (isDash(this.src[end]) || this.src[end] === "+")) end += 1;
    while (end < this.src.length && /[0-9a-zA-Z.]/.test(this.src[end])) {
      if (this.src[end] === "." && this.src[end + 1] === ".") break;
      end += 1;
    }
    const text = this.src.slice(start, end).replace(/^[\u2013\u2014\u2015]/, "-");
    const num = parseNumberLiteral(text);
    if (num === null) return null;
    this.pos = end;
    return { kind: "Const", value: num, start, end };
  }

  private parsePrimary(): Expr {
    const start = this.pos;
    const c = this.peek();
    const n = this.peek(1);
    if (c === "$") {
      if (n === "(") return this.parseSubExpression();
      return this.parseVariable();
    }
    if (c === "@") {
      if (n === "(") {
        this.pos += 2;
        const body = this.parseStatementList(")");
        this.skipNewlinesAndSemis();
        this.expect(")", "Missing closing ')' in subexpression.");
        return { kind: "ArrayExpr", body, start, end: this.pos };
      }
      if (n === "{") return this.parseHash();
      if (isDQuote(n) || isSQuote(n)) return this.parseHereString();
      this.error("Unrecognized token in source text.");
    }
    if (c === "(") {
      this.pos += 1;
      this.skip(true);
      if (this.peek() === ")") this.error("An expression was expected after '('.");
      const stmt = this.parseStatement();
      this.skip(true);
      this.expect(")", "Missing closing ')' in expression.");
      return { kind: "Paren", stmt, start, end: this.pos };
    }
    if (c === "{") {
      this.pos += 1;
      const block = this.parseScriptBlockBody("}", start);
      this.skipNewlinesAndSemis();
      this.expect("}", "Missing closing '}' in statement block or type definition.");
      return { kind: "ScriptBlockExpr", block: { ...block, start, end: this.pos }, start, end: this.pos };
    }
    if (isDQuote(c)) return this.parseExpandableString();
    if (isSQuote(c)) return this.parseLiteralString();
    if (isDigit(c) || (c === "." && isDigit(n))) {
      const num = this.tryNumber(false);
      if (num) return num;
      this.error(`Unexpected token '${this.tokenAt()}' in expression or statement.`);
    }
    if (this.atEnd()) this.incomplete("You must provide a value expression.");
    this.error(`Unexpected token '${this.tokenAt()}' in expression or statement.`);
  }

  private parseSubExpression(): Expr {
    const start = this.pos;
    this.pos += 2;
    const body = this.parseStatementList(")");
    this.skipNewlinesAndSemis();
    this.expect(")", "Missing closing ')' in subexpression.");
    return { kind: "SubExpr", body, start, end: this.pos };
  }

  private parseVariable(): Expr & { kind: "Variable" } {
    const start = this.pos;
    this.pos += 1;
    const c = this.peek();
    if (c === "{") {
      const close = this.src.indexOf("}", this.pos);
      if (close < 0) this.incomplete("Missing '}' in variable name.");
      const raw = this.src.slice(this.pos + 1, close);
      this.pos = close + 1;
      const m = /^([A-Za-z]+):(.+)$/.exec(raw);
      if (m && SCOPES.has(m[1].toLowerCase())) return { kind: "Variable", name: m[2], scope: m[1].toLowerCase(), start, end: this.pos };
      return { kind: "Variable", name: raw, scope: null, start, end: this.pos };
    }
    if (c === "_" && !isIdentChar(this.peek(1))) {
      this.pos += 1;
      return { kind: "Variable", name: "_", scope: null, start, end: this.pos };
    }
    if (c === "?" || c === "$" || c === "^") {
      this.pos += 1;
      return { kind: "Variable", name: c, scope: null, start, end: this.pos };
    }
    let end = this.pos;
    while (end < this.src.length && isIdentChar(this.src[end])) end += 1;
    if (end === this.pos) this.error("Variable reference is not valid. '$' was not followed by a valid variable name character.", start);
    let name = this.src.slice(this.pos, end);
    let scope: string | null = null;
    if (this.src[end] === ":" && this.src[end + 1] !== ":" && SCOPES.has(name.toLowerCase())) {
      scope = name.toLowerCase();
      let e2 = end + 1;
      while (e2 < this.src.length && (isIdentChar(this.src[e2]) || (scope === "env" && (this.src[e2] === "(" || this.src[e2] === ")")))) e2 += 1;
      name = this.src.slice(end + 1, e2);
      end = e2;
    }
    this.pos = end;
    return { kind: "Variable", name, scope, start, end: this.pos };
  }

  private parsePostfix(expr: Expr): Expr {
    let current = expr;
    for (;;) {
      const c = this.peek();
      const n = this.peek(1);
      if ((c === "." && n !== "." && !isDigit(n) && n !== "" && !isSpace(n) && !isNewline(n)) || (c === "?" && n === ".")) {
        const nullConditional = c === "?";
        this.pos += nullConditional ? 2 : 1;
        const name = this.parseMemberName();
        if (this.peek() === "(") {
          const args = this.parseArgs();
          current = { kind: "Invoke", target: current, name, args, isStatic: false, nullConditional, start: current.start, end: this.pos };
        } else {
          current = { kind: "Member", target: current, name, isStatic: false, nullConditional, start: current.start, end: this.pos };
        }
        continue;
      }
      if (c === ":" && n === ":") {
        this.pos += 2;
        const name = this.parseMemberName();
        if (this.peek() === "(") {
          const args = this.parseArgs();
          current = { kind: "Invoke", target: current, name, args, isStatic: true, nullConditional: false, start: current.start, end: this.pos };
        } else {
          current = { kind: "Member", target: current, name, isStatic: true, nullConditional: false, start: current.start, end: this.pos };
        }
        continue;
      }
      if (c === "[" && current.kind !== "Type") {
        this.pos += 1;
        this.skip(true);
        const index = this.parseExpression(true);
        this.skip(true);
        this.expect("]", "Array index expression is missing or not valid.");
        current = { kind: "Index", target: current, index, start: current.start, end: this.pos };
        continue;
      }
      if (c === "+" && n === "+" && (current.kind === "Variable" || current.kind === "Member" || current.kind === "Index")) {
        this.pos += 2;
        current = { kind: "Unary", op: "++post", operand: current, start: current.start, end: this.pos };
        continue;
      }
      if (isDash(c) && isDash(n) && (current.kind === "Variable" || current.kind === "Member" || current.kind === "Index")) {
        this.pos += 2;
        current = { kind: "Unary", op: "--post", operand: current, start: current.start, end: this.pos };
        continue;
      }
      return current;
    }
  }

  private parseMemberName(): Expr {
    const start = this.pos;
    const c = this.peek();
    if (c === "$") return c === "$" && this.peek(1) === "(" ? this.parseSubExpression() : this.parseVariable();
    if (isDQuote(c)) return this.parseExpandableString();
    if (isSQuote(c)) return this.parseLiteralString();
    if (c === "(") {
      this.pos += 1;
      this.skip(true);
      const stmt = this.parseStatement();
      this.skip(true);
      this.expect(")", "Missing closing ')' in expression.");
      return { kind: "Paren", stmt, start, end: this.pos };
    }
    let end = this.pos;
    while (end < this.src.length && (isIdentChar(this.src[end]) || this.src[end] === "-")) {
      if (this.src[end] === "-" && !isIdentChar(this.src[end + 1] ?? "")) break;
      end += 1;
    }
    if (end === this.pos) this.error("Missing property name after reference operator.");
    const name = this.src.slice(this.pos, end);
    this.pos = end;
    return { kind: "Const", value: name, start, end };
  }

  private parseArgs(): Expr[] {
    this.expect("(", "Missing '('.");
    const args: Expr[] = [];
    this.skip(true);
    if (this.peek() === ")") {
      this.pos += 1;
      return args;
    }
    for (;;) {
      this.skip(true);
      args.push(this.parseExpression(false));
      this.skip(true);
      if (this.peek() === ",") {
        this.pos += 1;
        continue;
      }
      if (this.peek() === ")") {
        this.pos += 1;
        return args;
      }
      if (this.atEnd()) this.incomplete("Missing ')' in method call.");
      this.error("Missing ')' in method call.");
    }
  }

  private parseHash(): Expr {
    const start = this.pos;
    this.pos += 2;
    const entries: { key: Expr; value: Stmt }[] = [];
    for (;;) {
      this.skipNewlinesAndSemis();
      if (this.peek() === "}") {
        this.pos += 1;
        break;
      }
      if (this.atEnd()) this.incomplete("Missing closing '}' in hash literal.");
      let key: Expr;
      const c = this.peek();
      if (isDQuote(c) || isSQuote(c) || c === "$" || c === "(" || isDigit(c)) {
        key = this.parseUnary();
      } else {
        const ks = this.pos;
        let end = this.pos;
        while (end < this.src.length && !isSpace(this.src[end]) && !isNewline(this.src[end]) && this.src[end] !== "=" && this.src[end] !== ";" && this.src[end] !== "}") end += 1;
        if (end === this.pos) this.error("Missing key before '=' in hash literal.");
        key = { kind: "Const", value: this.src.slice(this.pos, end), start: ks, end };
        this.pos = end;
      }
      this.skip(false);
      this.expect("=", "Missing '=' operator after key in hash literal.");
      this.skip(true);
      if (this.atEnd()) this.incomplete("Missing statement after '=' in hash literal.");
      const value = this.parseStatement();
      entries.push({ key, value });
      this.skip(false);
      const d = this.peek();
      if (d === ";" || isNewline(d)) continue;
      if (d === "}") continue;
      if (this.atEnd()) this.incomplete("Missing closing '}' in hash literal.");
      this.error("Missing statement after '=' in hash literal.");
    }
    return { kind: "Hash", entries, ordered: false, start, end: this.pos };
  }

  private parseLiteralString(): Expr {
    const start = this.pos;
    this.pos += 1;
    let text = "";
    for (;;) {
      if (this.atEnd()) this.incomplete("The string is missing the terminator: '.", start);
      const c = this.peek();
      if (isSQuote(c)) {
        if (isSQuote(this.peek(1))) {
          text += "'";
          this.pos += 2;
          continue;
        }
        this.pos += 1;
        break;
      }
      text += c;
      this.pos += 1;
    }
    return { kind: "Const", value: text, start, end: this.pos };
  }

  private parseExpandableString(): Expr {
    const start = this.pos;
    this.pos += 1;
    const parts: (string | Expr)[] = [];
    let text = "";
    for (;;) {
      if (this.atEnd()) this.incomplete('The string is missing the terminator: ".', start);
      const c = this.peek();
      if (isDQuote(c)) {
        if (isDQuote(this.peek(1))) {
          text += '"';
          this.pos += 2;
          continue;
        }
        this.pos += 1;
        break;
      }
      if (c === "`") {
        if (this.pos + 1 >= this.src.length) this.incomplete('The string is missing the terminator: ".', start);
        const next = this.peek(1);
        if (next === "u" && this.peek(2) === "{") {
          const close = this.src.indexOf("}", this.pos + 3);
          const hex = close > 0 ? this.src.slice(this.pos + 3, close) : "";
          if (/^[0-9a-fA-F]{1,6}$/.test(hex)) {
            text += String.fromCodePoint(parseInt(hex, 16));
            this.pos = close + 1;
            continue;
          }
        }
        text += escapeChar(next);
        this.pos += 2;
        continue;
      }
      if (c === "$") {
        const n = this.peek(1);
        if (n === "(") {
          if (text) parts.push(text);
          text = "";
          parts.push(this.parseSubExpression());
          continue;
        }
        if (isIdentStart(n) || n === "{" || n === "_" || n === "?" || n === "^") {
          if (text) parts.push(text);
          text = "";
          parts.push(this.parseVariable());
          continue;
        }
      }
      text += c;
      this.pos += 1;
    }
    if (text) parts.push(text);
    if (parts.length === 0) return { kind: "Const", value: "", start, end: this.pos };
    if (parts.length === 1 && typeof parts[0] === "string") return { kind: "Const", value: parts[0], start, end: this.pos };
    return { kind: "Expand", parts, start, end: this.pos };
  }

  private parseHereString(): Expr {
    const start = this.pos;
    const quote = this.peek(1);
    const expandable = isDQuote(quote);
    this.pos += 2;
    while (isSpace(this.peek())) this.pos += 1;
    if (this.peek() === "\r") this.pos += 1;
    if (this.peek() !== "\n") this.error("No characters are allowed after a here-string header but before the end of the line.");
    this.pos += 1;
    const contentStart = this.pos;
    const closeRe = expandable ? /\r?\n["\u201c\u201d\u201e]@/g : /\r?\n['\u2018\u2019\u201a\u201b]@/g;
    closeRe.lastIndex = contentStart - 1;
    let close = -1;
    let closeLen = 0;
    const emptyClose = expandable ? /^["\u201c\u201d\u201e]@/ : /^['\u2018\u2019\u201a\u201b]@/;
    if (emptyClose.test(this.src.slice(contentStart))) {
      close = contentStart;
      closeLen = 2;
    } else {
      const m = closeRe.exec(this.src);
      if (m && m.index >= contentStart - 1) {
        close = m.index;
        closeLen = m[0].length;
      }
    }
    if (close < 0) this.incomplete("The string is missing the terminator: \"@.", start);
    const content = this.src.slice(contentStart, Math.max(contentStart, close));
    const afterClose = close + closeLen;
    if (!expandable) {
      this.pos = afterClose;
      return { kind: "Const", value: content, start, end: this.pos };
    }
    const sub = new Parser({ name: this.source.name, text: `"${content.replace(/["\u201c\u201d\u201e]/g, (q) => q + q)}"` });
    const parsed = sub.parseExpandableStringPublic();
    this.pos = afterClose;
    return { ...parsed, start, end: this.pos } as Expr;
  }

  parseExpandableStringPublic(): Expr {
    return this.parseExpandableString();
  }
}

function escapeChar(c: string): string {
  switch (c) {
    case "0":
      return "\0";
    case "a":
      return "\x07";
    case "b":
      return "\b";
    case "e":
      return "\x1b";
    case "f":
      return "\f";
    case "n":
      return "\n";
    case "r":
      return "\r";
    case "t":
      return "\t";
    case "v":
      return "\v";
    default:
      return c;
  }
}

const MULTIPLIERS: Record<string, number> = { kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4, pb: 1024 ** 5 };

/** Parse a PowerShell numeric literal; returns null when the text isn't one. */
export function parseNumberLiteral(raw: string): number | null {
  let text = raw.toLowerCase();
  let sign = 1;
  if (text.startsWith("-")) {
    sign = -1;
    text = text.slice(1);
  } else if (text.startsWith("+")) text = text.slice(1);
  let multiplier = 1;
  for (const [suffix, value] of Object.entries(MULTIPLIERS)) {
    if (text.endsWith(suffix)) {
      multiplier = value;
      text = text.slice(0, -2);
      break;
    }
  }
  if (/^0x[0-9a-f]+l?$/.test(text)) return sign * parseInt(text.replace(/l$/, "").slice(2), 16) * multiplier;
  text = text.replace(/[ld]$/, "");
  if (!/^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? sign * value * multiplier : null;
}
